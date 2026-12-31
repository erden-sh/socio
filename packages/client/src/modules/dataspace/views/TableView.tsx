import { ArrowUpDown, Columns3, Download, Filter, LayoutGrid, Layers, Plus } from 'lucide-react';
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { readApiErrorBody } from '@socio/shared/api-error';
import {
    viewDefinitionResponse,
    viewListResponse,
    viewRoutes,
    viewRowsPage,
    type ViewConflict,
    type ViewDefinitionResponse,
    type ViewDraftSaved,
    type ViewListResponse,
    type ViewRowsPage,
    type Cell,
    type FieldDisplay,
    type RowWritten,
    VIEW_READ_LIMITS,
    VIEW_STAMP_CODES,
    VIEW_WRITE_CODES,
    type ViewRow,
    type ViewSaved,
    type WriteCell,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';
import { fallbackLayout, readViewDefinition } from '@socio/shared/dataset-views/fallback';
import { calendarOpening, resolveTitleField } from '@socio/shared/dataset-views/presentation';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';

import { useErrorText } from '../../../i18n/error-text';
import { onDemand } from '../../../i18n/on-demand';
import { useProblemText } from '../../../i18n/problem-text';
import { ApiError, UNREADABLE_RESPONSE } from '../../../lib/api';
import { postWrite } from '../../../lib/change-channel';
import { saveFile } from '../../../lib/files';
import { forgetOnSignOut } from '../../../shell/auth-channel';
import { CurrentUser } from '../../../shell/current-user';
import { isOwner, onOwnerChange, ownerEpoch } from '../../../shell/owner';
import { fieldClass } from '../format';

import { BoardView, useColumnLabel } from './BoardView';
import { CalendarView } from './CalendarView';
import { CellConflictDialog, type CellClash } from './CellConflictDialog';
import { ConflictDialog } from './ConflictDialog';
import { boardSum, calendarDays, columnId, todayIn, weekStart, type CalendarSpan } from './layouts';
import { LayoutSettings } from './LayoutSettings';
import { GalleryView, ListView } from './ListView';
import { NewRowDialog, newRowFields } from './NewRowDialog';
import { cellEditable, fetchExport, rowsWritable, sendCellEdit } from './row-writes';
import { RowDetail, useEntryTitle } from './RowParts';
import { DEFAULT_VIEW, asNewView, fieldEntries, groupField, withGroup, withQuery } from './view-model';
import { FieldsEditor, FilterEditor, GroupEditor, SortEditor } from './ViewEditors';
import { ViewSwitcher } from './ViewSwitcher';
import { ViewTable, cellId, viewerTimeZone, type TableEditing } from './ViewTable';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

/** How long edits wait before they are saved as the person's draft. */
const DRAFT_DELAY_MS = 400;
/** The longest an opening waits for the view's writes still out: one that never answers can't lock the view. */
const WRITES_WAIT_MS = 10_000;

/** The view routes' paths as `fetch` sees them, and an answer as it came: its status and body. */
async function send<T>(path: string, method: string, body?: unknown): Promise<{ status: number; data: T }> {
    const response = await fetch(path, {
        method,
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = (await response.json().catch(() => ({ error: UNREADABLE_RESPONSE }))) as T;
    // A write that worked tells the other tabs (a page read is a POST, not a write).
    const bare = path.replace(/\?.*$/, '');
    if (response.ok && method !== 'GET' && !bare.endsWith('/rows')) {
        postWrite(bare.replace(/^\/api/, ''));
    }
    return { status: response.status, data };
}

/**
 * Every write to one view (a draft, a reset, a save, take theirs, a new view made from its
 * draft) waits in that view's queue, kept here rather than in the component so it outlives
 * a remount (another dataset and back): the server takes them in the order they were made,
 * and opening a view waits for its queue, so what it reads back comes after all of them.
 * Keyed by dataset, table and view.
 */
const viewWrites = new Map<string, Promise<unknown>>();
/** Per view, the latest draft write: one a later edit, a reset or a save replaced isn't sent. */
const draftSeqs = new Map<string, number>();
/** Views whose latest draft write failed: what the server holds is not what is on screen. */
const draftsUnsaved = new Set<string>();
/**
 * Draft definitions the server refused or never got (a failed autosave), the only copy of
 * the change: by person, dataset, table and view. Reopening the view puts one back on
 * screen, marked unsaved, and sends nothing: only the person's next Save, or the autosave
 * after their next edit, does, always with the record's own base version. Each record has
 * its own id, never reused: a write that worked drops the record only if it is still the
 * one that write began with, so a late answer never deletes or replaces a newer failure.
 * Kept in memory for the visit, and forgotten at sign-out, so another person never
 * sees or sends it.
 */
const keptDrafts = new Map<string, { id: string; definition: ViewDefinition; baseVersion: number }>();
/** Screens showing a restored draft, told when a write that worked consumed it: they show the saved copy. */
const keptListeners = new Set<() => void>();
let keptCount = 0;
const newKeptId = () =>
    `${Date.now().toString(36)}-${(++keptCount).toString(36)}-${Math.random().toString(36).slice(2)}`;

/**
 * A write queued for one person is never sent for the next (another may have signed in, or
 * the shell replaced the account, with their own cookie), even one chained behind a write
 * that stalled: whose it is, is the shell's `owner`, which holds whether a page is mounted
 * or not. When it changes, every queue is forgotten; the kept drafts are keyed by person and
 * forgotten only at sign-out.
 */
const session = ownerEpoch;
onOwnerChange(() => {
    viewWrites.clear();
    draftSeqs.clear();
    draftsUnsaved.clear();
});
forgetOnSignOut(() => keptDrafts.clear());

/** A write dropped because the session it was queued in has ended. */
class SessionEnded extends Error {}
const ended = (error: unknown) => error instanceof SessionEnded;

function queueWrite<T>(key: string, work: () => Promise<T>): Promise<T> {
    const queuedIn = session();
    const run = (viewWrites.get(key) ?? Promise.resolve()).then(() => {
        if (queuedIn !== session()) {
            throw new SessionEnded();
        }
        return work();
    });
    const tail = run.catch(() => undefined);
    viewWrites.set(key, tail);
    void tail.then(() => {
        if (viewWrites.get(key) === tail) {
            viewWrites.delete(key);
        }
    });
    return run;
}

function bumpDraft(key: string) {
    const seq = (draftSeqs.get(key) ?? 0) + 1;
    draftSeqs.set(key, seq);
    return seq;
}

/** A request the connection failed: read as a failed answer, with the caller's own message. */
/** How long a read waits before asking again while the dataset is being prepared. */
const PREPARING_RETRY_MS = 2000;

const OFFLINE = { status: 0, data: undefined as never };

/** A refusal as the error `api()` would throw, for `useErrorText`. */
function refusal(status: number, data: unknown) {
    const body = readApiErrorBody(data);
    return body ? new ApiError(body.error, status, body.code, body.params, body.paramsRejected === true) : undefined;
}

const codeOf = (data: unknown) =>
    data && typeof data === 'object' && typeof (data as { code?: unknown }).code === 'string'
        ? (data as { code: string }).code
        : undefined;

interface Rows {
    page: ViewRowsPage;
    /** Every row read so far, the pages joined. */
    rows: ViewRowsPage['rows'];
    /** The layout the rows were read for, and the definition. */
    layout: string;
    by?: ViewDefinition;
    /** A board's columns' next cursors, by `columnId`. */
    columns?: Record<string, string | null>;
    /** Each row's values as the server read them, before edits still out are laid over them. */
    read: Record<string, ViewRow['values']>;
}

/** Where a calendar is: the range it shows and a day in it. */
interface CalendarAt {
    span: CalendarSpan;
    anchor: string;
}

/** Where a calendar opens: today, in the view's range (a day view opens as its week, an agenda as its month). */
function calendarFor(def: ViewDefinition): CalendarAt {
    const mode = calendarOpening(def, 'web');
    return { span: mode === 'week' || mode === 'day' ? 'week' : 'month', anchor: todayIn(viewerTimeZone()) };
}

/** The layouts whose date-ordered views open at today (`around`); a table reads from the top as before. */
const OPENS_AT_TODAY = ['list', 'gallery'];

/** A toolbar button that opens one editor. */
function Tool({
    icon,
    label,
    count,
    busy,
    children,
}: {
    icon: ReactNode;
    label: string;
    count?: number;
    /** A save or reset is out: the editor shows but takes no edits until it answers. */
    busy: boolean;
    children: ReactNode;
}) {
    return (
        <Popover>
            <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm" data-tool={label}>
                    {icon} {label}
                    {!!count && <span className="rounded bg-muted px-1 text-xs">{count}</span>}
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="grid w-[min(36rem,90vw)] gap-2">
                <p className="text-sm font-medium">{label}</p>
                <fieldset disabled={busy} aria-busy={busy} className="grid gap-2">
                    {children}
                </fieldset>
            </PopoverContent>
        </Popover>
    );
}

/** "Save as new view": its name, and for people who may, whether everyone sees it. */
function SaveAsNewDialog({
    open,
    initialName,
    canShare,
    onSave,
    onClose,
}: {
    open: boolean;
    initialName: string;
    canShare: boolean;
    onSave: (name: string, visibility: 'personal' | 'dataset') => Promise<void>;
    onClose: () => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const [name, setName] = useState(initialName);
    const [shared, setShared] = useState(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        if (open) {
            setName(initialName);
            setShared(false);
            setBusy(false);
        }
    }, [open, initialName]);
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        await onSave(name.trim(), shared && canShare ? 'dataset' : 'personal').finally(() => setBusy(false));
    };
    return (
        <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
            <DialogContent data-slot="save-as-new">
                <form className="grid gap-4" onSubmit={(event) => void submit(event)}>
                    <DialogHeader>
                        <DialogTitle>{t('dataspace.views:save-as.title')}</DialogTitle>
                        <DialogDescription>{t('dataspace.views:save-as.description')}</DialogDescription>
                    </DialogHeader>
                    <label className="grid gap-1 text-sm">
                        {t('dataspace.views:save-as.name')}
                        <input
                            required
                            maxLength={160}
                            className={fieldClass}
                            value={name}
                            onChange={(event) => setName(event.target.value)}
                        />
                    </label>
                    {canShare && (
                        <label className="flex items-center gap-2 text-sm">
                            <input
                                type="checkbox"
                                checked={shared}
                                onChange={(event) => setShared(event.target.checked)}
                            />
                            {t('dataspace.views:save-as.shared')}
                        </label>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={onClose}>
                            {t('dataspace.views:cancel')}
                        </Button>
                        <Button type="submit" disabled={busy || !name.trim()}>
                            {t('dataspace.views:save-as.save')}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/**
 * A table's views (CB-451, step 8): the view switcher, the rows of
 * the open view a page at a time by its signed cursors, and editors for
 * its filter, sorts, grouping and fields. Every edit is the person's
 * draft at once; "Save" (shared views: people who may write the
 * dataset; personal views: their owner) makes it the view, "Save as new
 * view" is for everyone, and a save someone beat shows the difference
 * (decision 3). Its words load on demand.
 *
 * Rows (step 9), for people who may write a keyed, transactional table no plugin
 * writes: cells are edited in place (`ViewTable`, `CellEditor`) as a compare-and-set,
 * shown at once and answered by the row as stored, or by the choice when someone beat
 * the edit; New row adds one with a create id; Export CSV downloads what the view shows.
 */
export const TableView = onDemand(
    ['dataspace.views'],
    function TableView({
        datasetId,
        table,
        fieldsSaved = 0,
        refreshed,
        openViewId,
        emptyState,
    }: {
        datasetId: string;
        table: string;
        /** Counts field-settings saves on this page: each reads the list and the open view again. */
        fieldsSaved?: number;
        /** A new copy of the dataset (a revalidation, a change elsewhere): the rows are read again. */
        refreshed?: unknown;
        /**
         * The view to open first, when the person can see it (a plugin's page,
         * factory-292); otherwise, and without it, the one they used last.
         */
        openViewId?: string;
        /**
         * Shown in place of the rows when the view has none and no filter is
         * on: a plugin page's own first-run words, as written. With a filter
         * on, the layout's usual "no rows" stays.
         */
        emptyState?: { title: string; body?: string };
    }) {
        const { t } = useTranslation(['dataspace.views']);
        const problemWords = useProblemText('dataspace.views');
        const message = useErrorText(['dataspace', 'common']);
        const personId = useContext(CurrentUser)?.id;
        const latest = useRef({ t, message });
        latest.current = { t, message };
        const routes = useMemo(() => viewRoutes(datasetId, table), [datasetId, table]);
        const [list, setList] = useState<ViewListResponse>();
        const [failed, setFailed] = useState(false);
        const [viewId, setViewId] = useState<string>();
        // Read when the list first opens: a later change of the prop doesn't move the person.
        const firstView = useRef(openViewId);
        const [definition, setDefinition] = useState<ViewDefinitionResponse>();
        // What the person sees: their draft as they are editing it.
        const [working, setWorking] = useState<ViewDefinition>();
        const [rows, setRows] = useState<Rows>();
        const [loading, setLoading] = useState(false);
        // The dataset's row stamps are being built after an upgrade: how far along (0 to 100).
        const [preparing, setPreparing] = useState<number>();
        const prepareTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
        const [conflict, setConflict] = useState<ViewConflict>();
        const [savingAs, setSavingAs] = useState(false);
        // Row writes (step 9): cell edits still out, by cell, each with the value it sent.
        // `confirmed` is the cell's last value the server stood by: what it shows again when
        // its edits still out are all refused.
        const cellsOut = useRef(new Map<string, { count: number; to: WriteCell; confirmed: Cell }>());
        // Each row write answered takes the next number; by row, the last one's.
        const writeSeq = useRef(0);
        const answeredAt = useRef(new Map<string, number>());
        const goneRows = useRef(new Set<string>());
        const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
        // Cell edits someone beat, the first one shown.
        const [clashes, setClashes] = useState<CellClash[]>([]);
        // The row of the conflict last asked about, and the view it is drawn in: closing the
        // question gives the focus back to that row's entry or card, wherever it is drawn now.
        const clashKey = useRef<string>(undefined);
        const viewRoot = useRef<HTMLElement>(null);
        const [addingRow, setAddingRow] = useState(false);
        const [exporting, setExporting] = useState(false);
        // What a screen reader hears of a row write (saved, beaten): a toast says the failures.
        const [said, setSaid] = useState('');
        // Each row's edits go to the server one after another, in the order they were made: each
        // answer is the whole row, so a later one is never overtaken by an earlier one.
        const cellChains = useRef(new Map<string, Promise<void>>());
        const mounted = useRef(true);
        useEffect(() => {
            mounted.current = true;
            return () => {
                mounted.current = false;
                clearTimeout(prepareTimer.current);
            };
        }, []);
        // A save, a reset or take theirs is out: its answer sets the definition, so no edit
        // is taken meanwhile (it would be wiped by that answer).
        const [busy, setBusy] = useState(false);
        const busyNow = useRef(false);
        const whileBusy = async (
            work: () => Promise<void>,
            failed: 'dataspace.views:reset-failed' | 'dataspace.views:save-failed',
        ) => {
            busyNow.current = true;
            setBusy(true);
            try {
                await work();
            } catch (error) {
                // The connection failed: nothing was changed on screen, and it can be tried again.
                // (After a sign-out there is nothing to say.)
                if (!ended(error)) {
                    toast.error(latest.current.t(failed));
                }
            } finally {
                busyNow.current = false;
                setBusy(false);
            }
        };
        // Each rows read's turn: an answer for an older one is dropped.
        const turn = useRef(0);
        // The view on screen: an answer for one the person has left is dropped.
        const showing = useRef<string>(undefined);
        const draftTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
        // The edit waiting for the pause before it is saved as a draft, ready to send.
        const pendingDraft = useRef<() => void>(undefined);
        /** Sends a waiting edit now (leaving the view, or the page): an edit is never lost. */
        const flushDraft = useCallback(() => {
            clearTimeout(draftTimer.current);
            const run = pendingDraft.current;
            pendingDraft.current = undefined;
            run?.();
        }, []);
        // Each opening of a view: a write's answer for an earlier one changes nothing on screen.
        const opened = useRef(0);
        // Each dataset and table shown: a list for one already left is dropped.
        const scope = useRef(0);
        /** Leaving this dataset and table: a waiting edit is sent, and nothing still out changes the screen. */
        const leave = useCallback(() => {
            flushDraft();
            scope.current++;
            opened.current++;
            turn.current++;
            showing.current = undefined;
        }, [flushDraft]);
        const keyOf = useCallback((id: string) => `${datasetId}/${table}/${id}`, [datasetId, table]);
        // The view on screen holds a change the server hasn't got (kept, to try again or discard).
        const [unsaved, setUnsavedState] = useState(false);
        const unsavedNow = useRef(false);
        const setUnsaved = (value: boolean) => {
            unsavedNow.current = value;
            setUnsavedState(value);
        };
        /** The kept-draft key: per person, so another person's never shows. Without a person, nothing is kept. */
        const keptKey = useCallback(
            (id: string) => (personId ? `${encodeURIComponent(personId)}|${keyOf(id)}` : undefined),
            [personId, keyOf],
        );
        const keepDraft = (id: string, definition: ViewDefinition, baseVersion: number) => {
            const key = keptKey(id);
            if (key) {
                keptDrafts.set(key, { id: newKeptId(), definition, baseVersion });
            }
        };
        /** The id of the draft kept for view `id` right now, if any. */
        const keptIdOf = (id: string) => {
            const key = keptKey(id);
            return key ? keptDrafts.get(key)?.id : undefined;
        };
        /** The person's own discard: nothing is kept for the view any more. */
        const forgetKept = (id: string) => {
            const key = keptKey(id);
            if (key) {
                keptDrafts.delete(key);
            }
            if (showing.current === id) {
                setUnsaved(false);
                restoredBase.current = undefined;
            }
        };
        /**
         * A write that worked took the change `sentId` was (the draft kept when the write
         * went out): drops it if it is still the one kept, and nothing else, and never
         * for a session that has ended. Where it left the view on screen holding that
         * change, the view is read again.
         */
        const consume = (id: string, sentId: string | undefined, gen: number, epoch: number) => {
            if (gen !== session() || keptIdOf(id) !== sentId) {
                return;
            }
            const key = keptKey(id);
            if (key) {
                keptDrafts.delete(key);
            }
            draftsUnsaved.delete(keyOf(id));
            if (showing.current === id && opened.current === epoch) {
                setUnsaved(false);
            }
            // Any screen that restored the change (this view reopened since) shows the saved copy.
            for (const listener of keptListeners) {
                listener();
            }
        };
        useEffect(() => {
            const check = () => {
                const id = showing.current;
                if (id && unsavedNow.current && keptIdOf(id) === undefined) {
                    void reopen.current?.(id);
                }
            };
            keptListeners.add(check);
            return () => void keptListeners.delete(check);
        });
        // The conflict-check version of a restored draft, until its save or an explicit resolution.
        const restoredBase = useRef<number>(undefined);
        const baseOf = (d: ViewDefinitionResponse) => restoredBase.current ?? d.draft?.baseVersion ?? d.view.version;
        /**
         * Before a reset or take theirs of view `id`, which drop the draft: forgets a
         * waiting edit (only ever the view on screen's) and makes that view's draft writes
         * still queued obsolete. The reset itself joins the view's
         * queue, so the server takes it after any write already out.
         */
        const settleDrafts = (id: string) => {
            clearTimeout(draftTimer.current);
            pendingDraft.current = undefined;
            bumpDraft(keyOf(id));
        };

        const fail = useCallback((status: number, data: unknown, fallback: string) => {
            toast.error(latest.current.message(refusal(status, data), fallback));
        }, []);

        const loadList = useCallback(async () => {
            const mine = scope.current;
            // A connection that fails reads as a failed answer.
            const { status, data } = await send<ViewListResponse>(
                `${routes.views}?schema=${DATASET_VIEWS_SCHEMA}`,
                'GET',
            ).catch(() => OFFLINE);
            if (mine !== scope.current) {
                return undefined;
            }
            const parsed = viewListResponse.safeParse(data);
            if (status !== 200 || !parsed.success) {
                setFailed(true);
                return undefined;
            }
            setList(parsed.data);
            return parsed.data;
        }, [routes]);

        // `open`, for a rows read that finds the view changed (it is defined after `readRows`).
        const reopen = useRef<(id: string, retried?: boolean) => Promise<void>>(undefined);
        // `readRows`, for a read told to come back (it is defined after itself).
        const readAgain =
            useRef<
                (
                    id: string,
                    cursor?: string,
                    shown?: { version: number; draft: boolean; retried?: boolean },
                    group?: string | null,
                ) => Promise<void>
            >(undefined);
        // The definition the server reads rows by (the stored view, or the person's draft once it is
        // saved): its layout says what a read sends (a calendar's range, a board column's group).
        const readBy = useRef<ViewDefinition>(undefined);
        // A calendar's range and day, view state kept here (never in the definition).
        const [calendarAt, setCalendarAt] = useState<CalendarAt>();
        const calendarNow = useRef<CalendarAt>(undefined);
        // A list or gallery the person scrolled up from today in: read from the top.
        const fromTop = useRef(false);

        /**
         * Reads a page of rows. A first page carries `shown`, the definition the editors show:
         * the stored version, and whether the person's draft is in it.
         */
        const readRows = useCallback(
            async (
                id: string,
                cursor?: string,
                shown?: { version: number; draft: boolean; retried?: boolean },
                /** A board column's key: its first page, or (with `cursor`) its next. */
                group?: string | null,
            ) => {
                // A read for a view already left (after a save's await, say) must not take
                // the turn from the view on screen, or both answers are dropped.
                if (showing.current !== id) {
                    return;
                }
                const mine = ++turn.current;
                // The row writes answered so far: a row answered after this read began is newer here.
                const since = writeSeq.current;
                const def = readBy.current;
                const layout = def ? fallbackLayout(def.layout, 'web').layout : 'table';
                const body: Record<string, unknown> = { schema: DATASET_VIEWS_SCHEMA, ...(cursor ? { cursor } : {}) };
                if (group !== undefined) {
                    body.group = group;
                }
                if (layout === 'calendar' && def) {
                    calendarNow.current ??= calendarFor(def);
                    const days = calendarDays(calendarNow.current.anchor, calendarNow.current.span, weekStart());
                    body.range = { from: days[0], to: days.at(-1) };
                    // A calendar shows every entry of its range: as many a page as a read takes.
                    body.limit = VIEW_READ_LIMITS.maxRows;
                } else if (!cursor && OPENS_AT_TODAY.includes(layout) && !fromTop.current) {
                    body.around = 'today';
                }
                setLoading(true);
                // A connection that fails reads as a failed answer: loading ends, the error
                // shows, and the rows and cursor stay, so Load more can be tried again.
                const { status, data } = await send<ViewRowsPage>(
                    `${routes.rowsPage(id)}?timeZone=${encodeURIComponent(viewerTimeZone())}`,
                    'POST',
                    body,
                ).catch(() => OFFLINE as { status: number; data: ViewRowsPage });
                if (mine !== turn.current || showing.current !== id) {
                    return;
                }
                setLoading(false);
                // The server is still stamping the dataset's rows after an upgrade: say how far
                // it is and ask again shortly (a refusal for lack of disk space is told below).
                if (status === 503 && codeOf(data) === VIEW_STAMP_CODES.preparing) {
                    const percent = readApiErrorBody(data)?.params?.percent;
                    setPreparing(typeof percent === 'number' ? Math.max(0, Math.min(100, Math.round(percent))) : 0);
                    clearTimeout(prepareTimer.current);
                    prepareTimer.current = setTimeout(() => {
                        if (mounted.current) {
                            void readAgain.current?.(id, cursor, shown, group);
                        }
                    }, PREPARING_RETRY_MS);
                    return;
                }
                setPreparing(undefined);
                if (status === 409 && codeOf(data) === 'cursor_stale') {
                    // The view changed since the first page: open it again, its definition with
                    // its rows, so the editors show what the rows were read by (a waiting edit
                    // is sent first, and the reopening waits for it).
                    toast.info(latest.current.t('dataspace.views:changed'));
                    void reopen.current?.(id);
                    return;
                }
                // A read the server refuses as malformed for the view's layout (a calendar's range sent,
                // or not, for a view someone has since saved in another layout): open the view again,
                // its definition with its rows, once; a second refusal is told.
                if (status === 400 && codeOf(data) === 'invalid' && !shown?.retried) {
                    toast.info(latest.current.t('dataspace.views:changed'));
                    void reopen.current?.(id, true);
                    return;
                }
                // Read forgivingly: what a newer server added is kept; an answer that isn't a page is an error.
                const parsed = viewRowsPage.safeParse(data);
                if (status !== 200 || !parsed.success) {
                    fail(status, data, latest.current.t('dataspace.views:rows-failed'));
                    return;
                }
                const read = parsed.data;
                // Saved by someone else between the definition and the rows: the rows were read
                // by a definition the editors don't show. Open both again, together (once: a
                // second mismatch is shown as read rather than reopened again and again).
                if (shown && !shown.retried && !shown.draft && !read.draftUsed && read.viewVersion !== shown.version) {
                    toast.info(latest.current.t('dataspace.views:changed'));
                    void reopen.current?.(id, true);
                    return;
                }
                // A later page carries only its own rows' names and no groups or totals:
                // keep the first page's, add the names, and take the new cursor. Rows the
                // person's edits answered since the read began, and cells with an edit still
                // out, keep what is on screen: the read can't undo them.
                setRows((before) => {
                    const onScreen = new Map((before?.rows ?? []).map((r) => [r.key, r]));
                    const readValues = Object.fromEntries(read.rows.map((r) => [r.key, r.values]));
                    const newer = (key: string) => (answeredAt.current.get(key) ?? 0) > since;
                    const rowsRead = read.rows
                        .filter((r) => !(goneRows.current.has(r.key) && newer(r.key)))
                        .map((r) => {
                            const now = onScreen.get(r.key);
                            if (now && newer(r.key)) {
                                return { ...now, group: r.group };
                            }
                            const values = { ...r.values };
                            for (const [cell, out] of cellsOut.current) {
                                const [key, field] = cell.split('\n') as [string, string];
                                if (key === r.key) {
                                    values[field] = out.to;
                                }
                            }
                            return { ...r, values };
                        });
                    if (group !== undefined && before) {
                        // One board column's page: its cards join the board's, and its cursor goes on.
                        const known = new Set(before.rows.map((r) => r.key));
                        return {
                            ...before,
                            page: {
                                ...before.page,
                                users: { ...before.page.users, ...read.users },
                                files: { ...before.page.files, ...read.files },
                            },
                            rows: [...before.rows, ...rowsRead.filter((r) => !known.has(r.key))],
                            columns: { ...before.columns, [columnId(group)]: read.next },
                            read: { ...readValues, ...before.read },
                        };
                    }
                    return cursor && before
                        ? {
                              ...before,
                              page: {
                                  ...before.page,
                                  next: read.next,
                                  truncated: read.truncated,
                                  users: { ...before.page.users, ...read.users },
                                  files: { ...before.page.files, ...read.files },
                              },
                              rows: [...before.rows, ...rowsRead],
                              read: { ...before.read, ...readValues },
                          }
                        : {
                              page: read,
                              rows: rowsRead,
                              read: readValues,
                              layout,
                              by: def,
                              ...(read.groups && layout === 'board'
                                  ? { columns: Object.fromEntries(read.groups.map((g) => [columnId(g.key), g.next])) }
                                  : {}),
                          };
                });
            },
            [routes, fail],
        );

        const open = useCallback(
            async (id: string, retried?: boolean) => {
                flushDraft();
                const epoch = ++opened.current;
                showing.current = id;
                // A rows read still out for the view left is dropped when it comes.
                turn.current++;
                setLoading(false);
                setPreparing(undefined);
                clearTimeout(prepareTimer.current);
                setViewId(id);
                setDefinition(undefined);
                setWorking(undefined);
                setRows(undefined);
                setUnsaved(false);
                restoredBase.current = undefined;
                // Its writes still out (from this mount or an earlier one) go first.
                const queued = viewWrites.get(keyOf(id));
                if (queued) {
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    await Promise.race([
                        queued,
                        new Promise((resolve) => (timer = setTimeout(resolve, WRITES_WAIT_MS))),
                    ]);
                    clearTimeout(timer);
                    if (opened.current !== epoch) {
                        return;
                    }
                }
                const draftAtRead = draftSeqs.get(keyOf(id));
                const { status, data } = await send<ViewDefinitionResponse>(
                    `${routes.view(id)}?schema=${DATASET_VIEWS_SCHEMA}`,
                    'GET',
                ).catch(() => OFFLINE as { status: number; data: ViewDefinitionResponse });
                // An earlier opening's answer, even of this same view, would wipe edits made since.
                if (opened.current !== epoch) {
                    return;
                }
                const parsed = viewDefinitionResponse.safeParse(data);
                if (status !== 200 || !parsed.success) {
                    fail(status, data, latest.current.t('dataspace.views:view-failed'));
                    return;
                }
                // What the server holds is now on screen: a change that couldn't be saved earlier
                // is gone from it, so it no longer stops an export, unless one was made since.
                const kept = keptDrafts.get(keptKey(id) ?? '');
                if (!kept && draftSeqs.get(keyOf(id)) === draftAtRead) {
                    draftsUnsaved.delete(keyOf(id));
                }
                setDefinition(parsed.data);
                const shownDef = parsed.data.draft?.definition ?? parsed.data.view;
                // A change that couldn't be saved is put back, not replaced by the server's copy.
                setWorking(kept?.definition ?? shownDef);
                setUnsaved(!!kept);
                restoredBase.current = kept?.baseVersion;
                readBy.current = shownDef;
                if (kept) {
                    // Not sent on its own: the person's Save or next edit does, or Try again.
                    draftsUnsaved.add(keyOf(id));
                }
                fromTop.current = false;
                calendarNow.current = shownDef.layout === 'calendar' ? calendarFor(shownDef) : undefined;
                setCalendarAt(calendarNow.current);
                await readRows(id, undefined, {
                    version: parsed.data.view.version,
                    draft: parsed.data.draft !== undefined,
                    retried,
                });
            },
            [routes, readRows, fail, flushDraft, keyOf, keptKey],
        );
        reopen.current = open;
        readAgain.current = readRows;

        useEffect(() => {
            setList(undefined);
            setDefinition(undefined);
            setWorking(undefined);
            setRows(undefined);
            setFailed(false);
            let live = true;
            void loadList().then((answer) => {
                if (live && answer) {
                    const first = firstView.current;
                    void open(first && answer.views.some((v) => v.id === first) ? first : answer.lastUsedViewId);
                }
            });
            return () => {
                live = false;
                leave();
            };
        }, [loadList, open, leave]);

        // A field's settings saved on this page (units, options): the editors must read values by
        // the new settings before taking another edit, so the list and the open view are read
        // again (a waiting edit is sent first, and the reopening waits for it).
        const fieldsSeen = useRef(fieldsSaved);
        useEffect(() => {
            if (fieldsSaved === fieldsSeen.current) {
                return;
            }
            fieldsSeen.current = fieldsSaved;
            void loadList();
            if (showing.current) {
                void open(showing.current);
            }
        }, [fieldsSaved, loadList, open]);

        // The dataset changed (rows edited in another tab, say): the open view's rows are read
        // again, by the definition on screen; edits waiting to be sent are left as they are. A view
        // saved elsewhere in the meantime reads as a newer version, and opens again.
        const refreshSeen = useRef(refreshed);
        const shownDefinition = useRef(definition);
        shownDefinition.current = definition;
        useEffect(() => {
            if (refreshed === refreshSeen.current) {
                return;
            }
            refreshSeen.current = refreshed;
            const id = showing.current;
            const now = shownDefinition.current;
            if (id && now && now.view.id === id) {
                void readRows(id, undefined, { version: now.view.version, draft: now.draft !== undefined });
            }
        }, [refreshed, readRows]);

        const markDraft = (id: string, hasDraft: boolean) =>
            setList(
                (before) =>
                    before && { ...before, views: before.views.map((v) => (v.id === id ? { ...v, hasDraft } : v)) },
            );

        /** An edit: shown at once, saved as the person's draft when the edits pause, then the rows again. */
        /** Queues `next` as view `id`'s draft, after every write to that view already queued. */
        const queueDraft = (id: string, next: ViewDefinition, baseVersion: number) => {
            const key = keyOf(id);
            const seq = bumpDraft(key);
            const epoch = opened.current;
            if (!isOwner(personId)) {
                return;
            }
            const gen = session();
            // Draft writes go one after another, so the server takes them in order; one a
            // later edit, a reset or a save has replaced before its turn isn't sent at all.
            const write = async () => {
                if (seq !== draftSeqs.get(key) || gen !== session() || !isOwner(personId)) {
                    return;
                }
                // The change kept when this write goes out: the one it takes if it works.
                const sentId = keptIdOf(id);
                const { status, data } = await send<ViewDraftSaved>(routes.draft(id), 'PUT', {
                    schema: DATASET_VIEWS_SCHEMA,
                    definition: next,
                    baseVersion,
                });
                // A reset or a save came after it: theirs is what counts.
                if (seq !== draftSeqs.get(key) || gen !== session() || !isOwner(personId)) {
                    return;
                }
                if (status === 200) {
                    markDraft(id, true);
                    if (keptIdOf(id) === sentId) {
                        draftsUnsaved.delete(key);
                        const kept = keptKey(id);
                        if (kept) {
                            keptDrafts.delete(kept);
                        }
                        if (showing.current === id) {
                            setUnsaved(false);
                        }
                    }
                } else {
                    draftsUnsaved.add(key);
                    keepDraft(id, next, baseVersion);
                }
                if (opened.current !== epoch) {
                    return;
                }
                if (status !== 200) {
                    setUnsaved(true);
                    fail(status, data, latest.current.t('dataspace.views:draft-failed'));
                    return;
                }
                setDefinition((before) => before && { ...before, draft: data.draft });
                readBy.current = data.draft.definition;
                if (data.draft.definition.layout === 'calendar' && !calendarNow.current) {
                    calendarNow.current = calendarFor(data.draft.definition);
                    setCalendarAt(calendarNow.current);
                }
                void readRows(id);
            };
            void queueWrite(key, write).catch((error: unknown) => {
                if (!ended(error) && gen === session()) {
                    if (seq === draftSeqs.get(key)) {
                        draftsUnsaved.add(key);
                        keepDraft(id, next, baseVersion);
                        if (opened.current === epoch) {
                            setUnsaved(true);
                        }
                    }
                    toast.error(latest.current.t('dataspace.views:draft-failed'));
                }
            });
        };
        const edit = (next: ViewDefinition) => {
            if (!viewId || !definition || busyNow.current) {
                return;
            }
            setWorking(next);
            clearTimeout(draftTimer.current);
            const id = viewId;
            const baseVersion = baseOf(definition);
            // The session it was made in: one still waiting when that session ends is never sent.
            const madeIn = session();
            const run = () => {
                if (madeIn === session() && isOwner(personId)) {
                    queueDraft(id, next, baseVersion);
                }
            };
            pendingDraft.current = run;
            draftTimer.current = setTimeout(() => {
                pendingDraft.current = undefined;
                run();
            }, DRAFT_DELAY_MS);
        };

        /** Sends the kept change again. */
        const retryKept = () => {
            const kept = viewId ? keptDrafts.get(keptKey(viewId) ?? '') : undefined;
            if (viewId && kept && working) {
                flushDraft();
                queueDraft(viewId, working, kept.baseVersion);
            }
        };
        /** The person's own choice to drop the change the server never got, and show its copy. */
        const discardKept = async () => {
            if (!viewId) {
                return;
            }
            settleDrafts(viewId);
            draftsUnsaved.delete(keyOf(viewId));
            forgetKept(viewId);
            await open(viewId);
        };

        const resetNow = async () => {
            if (!viewId || !definition) {
                return;
            }
            const epoch = opened.current;
            const id = viewId;
            // The edit on screen, and whether a write of it is waiting or queued: the reset
            // makes those obsolete, so if it fails the edit is queued again.
            const kept = working;
            const baseVersion = baseOf(definition);
            const unsent = !!pendingDraft.current || viewWrites.has(keyOf(id));
            settleDrafts(id);
            if (!isOwner(personId)) {
                return;
            }
            const gen = session();
            let sentId: string | undefined;
            // A connection that fails reads as a refusal.
            const { status, data } = await queueWrite(keyOf(id), () => {
                sentId = keptIdOf(id);
                return send(routes.draft(id), 'DELETE').catch(() => OFFLINE);
            });
            if (gen !== session()) {
                return;
            }
            if (status === 200) {
                consume(id, sentId, gen, epoch);
            }
            if (status !== 200) {
                // The draft still stands: the edit made just before goes to it after all.
                if (unsent && kept) {
                    queueDraft(id, kept, baseVersion);
                }
                if (opened.current === epoch) {
                    fail(status, data, latest.current.t('dataspace.views:reset-failed'));
                }
                return;
            }
            if (opened.current !== epoch) {
                return;
            }
            markDraft(viewId, false);
            // Read the view again: someone may have saved it since it was opened, and the
            // editors and the rows must both show it as it is now.
            await open(viewId);
        };

        /** Saves the draft as the view; `over` is keep mine after a conflict, over the version now stored. */
        const saveNow = async (over?: ViewDefinition) => {
            if (!viewId || !definition || !working) {
                return;
            }
            const epoch = opened.current;
            // A waiting edit is sent as the draft first, not dropped: if the save is refused
            // (a conflict, say), the edit is still kept; one that works removes the draft.
            flushDraft();
            const id = viewId;
            if (!isOwner(personId)) {
                return;
            }
            const gen = session();
            // What the person saves, and the version it was made over, fixed now: a draft write
            // still ahead of this one in the queue may change what the screen holds.
            const sending = working;
            const baseVersion = over ? over.version : baseOf(definition);
            let sentId: string | undefined;
            const { status, data } = await queueWrite(keyOf(viewId), () => {
                sentId = keptIdOf(id);
                return send<ViewSaved | ViewConflict>(routes.view(id), 'PUT', {
                    schema: DATASET_VIEWS_SCHEMA,
                    definition: sending,
                    baseVersion,
                    ...(over ? { overwrite: true } : {}),
                });
            });
            if (gen !== session()) {
                return;
            }
            if (status === 200) {
                consume(id, sentId, gen, epoch);
            }
            if (opened.current !== epoch) {
                // Saved, or refused, for a view the person has left: only the list changes.
                void loadList();
                return;
            }
            if (status === 409 && codeOf(data) === 'view_conflict') {
                setConflict(data as ViewConflict);
                return;
            }
            if (status !== 200) {
                fail(status, data, latest.current.t('dataspace.views:save-failed'));
                return;
            }
            const saved = (data as ViewSaved).view;
            restoredBase.current = undefined;
            setConflict(undefined);
            setDefinition({ ...definition, view: saved, draft: undefined });
            setWorking(saved);
            readBy.current = saved;
            toast.success(latest.current.t('dataspace.views:saved', { name: saved.name }));
            await loadList();
            if (opened.current !== epoch) {
                return;
            }
            await readRows(viewId, undefined, { version: saved.version, draft: false });
        };

        /** Take theirs: drop the draft and show the view as it is now. */
        const takeTheirsNow = async () => {
            if (!viewId || !definition || !conflict) {
                return;
            }
            const shown = conflict;
            const epoch = opened.current;
            setConflict(undefined);
            settleDrafts(viewId);
            const id = viewId;
            if (!isOwner(personId)) {
                return;
            }
            const gen = session();
            let sentId: string | undefined;
            // A connection that fails reads as a refusal: the choice comes back.
            const { status, data } = await queueWrite(keyOf(viewId), () => {
                sentId = keptIdOf(id);
                return send(routes.draft(id), 'DELETE').catch(() => OFFLINE);
            });
            if (gen !== session()) {
                return;
            }
            if (status === 200) {
                consume(id, sentId, gen, epoch);
            }
            if (opened.current !== epoch) {
                return;
            }
            if (status !== 200) {
                // The draft is still stored: keep it, and the choice, on screen.
                fail(status, data, latest.current.t('dataspace.views:reset-failed'));
                setConflict(shown);
                return;
            }
            markDraft(viewId, false);
            // Read the view again rather than take the conflict's copy: it may have been
            // saved again since, and the editors and the rows must both show it as it is now.
            await open(viewId);
        };

        const saveAsNewNow = async (name: string, visibility: 'personal' | 'dataset') => {
            if (!viewId || !working) {
                return;
            }
            const epoch = opened.current;
            // A waiting edit is sent as the draft first, not dropped: if the save is refused
            // (a conflict, say), the edit is still kept; one that works removes the draft.
            flushDraft();
            // In the source view's queue: it removes that view's draft.
            const id = viewId;
            if (!isOwner(personId)) {
                return;
            }
            const gen = session();
            const sending = asNewView(working, name, visibility);
            let sentId: string | undefined;
            const { status, data } = await queueWrite(keyOf(viewId), () => {
                sentId = keptIdOf(id);
                return send<ViewSaved>(routes.views, 'POST', {
                    schema: DATASET_VIEWS_SCHEMA,
                    definition: sending,
                    // Always: a draft write still out when the dialog opened may have left a
                    // draft no state here shows, and removing none is harmless.
                    fromDraft: id,
                });
            });
            if (gen !== session()) {
                return;
            }
            if (status === 201 || status === 200) {
                consume(id, sentId, gen, epoch);
            }
            if (opened.current !== epoch) {
                // Saved, or refused, after the person left the view (or the dataset): stay where they are.
                void loadList();
                return;
            }
            if (status !== 201 && status !== 200) {
                fail(status, data, latest.current.t('dataspace.views:save-failed'));
                return;
            }
            setSavingAs(false);
            setConflict(undefined);
            toast.success(latest.current.t('dataspace.views:saved', { name: data.view.name }));
            await loadList();
            if (opened.current !== epoch) {
                return;
            }
            await open(data.view.id);
        };

        // Row writes ------------------------------------------------------------------

        /** A row as the server sent it, in place of every copy on screen; cells with an edit still out keep it. */
        const applyRow = (row: ViewRow, extra?: Pick<RowWritten, 'users' | 'files'>) => {
            answeredAt.current.set(row.key, ++writeSeq.current);
            // What the server holds now is what a cell with edits still out falls back to.
            for (const [id, out] of cellsOut.current) {
                const [key, field] = id.split('\n') as [string, string];
                if (key === row.key) {
                    out.confirmed = row.values[field] ?? null;
                }
            }
            setRows((before) => {
                if (!before) {
                    return before;
                }
                const values = { ...row.values };
                for (const [id, out] of cellsOut.current) {
                    const [key, field] = id.split('\n') as [string, string];
                    if (key === row.key) {
                        values[field] = out.to;
                    }
                }
                return {
                    ...before,
                    page: extra
                        ? {
                              ...before.page,
                              users: { ...before.page.users, ...extra.users },
                              files: { ...before.page.files, ...extra.files },
                          }
                        : before.page,
                    rows: before.rows.map((r) => (r.key === row.key ? { ...row, group: r.group, values } : r)),
                };
            });
        };
        /** One cell's value on screen, in every copy of its row. */
        const showCell = (key: string, field: string, value: WriteCell) =>
            setRows(
                (before) =>
                    before && {
                        ...before,
                        rows: before.rows.map((r) =>
                            r.key === key ? { ...r, values: { ...r.values, [field]: value } } : r,
                        ),
                    },
            );
        /** An edit of a cell sent: the value it shows, and (the first one out) the value read. */
        const editOut = (id: string, to: WriteCell, from: Cell) => {
            const now = cellsOut.current.get(id);
            cellsOut.current.set(id, { count: (now?.count ?? 0) + 1, to, confirmed: now ? now.confirmed : from });
            setPending(new Set(cellsOut.current.keys()));
        };
        /** An edit of a cell answered: how many are still out, and the value the server stands by. */
        const editIn = (id: string) => {
            const now = cellsOut.current.get(id)!;
            const left = now.count - 1;
            if (left > 0) {
                now.count = left;
            } else {
                cellsOut.current.delete(id);
            }
            setPending(new Set(cellsOut.current.keys()));
            return { left, confirmed: now.confirmed };
        };

        /**
         * A cell edit: shown at once, then sent as a compare-and-set from the value the person
         * read. Written: the row as stored. Beaten: the row as it is now, and the choice. Refused
         * or unsent: the value read comes back, with why (and, unsent, a try again that sends the
         * same edit, which the server answers as written if it landed).
         */
        const editCell = (
            key: string,
            field: FieldDisplay,
            from: WriteCell,
            to: WriteCell,
            /** The session the edit was first made in: a try again after a sign-out is dropped. */
            madeIn = session(),
        ) => {
            const id = cellId(key, field.field);
            if (madeIn !== session() || !mounted.current) {
                return;
            }
            showCell(key, field.field, to);
            editOut(id, to, from);
            const run = (cellChains.current.get(key) ?? Promise.resolve()).then(async () => {
                const outcome =
                    madeIn === session()
                        ? await sendCellEdit(datasetId, table, key, { field: field.field, from, to })
                        : undefined;
                if (!mounted.current || !outcome) {
                    return;
                }
                const { left, confirmed } = editIn(id);
                const { t, message } = latest.current;
                switch (outcome.kind) {
                    case 'written':
                        applyRow(outcome.answer.row, outcome.answer);
                        setSaid(t('dataspace.views:edit.saved', { field: field.label }));
                        return;
                    case 'conflict':
                        applyRow(outcome.conflict.row, outcome.conflict);
                        setClashes((before) => [...before, { field, mine: to, conflict: outcome.conflict }]);
                        setSaid(t('dataspace.views:edit.conflict.title'));
                        return;
                    case 'offline':
                        if (!left) {
                            showCell(key, field.field, confirmed as WriteCell);
                        }
                        toast.error(t('dataspace.views:edit.offline', { field: field.label }), {
                            action: {
                                label: t('dataspace.views:edit.retry'),
                                onClick: () => editCell(key, field, from, to, madeIn),
                            },
                        });
                        return;
                    case 'refused': {
                        const why = refusal(outcome.status, outcome.body);
                        if (why?.code === 'row_gone') {
                            // Gone from here on: a read that began before this can't bring it back.
                            answeredAt.current.set(key, ++writeSeq.current);
                            goneRows.current.add(key);
                            setRows(
                                (before) => before && { ...before, rows: before.rows.filter((r) => r.key !== key) },
                            );
                        } else if (!left) {
                            showCell(key, field.field, confirmed as WriteCell);
                        }
                        toast.error(
                            message(why, t('dataspace.views:edit.failed', { field: field.label })),
                            // Nothing was saved, and the same change may go through now.
                            why?.code === VIEW_WRITE_CODES.datasetBusy
                                ? {
                                      action: {
                                          label: t('dataspace.views:edit.retry'),
                                          onClick: () => editCell(key, field, from, to, madeIn),
                                      },
                                  }
                                : undefined,
                        );
                    }
                }
            });
            const tail = run.catch(() => undefined);
            cellChains.current.set(key, tail);
            void tail.then(() => {
                if (cellChains.current.get(key) === tail) {
                    cellChains.current.delete(key);
                }
            });
        };

        const keepMine = () => {
            const [clash] = clashes;
            if (!clash) {
                return;
            }
            setClashes((before) => before.slice(1));
            const current = clash.conflict.current;
            // Over what the cell holds now: a list or a box as read; a blob is never a cell edited here.
            editCell(clash.conflict.row.key, clash.field, current as WriteCell, clash.mine);
        };
        const keepTheirs = () => setClashes((before) => before.slice(1));

        const rowAdded = (replayed: boolean) => {
            setAddingRow(false);
            toast.success(
                latest.current.t(replayed ? 'dataspace.views:new-row.already' : 'dataspace.views:new-row.added'),
            );
            // Read from the top: the view's filter and sort place it (or leave it out).
            if (viewId) {
                void readRows(viewId);
            }
        };

        /** Exports the view as the person sees it (their draft, once a change still waiting is in). */
        const exportCsv = async () => {
            if (!viewId || exporting) {
                return;
            }
            const id = viewId;
            setExporting(true);
            try {
                flushDraft();
                // The export reads the draft the server holds: it must be the one on screen.
                const queued = viewWrites.get(keyOf(id));
                if (queued) {
                    let timer: ReturnType<typeof setTimeout> | undefined;
                    const waited = await Promise.race([
                        queued.then(() => 'in' as const),
                        new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), WRITES_WAIT_MS))),
                    ]);
                    clearTimeout(timer);
                    if (waited === 'late') {
                        toast.error(latest.current.t('dataspace.views:export.draft-unsaved'));
                        return;
                    }
                }
                if (draftsUnsaved.has(keyOf(id))) {
                    toast.error(latest.current.t('dataspace.views:export.draft-unsaved'));
                    return;
                }
                const { t, message } = latest.current;
                const outcome = await fetchExport(datasetId, table, id, viewerTimeZone(), `${table}.csv`);
                if (!mounted.current) {
                    return;
                }
                switch (outcome.kind) {
                    case 'file':
                        saveFile(outcome.blob, outcome.name);
                        setSaid(t('dataspace.views:export.done'));
                        return;
                    case 'too_large':
                        toast.error(
                            t('dataspace.views:export.too-many', {
                                rows: outcome.refusal.rows,
                                limit: outcome.refusal.limit,
                            }),
                        );
                        return;
                    case 'offline':
                        toast.error(t('dataspace.views:export.failed'));
                        return;
                    case 'refused':
                        toast.error(message(refusal(outcome.status, outcome.body), t('dataspace.views:export.failed')));
                }
            } finally {
                if (mounted.current) {
                    setExporting(false);
                }
            }
        };

        /** A calendar moved to another range or day: its rows are read for the days it now shows. */
        const navigateCalendar = (anchor: string, span: CalendarSpan) => {
            calendarNow.current = { anchor, span };
            setCalendarAt(calendarNow.current);
            if (viewId) {
                void readRows(viewId);
            }
        };
        /** A list or gallery opened at today, read from the top (or back at today). */
        const readFromTop = (top: boolean) => {
            fromTop.current = top;
            if (viewId) {
                void readRows(viewId);
            }
        };
        const [openKey, setOpenKey] = useState<string>();
        const columnLabel = useColumnLabel(rows?.page.users ?? {});
        const entryTitle = useEntryTitle(rows?.page.users ?? {}, rows?.page.files ?? {});

        const reset = () => whileBusy(resetNow, 'dataspace.views:reset-failed');
        const save = (over?: ViewDefinition) => whileBusy(() => saveNow(over), 'dataspace.views:save-failed');
        const takeTheirs = () => whileBusy(takeTheirsNow, 'dataspace.views:reset-failed');
        const saveAsNew = (name: string, visibility: 'personal' | 'dataset') =>
            whileBusy(() => saveAsNewNow(name, visibility), 'dataspace.views:save-failed');

        if (failed) {
            return (
                <p role="alert" className="text-sm text-destructive">
                    {t('dataspace.views:list-failed')}
                </p>
            );
        }
        if (!list || !viewId) {
            return <p className="text-sm text-muted-foreground">{t('dataspace.views:loading')}</p>;
        }
        const summary = list.views.find((v) => v.id === viewId);
        // A connected agent or a socio made the open view: from the list, as its tab's mark is.
        const createdVia = summary?.createdVia;
        const reading = working ? readViewDefinition(working, 'web') : undefined;
        // The open view's field metadata, read with it (a field's settings may have changed since the list).
        const fields = definition?.fields ?? list.fields;
        const entries = working ? fieldEntries(working, fields) : [];
        const dirty = !!definition?.draft || (!!working && !!definition && working !== definition.view);
        const canSave = viewId !== DEFAULT_VIEW && (summary?.visibility === 'personal' || list.rights.saveShared);
        const filterCount = (() => {
            // A filter of a shape from a newer version (read-only here) counts as one.
            const f = working?.query.filter as unknown;
            if (!f || typeof f !== 'object') {
                return f ? 1 : 0;
            }
            const nodes = 'all' in f ? f.all : 'any' in f ? f.any : undefined;
            return Array.isArray(nodes) ? nodes.length : 1;
        })();
        const viewName = summary
            ? summary.id === DEFAULT_VIEW
                ? t('dataspace.views:default-name')
                : summary.name
            : '';
        // Rows take edits and new rows here: the person may write a keyed, transactional table no plugin writes.
        const writable = rowsWritable(list);
        const editing: TableEditing | undefined = writable
            ? {
                  canEdit: (field) => cellEditable(field, list),
                  onEdit: (row, field, to, from) => editCell(row.key, field, from as WriteCell, to),
                  pending,
                  onUploaded: (uploaded) =>
                      setRows(
                          (before) =>
                              before && {
                                  ...before,
                                  page: { ...before.page, files: { ...before.page.files, ...uploaded } },
                              },
                      ),
              }
            : undefined;
        // What the rows on screen were read as: their layout and the fields it draws from.
        const layout = rows?.layout ?? reading?.layout ?? 'table';
        const byDef = rows?.by ?? working;
        const titleField = byDef ? resolveTitleField(byDef, fields) : null;
        const titleMeta = fields.find((f) => !f.missing && f.field === titleField);
        const present = fields.filter((f) => !f.missing);
        const boardField = present.find((f) => f.field === byDef?.options.groupField);
        const dateField = present.find((f) => f.field === (rows?.page.range?.dateField ?? byDef?.options.dateField));
        const sumName = byDef ? boardSum(byDef) : undefined;
        const sumField = present.find((f) => f.field === sumName);
        const rowsLabel = t('dataspace.views:rows-label', { view: viewName, table });
        const openRow = openKey ? rows?.rows.find((r) => r.key === openKey) : undefined;
        const layoutRows = {
            fields: rows?.page.fields ?? [],
            compact: rows?.page.compact ?? [],
            titleField,
            title: titleMeta,
            rows: rows?.rows ?? [],
            users: rows?.page.users ?? {},
            files: rows?.page.files ?? {},
            busy: loading,
            editing,
            onOpen: (row: ViewRow) => setOpenKey(row.key),
        };
        const formFields = newRowFields(
            fields.filter((f) => !f.missing),
            (field) => cellEditable(field, list),
        );
        // Why a person who may write the dataset can't edit its rows here.
        const readOnlyNote = !list.rights.write
            ? undefined
            : list.rights.writtenBy
              ? t('dataspace.views:edit.written-by', { plugin: list.rights.writtenBy })
              : list.table.analytical
                ? t('dataspace.views:edit.analytical')
                : !list.table.hasKey
                  ? t('dataspace.views:edit.no-key')
                  : undefined;
        if (clashes[0]) {
            clashKey.current = clashes[0].conflict.row.key;
        }
        // A page's own empty state (factory-292): no rows at all, nothing more to load, no filter on,
        // and not an answer cut short (its first row too big to send: the usual note says so).
        const showEmpty =
            !!emptyState &&
            !!rows &&
            !loading &&
            !rows.page.truncated &&
            layout !== 'calendar' &&
            filterCount === 0 &&
            rows.rows.length === 0 &&
            !rows.page.next &&
            !Object.values(rows.columns ?? {}).some(Boolean);
        return (
            <section
                ref={viewRoot}
                className="grid gap-3"
                data-slot="table-view"
                aria-label={t('dataspace.views:label', { table })}
            >
                <ViewSwitcher
                    views={list.views}
                    current={viewId}
                    label={t('dataspace.views:switcher', { table })}
                    onSelect={(id) => id !== viewId && void open(id)}
                />
                {createdVia && (
                    <p
                        className="rounded-md border bg-muted/50 px-3 py-2 text-sm"
                        data-slot="view-made-by"
                        data-via={createdVia.kind}
                    >
                        {createdVia.kind === 'agent'
                            ? t('dataspace.views:made-by.agent')
                            : t('dataspace.views:made-by.socio')}
                    </p>
                )}
                {working && reading && (
                    <div
                        className="flex flex-wrap items-center gap-2"
                        role="toolbar"
                        aria-label={t('dataspace.views:toolbar')}
                    >
                        <Tool
                            icon={<Filter />}
                            label={t('dataspace.views:tools.filter')}
                            count={filterCount}
                            busy={busy}
                        >
                            <FilterEditor
                                key={viewId}
                                filter={working.query.filter}
                                fields={fields}
                                users={rows?.page.users ?? {}}
                                readOnly={reading.readOnly.filter}
                                onChange={(filter) => edit(withQuery(working, 'filter', filter))}
                            />
                        </Tool>
                        <Tool
                            icon={<ArrowUpDown />}
                            label={t('dataspace.views:tools.sort')}
                            count={working.query.sort?.length}
                            busy={busy}
                        >
                            <SortEditor
                                sort={working.query.sort}
                                fields={fields}
                                readOnly={reading.readOnly.sort}
                                onChange={(sort) => edit(withQuery(working, 'sort', sort))}
                            />
                        </Tool>
                        {/* A board and a calendar group by their own field or dates, never by `groupBy`. */}
                        {reading.layout !== 'board' && reading.layout !== 'calendar' && (
                            <Tool
                                icon={<Layers />}
                                label={t('dataspace.views:tools.group')}
                                count={working.query.groupBy?.length}
                                busy={busy}
                            >
                                <GroupEditor
                                    group={groupField(working.query.groupBy)}
                                    fields={fields}
                                    readOnly={reading.readOnly.groupBy}
                                    onChange={(group) =>
                                        edit(withQuery(working, 'groupBy', withGroup(working.query.groupBy, group)))
                                    }
                                />
                            </Tool>
                        )}
                        <Tool icon={<LayoutGrid />} label={t('dataspace.views:tools.layout')} busy={busy}>
                            {reading.layoutNote ? (
                                <p className="text-sm text-muted-foreground">{t('dataspace.views:newer-layout')}</p>
                            ) : (
                                <LayoutSettings
                                    view={working}
                                    fields={fields}
                                    personColumns={(rows?.layout === 'board' ? (rows.page.groups ?? []) : []).flatMap(
                                        (g) => (g.key === null ? [] : [g.key]),
                                    )}
                                    columnLabel={(field, key) => columnLabel(field, key)}
                                    calendarModeReadOnly={reading.readOnly.calendarMode}
                                    onChange={edit}
                                />
                            )}
                        </Tool>
                        <Tool icon={<Columns3 />} label={t('dataspace.views:tools.fields')} busy={busy}>
                            <FieldsEditor
                                entries={entries}
                                fields={fields}
                                onChange={(next) => edit({ ...working, fields: next })}
                            />
                        </Tool>
                        {!dirty && (
                            <Button type="button" variant="ghost" size="sm" onClick={() => setSavingAs(true)}>
                                {t('dataspace.views:save-as-new')}
                            </Button>
                        )}
                        <span className="ms-auto flex flex-wrap gap-2">
                            {writable && (
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-part="new-row-button"
                                    onClick={() => setAddingRow(true)}
                                >
                                    <Plus /> {t('dataspace.views:new-row.open')}
                                </Button>
                            )}
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                data-part="export-button"
                                disabled={exporting}
                                aria-busy={exporting || undefined}
                                onClick={() => void exportCsv()}
                            >
                                <Download /> {t('dataspace.views:export.open')}
                            </Button>
                        </span>
                    </div>
                )}
                {unsaved && (
                    <div
                        className="flex flex-wrap items-center gap-2 rounded-md border border-destructive px-3 py-2 text-sm"
                        data-slot="draft-unsaved"
                        role="alert"
                    >
                        <span>{t('dataspace.views:draft.unsaved')}</span>
                        <Button size="sm" disabled={busy} onClick={retryKept}>
                            {t('dataspace.views:draft.retry')}
                        </Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void discardKept()}>
                            {t('dataspace.views:draft.discard')}
                        </Button>
                    </div>
                )}
                {dirty && (
                    <div
                        className="flex flex-wrap items-center gap-2 rounded-md border border-dashed px-3 py-2 text-sm"
                        data-slot="draft-bar"
                        role="status"
                    >
                        <span>
                            {canSave && summary?.visibility !== 'personal'
                                ? t('dataspace.views:draft.shared')
                                : t('dataspace.views:draft.own')}
                        </span>
                        {canSave && (
                            <Button size="sm" disabled={busy} onClick={() => void save()}>
                                {summary?.visibility === 'personal'
                                    ? t('dataspace.views:draft.save')
                                    : t('dataspace.views:draft.save-shared')}
                            </Button>
                        )}
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => setSavingAs(true)}>
                            {t('dataspace.views:save-as-new')}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void reset()}>
                            {t('dataspace.views:draft.reset')}
                        </Button>
                    </div>
                )}
                {preparing !== undefined && (
                    <p className="text-sm text-muted-foreground" role="status" data-slot="rows-preparing">
                        {t('dataspace.views:preparing', { percent: preparing })}
                    </p>
                )}
                {readOnlyNote && (
                    <p className="text-sm text-muted-foreground" data-slot="rows-read-only">
                        {readOnlyNote}
                    </p>
                )}
                {reading?.layoutNote && (
                    <p className="text-sm text-muted-foreground">{t('dataspace.views:newer-layout')}</p>
                )}
                {!!definition?.skipped.length && list.rights.write && (
                    <div className="text-sm text-muted-foreground" data-slot="view-skipped">
                        <p>{t('dataspace.views:skipped')}</p>
                        <ul className="list-disc ps-5">
                            {definition.skipped.map((part) => (
                                <li key={part.path}>{problemWords(part)}</li>
                            ))}
                        </ul>
                    </div>
                )}
                {preparing === undefined && showEmpty && emptyState && (
                    <div
                        className="grid justify-items-center gap-1 rounded-lg border border-dashed px-6 py-12 text-center"
                        data-slot="view-empty"
                    >
                        <p className="font-medium">{emptyState.title}</p>
                        {emptyState.body && (
                            <p className="max-w-prose text-sm text-muted-foreground">{emptyState.body}</p>
                        )}
                    </div>
                )}
                {preparing === undefined &&
                    !showEmpty &&
                    (layout === 'list' ? (
                        <ListView label={rowsLabel} {...layoutRows} />
                    ) : layout === 'gallery' ? (
                        <GalleryView
                            label={rowsLabel}
                            {...layoutRows}
                            cover={rows?.by?.options.cardCover}
                            fileUrl={(id, thumb) => routes.file(id, { thumb })}
                        />
                    ) : layout === 'board' && boardField ? (
                        <BoardView
                            label={rowsLabel}
                            {...layoutRows}
                            groupField={boardField}
                            groups={rows?.page.groups ?? []}
                            columnNext={rows?.columns ?? {}}
                            sumField={sumField}
                            read={rows?.read ?? {}}
                            loading={loading}
                            onLoadColumn={(key, cursor) => void readRows(viewId, cursor, undefined, key)}
                        />
                    ) : layout === 'calendar' && dateField && calendarAt ? (
                        <CalendarView
                            label={rowsLabel}
                            {...layoutRows}
                            dateField={dateField}
                            endField={fields.find((f) => !f.missing && f.field === rows?.page.range?.endField)}
                            span={calendarAt.span}
                            anchor={calendarAt.anchor}
                            today={todayIn(viewerTimeZone())}
                            timeZone={viewerTimeZone()}
                            firstDay={weekStart()}
                            onNavigate={navigateCalendar}
                        />
                    ) : (
                        <ViewTable
                            datasetId={datasetId}
                            label={rowsLabel}
                            fields={rows?.page.fields ?? []}
                            entries={entries}
                            rows={rows?.rows ?? []}
                            groups={rows?.page.groups}
                            totals={rows?.page.totals}
                            totalOps={working?.totals}
                            users={rows?.page.users ?? {}}
                            files={rows?.page.files ?? {}}
                            busy={loading}
                            editing={editing}
                        />
                    ))}
                <p className="sr-only" aria-live="polite" data-slot="edit-status">
                    {said}
                </p>
                {layout !== 'board' && (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span aria-live="polite" className="text-muted-foreground" data-slot="view-count">
                            {rows
                                ? rows.page.next
                                    ? t('dataspace.views:shown-more', { count: rows.rows.length })
                                    : t('dataspace.views:shown', { count: rows.rows.length })
                                : ''}
                        </span>
                        {rows?.page.next && (
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={loading}
                                onClick={() => void readRows(viewId, rows.page.next!)}
                            >
                                {t('dataspace.views:load-more')}
                            </Button>
                        )}
                        {rows?.page.opensAt && (
                            <Button
                                variant="ghost"
                                size="sm"
                                data-part="from-top"
                                disabled={loading}
                                onClick={() => readFromTop(true)}
                            >
                                {t('dataspace.views:opens-at.earlier')}
                            </Button>
                        )}
                        {fromTop.current && OPENS_AT_TODAY.includes(layout) && (
                            <Button variant="ghost" size="sm" disabled={loading} onClick={() => readFromTop(false)}>
                                {t('dataspace.views:calendar.today')}
                            </Button>
                        )}
                        {rows?.page.truncated && !rows.page.next && (
                            <span className="text-muted-foreground">{t('dataspace.views:truncated')}</span>
                        )}
                    </div>
                )}
                <RowDetail
                    datasetId={datasetId}
                    row={openRow}
                    title={openRow ? entryTitle(openRow, titleMeta) : ''}
                    fields={rows?.page.fields ?? []}
                    users={rows?.page.users ?? {}}
                    files={rows?.page.files ?? {}}
                    editing={editing}
                    onClose={() => setOpenKey(undefined)}
                />
                <ConflictDialog
                    conflict={conflict}
                    fields={fields}
                    busy={busy}
                    onKeepMine={() => conflict && void save(conflict.current)}
                    onTakeTheirs={() => void takeTheirs()}
                    onSaveAsNew={() => {
                        setConflict(undefined);
                        setSavingAs(true);
                    }}
                    onClose={() => setConflict(undefined)}
                />
                <CellConflictDialog
                    clash={clashes[0]}
                    users={rows?.page.users ?? {}}
                    files={rows?.page.files ?? {}}
                    onKeepMine={keepMine}
                    onKeepTheirs={keepTheirs}
                    onCloseAutoFocus={(event) => {
                        const entry = clashKey.current
                            ? viewRoot.current?.querySelector<HTMLElement>(
                                  `[data-key="${CSS.escape(clashKey.current)}"] [data-part="open"]`,
                              )
                            : undefined;
                        if (entry) {
                            event.preventDefault();
                            entry.focus();
                        }
                    }}
                />
                {writable && (
                    <NewRowDialog
                        open={addingRow}
                        datasetId={datasetId}
                        table={table}
                        fields={formFields}
                        allFields={fields}
                        users={rows?.page.users ?? {}}
                        onCreated={(_answer, replayed) => rowAdded(replayed)}
                        onClose={() => setAddingRow(false)}
                    />
                )}
                <SaveAsNewDialog
                    open={savingAs}
                    initialName={t('dataspace.views:copy-name', { name: viewName })}
                    canShare={list.rights.saveShared}
                    onSave={saveAsNew}
                    onClose={() => setSavingAs(false)}
                />
            </section>
        );
    },
);
