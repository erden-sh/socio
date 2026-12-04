import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { Cell, FieldDisplay, ViewFile, ViewUser, WriteCell } from '@socio/shared/dataset-views/contract';

import { fieldClass } from '../format';

import { FileInput } from './FileField';
import { PersonPicker } from './PersonPicker';
import { INCOMPLETE, draftOf, editorOf, readDraft, unchanged, type Draft, type DraftProblem } from './row-writes';
import { numberAdornment } from './view-model';
import { viewerTimeZone } from './ViewTable';

/** The choices of a select field: its options, and one since removed that the value still holds. */
function useChoices(field: FieldDisplay, held: readonly string[]) {
    const { t } = useTranslation(['dataspace.views']);
    const options = (field.settings.options ?? []).map((o) => ({ id: o.id, label: o.label, muted: false }));
    // An option since removed stays shown while a cell holds it, never offered once dropped.
    const gone = held
        .filter((id) => id && !options.some((o) => o.id === id))
        .map((id) => ({ id, label: t('dataspace.views:cell.unknown-option'), muted: true }));
    return [...options, ...gone];
}

/** What a file field's editor needs: the dataset its files are uploaded to, and their names. */
export interface FileContext {
    datasetId: string;
    files: Record<string, ViewFile>;
    /** Files uploaded here: named before any row answer carries them. */
    onUploaded: (files: Record<string, ViewFile>) => void;
    /** While an upload is out. */
    onBusy?: (busy: boolean) => void;
    /** A batch's refusals, in words, once it is in (before `onBusy(false)`). */
    onRefused?: (problems: string[]) => void;
    /** No upload or removal now (a new row's try is out, or locked for its retry). */
    disabled?: boolean;
}

/**
 * The control a field's value is typed in, by its kind, holding the person's draft as typed: a
 * number's text is never rewritten mid-keystroke (`1.` on the way to `1.05` stays), and only
 * reads as a value when it is sent. Used in a cell and in the new-row form. A person is picked
 * from the workspace's directory (`PersonPicker`); a file field's files are uploaded here
 * (`FileInput`, with `fileContext`).
 */
