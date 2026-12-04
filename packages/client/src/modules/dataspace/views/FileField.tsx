import { FileText, Paperclip, Upload, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { readApiErrorBody } from '@socio/shared/api-error';
import type { ViewFile } from '@socio/shared/dataset-views/contract';

import { useErrorText } from '../../../i18n/error-text';
import { ApiError } from '../../../lib/api';

import { FILE_ACCEPT, fileHref, isImage, thumbSrc, typeLabel, uploadDatasetFile, type UploadOutcome } from './files';

import { Button } from '@/components/ui/button';

/**
 * A file cell's files as chips: each with its name and type (the type its content has), an
 * image with its small picture, through the dataset's download route. `links` makes each
 * chip open its file (an image inline, anything else as a download); in a table's cell they
 * stay out of the Tab order (`linkTabIndex`), which moves by cell.
 */
export function FileChips({
    datasetId,
    ids,
    files,
    linkTabIndex,
    onRemove,
}: {
    datasetId: string;
    ids: readonly string[];
    files: Record<string, ViewFile>;
    linkTabIndex?: number;
    onRemove?: (id: string) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    if (!ids.length) {
        return null;
    }
    return (
        <ul className="flex min-w-0 flex-wrap gap-1" data-part="file-chips">
            {ids.map((id, index) => {
                const file = files[id];
                if (!file) {
                    return (
                        <li
                            key={`${id}|${index}`}
                            data-part="file-chip"
                            data-missing
                            className="flex items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground"
                        >
                            {t('dataspace.views:cell.file-not-available')}
                            {onRemove && (
                                <RemoveButton
                                    label={t('dataspace.views:files.remove', {
                                        name: t('dataspace.views:cell.file-not-available'),
                                    })}
                                    onRemove={() => onRemove(id)}
                                />
                            )}
                        </li>
                    );
                }
                const src = thumbSrc(datasetId, id, file);
                return (
                    <li
                        key={`${id}|${index}`}
                        data-part="file-chip"
                        data-type={file.type}
                        className="flex max-w-56 min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs"
                    >
                        <a
                            href={fileHref(datasetId, id, file)}
                            target="_blank"
                            rel="noopener noreferrer"
                            tabIndex={linkTabIndex}
                            className="flex min-w-0 items-center gap-1 hover:underline"
                            aria-label={t('dataspace.views:files.open', {
                                name: file.name,
                                type: typeLabel(file.type),
                            })}
                        >
                            {src ? (
                                <img
                                    src={src}
                                    alt=""
                                    loading="lazy"
                                    className="size-5 shrink-0 rounded-sm object-cover"
                                    data-part="file-thumb"
                                />
                            ) : isImage(file) ? null : (
                                <FileText className="size-4 shrink-0" aria-hidden />
                            )}
                            <span className="truncate">{file.name}</span>
                            <span className="shrink-0 text-muted-foreground">{typeLabel(file.type)}</span>
                        </a>
                        {onRemove && (
                            <RemoveButton
                                label={t('dataspace.views:files.remove', { name: file.name })}
                                onRemove={() => onRemove(id)}
                            />
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

function RemoveButton({ label, onRemove }: { label: string; onRemove: () => void }) {
    return (
        <button
            type="button"
            className="shrink-0 rounded-sm hover:bg-muted"
            aria-label={label}
            data-part="file-remove"
            onClick={onRemove}
        >
            <X className="size-3" aria-hidden />
        </button>
    );
}

/** An upload under way, or one that ended with a refusal. */
interface Sending {
    key: number;
    name: string;
    progress: number;
    problem?: string;
}

/**
 * A file field's value, edited: its files (each removable), and files added by the file picker
 * or by dropping them here. Each file is uploaded to the dataset with its progress shown and
 * told; once a batch is in, `onChange` has the ids with the new ones after, and `files` names
 * them. A refusal (too large, a type datasets don't take, too many at once) is told in words,
 * by file. `onBusy` says while an upload is out: the editor holding it stays open.
 */
export function FileInput({
    datasetId,
    ids,
    files,
    label,
    autoFocus,
    describedBy,
    invalid,
    disabled,
    onChange,
    onBusy,
    onRefused,
    onKeyDown,
}: {
    datasetId: string;
    ids: readonly string[];
    files: Record<string, ViewFile>;
    label: string;
    autoFocus?: boolean;
    describedBy?: string;
    invalid?: boolean;
    /** Takes no files and removes none (a form whose try is out or locked). */
    disabled?: boolean;
    /** `clean`: every file of the batch went in (a removal is always clean). */
    onChange: (ids: string[], uploaded: Record<string, ViewFile>, clean: boolean) => void;
    onBusy?: (busy: boolean) => void;
    /** A batch's refusals in words, once it is in, before `onBusy(false)`. */
    onRefused?: (problems: string[]) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const message = useErrorText(['dataspace', 'common']);
    const picker = useRef<HTMLInputElement>(null);
    const statusId = useId();
    const [sending, setSending] = useState<Sending[]>([]);
    const [said, setSaid] = useState('');
    const [over, setOver] = useState(false);
    const control = useRef<AbortController>(undefined);
    const seq = useRef(0);
    const latest = useRef({ ids, onChange, onBusy, onRefused });
    latest.current = { ids, onChange, onBusy, onRefused };
    // An editor closed mid-upload stops it.
    useEffect(() => () => control.current?.abort(), []);
    const busy = sending.some((s) => !s.problem);

    const refusalText = (outcome: Exclude<UploadOutcome, { kind: 'uploaded' } | { kind: 'aborted' }>) => {
        if (outcome.kind === 'offline') {
            return t('dataspace.views:files.offline');
        }
        const body = readApiErrorBody(outcome.body);
        const fallback =
            outcome.status === 413
                ? t('dataspace.views:files.too-large')
                : outcome.status === 415
                  ? t('dataspace.views:files.unsupported')
                  : outcome.status === 429
                    ? t('dataspace.views:files.too-many')
                    : t('dataspace.views:files.failed');
        return message(
            body?.error
                ? new ApiError(body.error, outcome.status, body.code, body.params, body.paramsRejected === true)
                : undefined,
            fallback,
        );
    };

    const upload = async (chosen: readonly File[]) => {
        if (!chosen.length || busy || disabled) {
            return;
        }
        const batch = chosen.map((file) => ({ file, key: ++seq.current }));
        setSending(batch.map(({ file, key }) => ({ key, name: file.name, progress: 0 })));
        latest.current.onBusy?.(true);
        const abort = new AbortController();
        control.current = abort;
        const added: Record<string, ViewFile> = {};
        const addedIds: string[] = [];
        const problems: string[] = [];
        for (const { file, key } of batch) {
            setSaid(t('dataspace.views:files.uploading', { name: file.name }));
            const outcome = await uploadDatasetFile(datasetId, file, {
                signal: abort.signal,
                onProgress: (fraction) =>
                    setSending((before) => before.map((s) => (s.key === key ? { ...s, progress: fraction } : s))),
            });
            if (outcome.kind === 'aborted') {
                return;
            }
            if (outcome.kind === 'uploaded') {
                const { id, ...entry } = outcome.file;
                added[id] = entry;
                addedIds.push(id);
                setSending((before) => before.filter((s) => s.key !== key));
                setSaid(t('dataspace.views:files.uploaded', { name: entry.name }));
                continue;
            }
            const problem = t('dataspace.views:files.refused', { name: file.name, why: refusalText(outcome) });
            problems.push(problem);
            setSending((before) => before.map((s) => (s.key === key ? { ...s, problem } : s)));
        }
        control.current = undefined;
        if (problems.length) {
            setSaid(problems.join(' '));
        }
        latest.current.onRefused?.(problems);
        latest.current.onBusy?.(false);
        if (addedIds.length) {
            latest.current.onChange([...latest.current.ids, ...addedIds], added, !problems.length);
        }
    };

    const drop = (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        setOver(false);
        if (disabled) {
            return;
        }
        void upload([...event.dataTransfer.files]);
    };

    return (
        <span
            className={`grid w-72 max-w-full min-w-0 gap-1 rounded-md border border-dashed p-1.5 whitespace-normal ${over ? 'border-primary bg-accent/50' : ''}`}
            data-slot="file-input"
            data-over={over || undefined}
            role="group"
            aria-label={label}
            aria-describedby={[describedBy, statusId].filter(Boolean).join(' ') || undefined}
            aria-invalid={invalid || undefined}
            aria-busy={busy || undefined}
            onDragOver={(event) => {
                if (!disabled && [...event.dataTransfer.types].includes('Files')) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'copy';
                    setOver(true);
                }
            }}
            onDragLeave={() => setOver(false)}
            onDrop={drop}
            onKeyDown={(event) => {
                // Only Escape and Tab are the editor's: Enter and Space press the buttons.
                if (event.key === 'Escape' && busy) {
                    control.current?.abort();
                    control.current = undefined;
                    setSending([]);
                    latest.current.onBusy?.(false);
                }
                if (event.key === 'Tab') {
                    // Tab moves among the files' links, their remove buttons and Add files; past
                    // the first or the last it is the editor's (saves and moves on), except while
                    // an upload is out (Escape stops it).
                    const stops = [
                        ...event.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'),
                    ];
                    const at = stops.indexOf(event.target as HTMLElement);
                    const leaving = at === -1 || (event.shiftKey ? at === 0 : at === stops.length - 1);
                    if (!leaving) {
                        event.preventDefault();
                        event.stopPropagation();
                        stops[at + (event.shiftKey ? -1 : 1)]?.focus();
                        return;
                    }
                    if (busy) {
                        event.preventDefault();
                        event.stopPropagation();
                        return;
                    }
                }
                if (event.key === 'Escape' || event.key === 'Tab') {
                    onKeyDown?.(event);
                } else {
                    event.stopPropagation();
                }
            }}
        >
            <FileChips
                datasetId={datasetId}
                ids={ids}
                files={files}
                onRemove={
                    busy || disabled
                        ? undefined
                        : (id) =>
                              latest.current.onChange(
                                  latest.current.ids.filter((v) => v !== id),
                                  {},
                                  true,
                              )
                }
            />
            {!ids.length && !sending.length && (
                <span className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Paperclip className="size-3" aria-hidden />
                    {t('dataspace.views:files.none')}
                </span>
            )}
            {sending.map((s) => (
                <span key={s.key} className="grid gap-0.5 text-xs" data-part="file-upload">
                    <span className="truncate">{s.name}</span>
                    {s.problem ? (
                        <span className="break-words text-destructive" data-part="file-problem">
                            {s.problem}
                        </span>
                    ) : (
                        <progress
                            className="h-1.5 w-full"
                            max={1}
                            value={s.progress}
                            aria-label={t('dataspace.views:files.progress', { name: s.name })}
                        />
                    )}
                </span>
            ))}
            <span className="flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    autoFocus={autoFocus}
                    // Not `disabled` while an upload is out: the focus stays on it, in the editor.
                    aria-disabled={busy || undefined}
                    disabled={disabled}
                    data-part="file-add"
                    onClick={() => !busy && picker.current?.click()}
                >
                    <Upload aria-hidden /> {t('dataspace.views:files.add')}
                </Button>
                <span className="text-xs text-muted-foreground">{t('dataspace.views:files.drop')}</span>
            </span>
            <input
                ref={picker}
                type="file"
                multiple
                accept={FILE_ACCEPT}
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                data-part="file-picker"
                onChange={(event) => {
                    const chosen = [...(event.target.files ?? [])];
                    event.target.value = '';
                    void upload(chosen);
                }}
            />
            <span id={statusId} className="sr-only" aria-live="polite" data-part="file-status">
                {said}
            </span>
        </span>
    );
}
