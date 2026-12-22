import { useEffect, useId, useRef, useState, type FormEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { readApiErrorBody } from '@socio/shared/api-error';
import { baseColumnType } from '@socio/shared/dataset-query/kinds';
import { specPath } from '@socio/shared/dataset-query/spec';
import {
    fieldSettingsResponse,
    viewRoutes,
    type FieldDisplay,
    type RowWritten,
    type ViewFile,
    type ViewUser,
    type WriteCell,
} from '@socio/shared/dataset-views/contract';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';

import { useErrorText } from '../../../i18n/error-text';
import { useProblemText as useServerProblemText } from '../../../i18n/problem-text';
import { ApiError } from '../../../lib/api';

import { ValueInput, useProblemText } from './CellEditor';
import {
    draftOf,
    editorOf,
    keyMayBeLeftOut,
    newCreateId,
    readDraft,
    CREATE_REPLAY_MS,
    sendRowCreate,
    settledBy,
    type Draft,
    type DraftProblem,
} from './row-writes';
import { viewerTimeZone } from './ViewTable';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

/** The fields a new row's form asks for: its key (unless the server numbers it) and every field edited here. */
export function newRowFields(fields: readonly FieldDisplay[], editable: (field: FieldDisplay) => boolean) {
    return fields.filter((f) => !f.missing && editorOf(f) !== undefined && (f.isKey || editable(f)));
}

/**
 * A new row (CB-451, step 9): its key and the fields a person may set, the required ones
 * marked. Fields left empty take their defaults. Each row the person means has one create id,
 * made when the form opens and sent again with every try, so a try whose answer was lost and
 * is sent again adds nothing (the server answers the row it made).
 */
/**
 * The column types of a table's keys, from its field settings (`GET …/fields`, which everyone
 * who reads the dataset may read): a view's fields carry kinds, not types. Undefined until read;
 * empty when they can't be read.
 */
async function readKeyTypes(datasetId: string, table: string): Promise<Record<string, string>> {
    try {
        const response = await fetch(`${viewRoutes(datasetId, table).fields}?schema=${DATASET_VIEWS_SCHEMA}`);
        const parsed = fieldSettingsResponse.safeParse(await response.json());
        if (!response.ok || !parsed.success) {
            return {};
        }
        return Object.fromEntries(parsed.data.fields.filter((f) => f.isKey).map((f) => [f.field, f.type]));
    } catch {
        return {};
    }
}

/** A plain key (`kind: id`) reads as text whatever its column: an INTEGER one is typed and sent as a number. */
const typedKey = (field: FieldDisplay, types: Record<string, string> | undefined) =>
    field.isKey && field.kind === 'id' && types?.[field.field] && baseColumnType(types[field.field]!) === 'INTEGER'
        ? { ...field, fallback: 'number' }
        : field;

export function NewRowDialog({
    open,
    datasetId,
    table,
    fields: shownFields,
    allFields: tableFields,
    users,
    onCreated,
    onClose,
}: {
    open: boolean;
    datasetId: string;
    table: string;
    /** The fields the form asks for (`newRowFields`). */
    fields: readonly FieldDisplay[];
    /** Every field of the table, to tell a key the server numbers. */
    allFields: readonly FieldDisplay[];
    users: Record<string, ViewUser>;
    onCreated: (answer: RowWritten, replayed: boolean) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const message = useErrorText(['dataspace', 'common']);
    const problemText = useProblemText();
    const serverProblem = useServerProblemText('dataspace.views');
    const zone = viewerTimeZone();
    const discardNote = useId();
    const [drafts, setDrafts] = useState<Record<string, Draft>>({});
    const [problems, setProblems] = useState<Record<string, string>>({});
    const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
    const [failure, setFailure] = useState<string>();
    const [busy, setBusy] = useState(false);
    // Files uploaded in this form, by id: named in their fields until the row is made.
    const [uploaded, setUploaded] = useState<Record<string, ViewFile>>({});
    // Uploads still out, by field: the row waits for them.
    const [uploading, setUploading] = useState<ReadonlySet<string>>(new Set());
    // The values of a try the server hasn't settled (its answer lost or unclear): sent again as they are.
    const [unsent, setUnsent] = useState<Record<string, WriteCell>>();
    // The keys' column types, read when the form opens: a lone INTEGER key may be left out.
    const [keyTypes, setKeyTypes] = useState<Record<string, string>>();
    const fields = shownFields.map((f) => typedKey(f, keyTypes));
    const allFields = tableFields.map((f) => typedKey(f, keyTypes));
    // One per row meant: kept through every try until the row is made.
    const createId = useRef('');
    // When the current create id was first sent: the server knows it for a day only.
    const sentAt = useRef<number>(undefined);
    // A locked try past that day: sending it again could add the row twice.
    const [expired, setExpired] = useState(false);
    useEffect(() => {
        if (open) {
            setDrafts(Object.fromEntries(fields.map((f) => [f.field, draftOf(null, f, zone)])));
            setTouched(new Set());
            setProblems({});
            setFailure(undefined);
            setBusy(false);
            setUploaded({});
            setUploading(new Set());
            createId.current = newCreateId();
            sentAt.current = undefined;
            setExpired(false);
            setUnsent(undefined);
            setKeyTypes(undefined);
            let live = true;
            void readKeyTypes(datasetId, table).then((types) => live && setKeyTypes(types));
            return () => {
                live = false;
            };
        }
        return undefined;
        // Each opening starts a new row; the fields as they are when it opens.
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- reset only when the form opens
    }, [open]);

    const optionalKey = (field: FieldDisplay) => keyMayBeLeftOut(field, allFields);
    const required = (field: FieldDisplay) => (field.isKey && !optionalKey(field)) || field.required;

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (busy || !keyTypes || uploading.size) {
            return;
        }
        // A try whose answer never came may have made the row: the next try sends exactly
        // that, so the server's replay answers it, or it is made now; never other values
        // under the same create id (a correction would be lost to the replay).
        if (unsent) {
            if (Date.now() - (sentAt.current ?? 0) >= CREATE_REPLAY_MS) {
                setExpired(true);
                setFailure(t('dataspace.views:new-row.expired'));
                return;
            }
            await send(unsent);
            return;
        }
        const values: Record<string, WriteCell> = {};
        const found: Record<string, DraftProblem> = {};
        for (const field of fields) {
            const draft = drafts[field.field] ?? draftOf(null, field, zone);
            // A box never touched is left to its default, as an empty value is.
            const empty =
                draft === '' ||
                (Array.isArray(draft) && !draft.length) ||
                (draft === false && !touched.has(field.field));
            if (empty && !required(field)) {
                // Left out: its default (or, for a key the server numbers, the next number).
                continue;
            }
            const read = readDraft(draft, field, zone);
            if (read.ok) {
                values[field.field] = read.value;
            } else {
                found[field.field] = read.problem;
            }
        }
        if (Object.keys(found).length) {
            setProblems(
                Object.fromEntries(Object.entries(found).map(([name, problem]) => [name, problemText(problem)!])),
            );
            setFailure(undefined);
            return;
        }
        await send(values);
    };

    const send = async (values: Record<string, WriteCell>) => {
        setBusy(true);
        setProblems({});
        setFailure(undefined);
        sentAt.current ??= Date.now();
        const outcome = await sendRowCreate(datasetId, table, values, createId.current);
        setBusy(false);
        // One rule: once a create id is sent, its values are frozen until the server answers
        // that id for certain (the row, `invalid`, `key_taken`, or `row_gone` for a row it made
        // and someone deleted since). Any other outcome (no answer, a timeout, a gateway or server
        // error, an answer that can't be read, another refusal) may have made the row: the form
        // stays locked, offering only the same try again or discarding it.
        setUnsent(settledBy(outcome) ? undefined : values);
        switch (outcome.kind) {
            case 'created':
                onCreated(outcome.answer, outcome.replayed);
                return;
            case 'invalid': {
                // Each problem beside its field, in the reader's words; the rest above the buttons.
                const byPath = new Map(fields.map((f) => [specPath(['values', f.field]), f.field]));
                const mine: Record<string, string> = {};
                const rest: string[] = [];
                for (const problem of outcome.problems) {
                    const name = byPath.get(problem.path);
                    if (name) {
                        mine[name] = serverProblem(problem);
                    } else {
                        rest.push(serverProblem(problem));
                    }
                }
                setProblems(mine);
                setFailure(rest.length ? rest.join(' ') : undefined);
                return;
            }
            case 'offline':
                // The same create id goes with the next try: a row that was made isn't made twice.
                setFailure(t('dataspace.views:new-row.offline'));
                return;
            case 'refused': {
                const body = readApiErrorBody(outcome.body);
                if (body?.code === 'row_gone') {
                    // The row this id made was deleted since: a next try makes a new one.
                    createId.current = newCreateId();
                    sentAt.current = undefined;
                }
                setFailure(
                    message(
                        body
                            ? new ApiError(
                                  body.error,
                                  outcome.status,
                                  body.code,
                                  body.params,
                                  body.paramsRejected === true,
                              )
                            : undefined,
                        t('dataspace.views:new-row.failed'),
                    ),
                );
            }
        }
    };

    // The person gives up on that try: the values may be changed, and go under a new create id.
    const discard = () => {
        createId.current = newCreateId();
        sentAt.current = undefined;
        setExpired(false);
        setUnsent(undefined);
        setFailure(undefined);
    };

    return (
        // A try the server hasn't settled is never dropped by closing (Escape, a click outside):
        // reopened, it would be a new create id, and the row could be added twice. Only Try
        // again or Discard leave it.
        <Dialog open={open} onOpenChange={(next) => !next && !busy && !unsent && !uploading.size && onClose()}>
            <DialogContent
                data-slot="new-row"
                className="sm:max-w-lg"
                showCloseButton={!unsent}
                onEscapeKeyDown={(event) => {
                    // Escape in a person picker with its list open closes the list, not the form.
                    const target = event.target instanceof Element ? event.target : null;
                    if (
                        target?.getAttribute('role') === 'combobox' &&
                        target.getAttribute('aria-expanded') === 'true'
                    ) {
                        event.preventDefault();
                    }
                }}
            >
                <form className="grid gap-4" noValidate onSubmit={(event) => void submit(event)}>
                    <DialogHeader>
                        <DialogTitle>{t('dataspace.views:new-row.title')}</DialogTitle>
                        <DialogDescription>{t('dataspace.views:new-row.description')}</DialogDescription>
                    </DialogHeader>
                    <fieldset
                        disabled={busy || !!unsent}
                        aria-busy={busy || !keyTypes || undefined}
                        className="grid max-h-[60vh] gap-3 overflow-y-auto"
                    >
                        {fields.map((field) => (
                            <div key={field.field} className="grid gap-1 text-sm" data-field={field.field}>
                                <span aria-hidden className="font-medium">
                                    {field.label}
                                    {required(field) && <span className="text-destructive"> *</span>}
                                </span>
                                <ValueInput
                                    field={field}
                                    draft={drafts[field.field] ?? draftOf(null, field, zone)}
                                    users={users}
                                    label={
                                        required(field)
                                            ? t('dataspace.views:new-row.required-label', { field: field.label })
                                            : field.label
                                    }
                                    problem={problems[field.field]}
                                    fileContext={{
                                        datasetId,
                                        // A try out, or locked for its retry, sends the values it
                                        // froze: no file added now could go with it.
                                        disabled: busy || !!unsent,
                                        files: uploaded,
                                        onUploaded: (files) => setUploaded((before) => ({ ...before, ...files })),
                                        onBusy: (out) =>
                                            setUploading((before) => {
                                                const next = new Set(before);
                                                if (out) {
                                                    next.add(field.field);
                                                } else {
                                                    next.delete(field.field);
                                                }
                                                return next;
                                            }),
                                    }}
                                    onDraft={(next) => {
                                        setDrafts((before) => ({ ...before, [field.field]: next }));
                                        setTouched((before) => new Set(before).add(field.field));
                                        setProblems(({ [field.field]: _gone, ...rest }) => rest);
                                    }}
                                />
                                {optionalKey(field) && (
                                    <span className="text-xs text-muted-foreground">
                                        {t('dataspace.views:new-row.numbered')}
                                    </span>
                                )}
                            </div>
                        ))}
                    </fieldset>
                    {failure && (
                        <p role="alert" className="text-sm text-destructive" data-part="new-row-failure">
                            {failure}
                        </p>
                    )}
                    {unsent && (
                        <p id={discardNote} className="text-sm text-muted-foreground" data-part="new-row-locked">
                            {t('dataspace.views:new-row.locked')}
                        </p>
                    )}
                    <DialogFooter>
                        {unsent ? (
                            <Button
                                type="button"
                                variant="outline"
                                disabled={busy}
                                onClick={discard}
                                aria-describedby={discardNote}
                            >
                                {t('dataspace.views:new-row.discard')}
                            </Button>
                        ) : (
                            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
                                {t('dataspace.views:cancel')}
                            </Button>
                        )}
                        <Button type="submit" disabled={busy || !keyTypes || !!uploading.size || (!!unsent && expired)}>
                            {unsent ? t('dataspace.views:new-row.retry') : t('dataspace.views:new-row.add')}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