export function ValueInput({
    field,
    draft,
    users,
    label,
    problem,
    autoFocus,
    fileContext,
    onDraft,
    onKeyDown,
}: {
    field: FieldDisplay;
    draft: Draft;
    users: Record<string, ViewUser>;
    label: string;
    problem?: string;
    autoFocus?: boolean;
    fileContext?: FileContext;
    /** `commit`: a file field's change that is written at once (an upload with no refusal, a removal). */
    onDraft: (draft: Draft, commit?: boolean) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const unitId = useId();
    const problemId = useId();
    const editor = editorOf(field);
    // A list with nothing to choose still takes the focus, so its keys (Escape, Tab) work.
    const nothing = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (autoFocus) {
            nothing.current?.focus();
        }
        // Once, as autoFocus does.
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- focus on mount only
    }, []);
    const held = Array.isArray(draft) ? draft : typeof draft === 'string' ? [draft] : [];
    const choices = useChoices(field, held);
    const person = field.kind === 'person' || field.kind === 'people';
    const described = [problem ? problemId : '', editor === 'number' && numberAdornment(field) ? unitId : '']
        .filter(Boolean)
        .join(' ');
    const common = {
        'aria-label': label,
        'aria-invalid': problem ? true : undefined,
        'aria-describedby': described || undefined,
        'aria-required': field.required || undefined,
        autoFocus,
        onKeyDown,
    };
    let control: ReactElement;
    switch (person && (editor === 'choice' || editor === 'choices') ? 'person' : editor) {
        case 'person':
            control = (
                <PersonPicker
                    multiple={editor === 'choices'}
                    value={held.filter(Boolean)}
                    users={users}
                    label={label}
                    autoFocus={autoFocus}
                    invalid={!!problem}
                    describedBy={common['aria-describedby']}
                    required={field.required}
                    onChange={(ids) => onDraft(editor === 'choices' ? ids : (ids[0] ?? ''))}
                    onKeyDown={onKeyDown}
                />
            );
            break;
        case 'files':
            control = fileContext ? (
                <FileInput
                    datasetId={fileContext.datasetId}
                    ids={held.filter(Boolean)}
                    files={fileContext.files}
                    label={label}
                    autoFocus={autoFocus}
                    invalid={!!problem}
                    describedBy={common['aria-describedby']}
                    onBusy={fileContext.onBusy}
                    onRefused={fileContext.onRefused}
                    disabled={fileContext.disabled}
                    onChange={(ids, uploaded, clean) => {
                        if (Object.keys(uploaded).length) {
                            fileContext.onUploaded(uploaded);
                        }
                        onDraft(ids, clean);
                    }}
                    onKeyDown={onKeyDown}
                />
            ) : (
                <span ref={nothing} tabIndex={0} className="text-sm text-muted-foreground" onKeyDown={onKeyDown}>
                    {t('dataspace.views:edit.no-choices')}
                </span>
            );
            break;
        case 'checkbox':
            control = (
                <input
                    type="checkbox"
                    {...common}
                    className="size-4 justify-self-start"
                    checked={draft === true}
                    onChange={(event) => onDraft(event.target.checked)}
                />
            );
            break;
        case 'choice':
            control = (
                <select
                    {...common}
                    className={`${fieldClass} w-full min-w-0`}
                    value={typeof draft === 'string' ? draft : ''}
                    onChange={(event) => onDraft(event.target.value)}
                >
                    <option value="">{t('dataspace.views:edit.none')}</option>
                    {choices.map((c) => (
                        <option key={c.id} value={c.id} disabled={c.muted}>
                            {c.label}
                        </option>
                    ))}
                </select>
            );
            break;
        case 'choices': {
            const chosen = Array.isArray(draft) ? draft : [];
            control = (
                <fieldset
                    className="grid max-h-48 gap-1 overflow-y-auto rounded-md border bg-background p-2"
                    aria-describedby={common['aria-describedby']}
                    onKeyDown={(event) => {
                        // Up and Down move between the choices (Space checks one); Tab leaves.
                        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                            const boxes = [
                                ...event.currentTarget.querySelectorAll<HTMLInputElement>('input:not(:disabled)'),
                            ];
                            const at = boxes.indexOf(event.target as HTMLInputElement);
                            const next =
                                boxes[
                                    Math.max(0, Math.min(boxes.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))
                                ];
                            event.preventDefault();
                            event.stopPropagation();
                            next?.focus();
                            return;
                        }
                        onKeyDown?.(event);
                    }}
                >
                    <legend className="sr-only">{label}</legend>
                    {!choices.length && (
                        <span ref={nothing} tabIndex={0} className="text-sm text-muted-foreground">
                            {t('dataspace.views:edit.no-choices')}
                        </span>
                    )}
                    {choices.map((c, i) => (
                        <label key={c.id} className="flex items-center gap-2 text-sm">
                            <input
                                type="checkbox"
                                autoFocus={autoFocus && i === 0}
                                checked={chosen.includes(c.id)}
                                // A chosen one no longer offered can be unchosen, never chosen again.
                                disabled={c.muted && !chosen.includes(c.id)}
                                onChange={() =>
                                    onDraft(
                                        chosen.includes(c.id) ? chosen.filter((id) => id !== c.id) : [...chosen, c.id],
                                    )
                                }
                            />
                            <span className={c.muted ? 'text-muted-foreground' : undefined}>{c.label}</span>
                        </label>
                    ))}
                </fieldset>
            );
            break;
        }
        case 'long_text':
            control = (
                <textarea
                    {...common}
                    className={`${fieldClass} h-auto min-h-16 w-full min-w-0 py-1`}
                    value={typeof draft === 'string' ? draft : ''}
                    onChange={(event) => onDraft(event.target.value)}
                />
            );
            break;
        default: {
            const type =
                editor === 'number'
                    ? 'text'
                    : editor === 'date'
                      ? 'date'
                      : editor === 'datetime'
                        ? 'datetime-local'
                        : field.kind === 'email'
                          ? 'email'
                          : field.kind === 'url'
                            ? 'url'
                            : field.kind === 'phone'
                              ? 'tel'
                              : 'text';
            const input = (
                <input
                    type={type}
                    // Numbers as typed: a text input with a decimal keyboard, so `1.` or `-` stays.
                    inputMode={editor === 'number' ? 'decimal' : undefined}
                    {...common}
                    className={`${fieldClass} w-full min-w-0`}
                    // A half-typed date reads as "" in the input (so React leaves its segments be).
                    value={typeof draft === 'string' && draft !== INCOMPLETE ? draft : ''}
                    onChange={(event) => onDraft(event.target.validity.badInput ? INCOMPLETE : event.target.value)}
                />
            );
            const adornment = editor === 'number' ? numberAdornment(field) : undefined;
            control = adornment ? (
                <span className="flex min-w-0 items-center gap-1">
                    <span id={unitId} className="text-sm text-muted-foreground">
                        {adornment}
                    </span>
                    {input}
                </span>
            ) : (
                input
            );
        }
    }
    return (
        <span className="grid min-w-0 gap-1">
            {control}
            {problem && (
                <span id={problemId} className="text-xs text-destructive" data-part="value-problem">
                    {problem}
                </span>
            )}
        </span>
    );
}

/** A draft's problem in the person's words. */
export function useProblemText() {
    const { t } = useTranslation(['dataspace.views']);
    return (problem: DraftProblem | undefined) =>
        problem === undefined ? undefined : t(`dataspace.views:edit.problem.${problem}`);
}

/** How an edit in a cell ended: sent with the value, or left (Escape, nothing changed), and where focus goes. */
export type EditEnd = {
    to?: WriteCell;
    /** With `to`: the value the editor opened on, whatever the row read since holds. */
    from?: Cell;
    move?: 'next' | 'previous';
    /** Ended by the focus leaving the cell: it is not taken back. */
    left?: boolean;
};

/** What an open editor holds, kept by the table so it outlives a remount (rows read again, reordered). */
export interface EditorMemory {
    opened: Cell;
    draft: Draft;
    touched: boolean;
}

/**
 * A cell being edited (CB-451, step 9), spreadsheet style: Enter (Shift+Enter in long text
 * keeps a new line) saves, Tab and Shift+Tab save and move on, Escape cancels, and leaving
 * the cell saves. A value that can't be read (a number that isn't one) is told beside it, and
 * the editor keeps it and the focus until it is put right or Escape cancels it.
 */
export function CellEditor({
    field,
    value,
    users,
    memory,
    remember,
    fileContext,
    onEnd,
}: {
    field: FieldDisplay;
    value: Cell | undefined;
    users: Record<string, ViewUser>;
    /** For a file field: where its uploads go. */
    fileContext?: FileContext;
    /** What this editor held before a remount: taken up again as it was. */
    memory?: EditorMemory;
    remember?: (memory: EditorMemory) => void;
    onEnd: (end: EditEnd) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const problemText = useProblemText();
    const zone = viewerTimeZone();
    // The value the editor opened on: the edit's baseline, even if the rows are read again
    // meanwhile (a change from elsewhere then answers as a conflict, never overwritten unseen).
    const [opened] = useState(() => (memory ? memory.opened : (value ?? null)));
    const [draft, setDraft] = useState<Draft>(() => (memory ? memory.draft : draftOf(opened, field, zone)));
    const [problem, setProblem] = useState<DraftProblem>();
    const box = useRef<HTMLDivElement>(null);
    const ended = useRef(false);
    // Nothing typed or chosen: nothing is sent, whatever the editor shows (a datetime's input
    // holds minutes only, so reading it back would drop the seconds it was stored with).
    const touched = useRef(memory?.touched ?? false);
    const latest = useRef({ draft, onEnd });
    latest.current = { draft, onEnd };
    // A file field's upload still out: the editor stays open whatever has the focus.
    const uploading = useRef(false);
    // The person left the cell while an upload was out: once it is in, what went in is saved
    // and the editor closes, its refusals told in a toast (the editor that showed them is gone).
    const leftDuring = useRef(false);
    const refused = useRef<string[]>([]);
    const leaveNow = () => {
        leftDuring.current = false;
        if (refused.current.length) {
            toast.error(refused.current.join(' '));
            refused.current = [];
        }
        finish('leave');
    };
    const files = editorOf(field) === 'files';

    /** Ends the edit once: with the value when it reads and changed anything. */
    const finish = (how: 'save' | 'cancel' | 'leave', move?: EditEnd['move']) => {
        if (ended.current) {
            return;
        }
        // A file field's upload still out is never cut short by a save: only Escape stops it.
        if (uploading.current && how !== 'cancel') {
            return;
        }
        if (how === 'cancel') {
            ended.current = true;
            latest.current.onEnd({ move });
            return;
        }
        if (!touched.current) {
            ended.current = true;
            latest.current.onEnd({ move, left: how === 'leave' || undefined });
            return;
        }
        const read = readDraft(latest.current.draft, field, zone, opened);
        if (!read.ok) {
            setProblem(read.problem);
            if (how === 'leave') {
                // Kept, not dropped: the focus comes back to it.
                setTimeout(() => box.current?.querySelector<HTMLElement>('input, select, textarea')?.focus(), 0);
            }
            return;
        }
        ended.current = true;
        const left = how === 'leave' || undefined;
        latest.current.onEnd(
            unchanged(opened, read.value, field) ? { move, left } : { to: read.value, from: opened, move, left },
        );
    };
    const keyDown = (event: KeyboardEvent<HTMLElement>) => {
        // The table's own keys (arrows, Home, End) stay in the editor.
        event.stopPropagation();
        if (event.key === 'Escape') {
            event.preventDefault();
            finish('cancel');
        } else if (event.key === 'Enter' && !(field.kind === 'long_text' && event.shiftKey)) {
            event.preventDefault();
            finish('save');
        } else if (event.key === 'Tab') {
            event.preventDefault();
            finish('save', event.shiftKey ? 'previous' : 'next');
        }
    };
    return (
        <div
            ref={box}
            className="relative min-w-40"
            data-slot="cell-editor"
            // Back in the cell: nothing to save on its behalf.
            onFocus={() => (leftDuring.current = false)}
            onBlur={(event) => {
                // Leaving the cell, not moving within it (a list of choices), saves. A file
                // field's editor stays while its upload is out, and while the browser's file
                // picker (another window) has the focus.
                if (files && !document.hasFocus()) {
                    return;
                }
                if (files && uploading.current) {
                    if (!box.current?.contains(event.relatedTarget as Node | null)) {
                        leftDuring.current = true;
                    }
                    return;
                }
                if (!box.current?.contains(event.relatedTarget as Node | null)) {
                    finish('leave');
                }
            }}
        >
            <ValueInput
                field={field}
                draft={draft}
                users={users}
                label={t('dataspace.views:edit.label', { field: field.label })}
                problem={problemText(problem)}
                autoFocus
                fileContext={
                    fileContext && {
                        ...fileContext,
                        onBusy: (busy) => {
                            uploading.current = busy;
                            fileContext.onBusy?.(busy);
                            if (!busy && leftDuring.current) {
                                // Nothing went in (every file refused): close all the same, once
                                // a draft that did come in has had its turn.
                                setTimeout(() => {
                                    if (leftDuring.current && !ended.current) {
                                        leaveNow();
                                    }
                                }, 0);
                            }
                        },
                        onRefused: (problems) => {
                            refused.current = problems;
                        },
                    }
                }
                onDraft={(next, commit) => {
                    touched.current = true;
                    setProblem(undefined);
                    setDraft(next);
                    remember?.({ opened, draft: next, touched: true });
                    if (files && leftDuring.current) {
                        latest.current.draft = next;
                        leaveNow();
                    } else if (files && commit) {
                        // An upload or a removal is written at once, as a compare-and-set from
                        // the files the editor opened on. With a refusal to read, it waits for
                        // the person to leave the cell.
                        latest.current.draft = next;
                        finish('save');
                    }
                }}
                onKeyDown={keyDown}
            />
        </div>
    );
}
