import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { ViewUser } from '@socio/shared/dataset-views/contract';
import { lowerText } from '@socio/shared/locale';

import { fieldClass } from '../format';

import { usePeopleNames, usePeopleSearch } from './people';

/** A choice offered before the directory's people (the viewer, `$me`, in a filter). */
export interface ExtraChoice {
    id: string;
    label: string;
}

/**
 * Picks one person or several from the workspace's directory (CB-451, step 10): a combobox
 * whose list searches `GET /api/people` as the person types, a page at a time. The people
 * chosen show by name (looked up when the view hasn't named them); a deactivated one is shown
 * as such and can be removed, never chosen again; an id nobody has reads "Unknown person".
 *
 * Keys: typing or Down opens the list, Up and Down move in it, Enter chooses (Enter with the
 * list closed is the editor's), Escape closes the list (with it closed, the editor's), and
 * Backspace in an empty search removes the last one chosen. Tab is the editor's.
 */
export function PersonPicker({
    multiple,
    value,
    users,
    label,
    extra = [],
    autoFocus,
    invalid,
    describedBy,
    required,
    onChange,
    onKeyDown,
}: {
    multiple: boolean;
    value: readonly string[];
    users: Record<string, ViewUser>;
    label: string;
    extra?: readonly ExtraChoice[];
    autoFocus?: boolean;
    invalid?: boolean;
    describedBy?: string;
    required?: boolean;
    onChange: (ids: string[]) => void;
    onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void;
}) {
    const { t } = useTranslation(['dataspace.views']);
    const listId = useId();
    const statusId = useId();
    const optionId = useId();
    const [query, setQuery] = useState('');
    const [open, setOpen] = useState(false);
    const [active, setActive] = useState(-1);
    // People chosen from the directory here: named without a lookup.
    const [picked, setPicked] = useState<Record<string, ViewUser>>({});
    const input = useRef<HTMLInputElement>(null);
    const known = { ...picked, ...users };
    const names = usePeopleNames(
        value.filter((id) => !extra.some((e) => e.id === id)),
        known,
    );
    const search = usePeopleSearch(query, open);
    const wanted = lowerText(query.trim());
    const offered = [
        ...extra
            .filter((e) => !wanted || lowerText(e.label).includes(wanted))
            .map((e) => ({ id: e.id, name: e.label })),
        // Never a deactivated person, whatever a page says; never one already chosen in a list.
        ...search.people
            .filter((p) => known[p.id]?.active !== false && !(multiple && value.includes(p.id)))
            .map((p) => ({ id: p.id, name: p.name })),
    ].filter((o) => !(multiple && value.includes(o.id)));
    const at = Math.min(active, offered.length - 1);
    const activeId = open && at >= 0 && offered[at] ? `${optionId}-${at}` : undefined;
    // The option the keys reach stays in sight in the list.
    useEffect(() => {
        if (activeId) {
            document.getElementById(activeId)?.scrollIntoView?.({ block: 'nearest' });
        }
    }, [activeId]);

    const nameOf = (id: string) => {
        const choice = extra.find((e) => e.id === id);
        if (choice) {
            return { text: choice.label, muted: false, unknown: false };
        }
        const user = names[id];
        if (user === null) {
            return { text: t('dataspace.views:cell.unknown-person'), muted: true, unknown: true };
        }
        if (!user) {
            return { text: t('dataspace.views:picker.looking-up'), muted: true, unknown: false };
        }
        return user.active
            ? { text: user.name, muted: false, unknown: false }
            : { text: t('dataspace.views:picker.deactivated', { name: user.name }), muted: true, unknown: false };
    };

    const choose = (choice: { id: string; name: string }) => {
        if (!extra.some((e) => e.id === choice.id)) {
            setPicked((before) => ({ ...before, [choice.id]: { name: choice.name, avatar: null, active: true } }));
        }
        onChange(multiple ? [...value, choice.id] : [choice.id]);
        setQuery('');
        setOpen(false);
        setActive(-1);
    };
    const remove = (id: string) => {
        onChange(value.filter((v) => v !== id));
        input.current?.focus();
    };
    const move = (step: number) => {
        if (!open) {
            setOpen(true);
            setActive(0);
            return;
        }
        const next = Math.max(0, Math.min(offered.length - 1, at + step));
        // At the end of what is listed, the next page.
        if (step > 0 && at >= offered.length - 1 && search.more) {
            search.loadMore();
        }
        setActive(next);
    };
    // A button's own keys (Enter, Space) press it; the editor's (Escape, Tab) are the editor's.
    const forward = (event: KeyboardEvent<HTMLElement>) => {
        if (event.key === 'Escape' || event.key === 'Tab') {
            onKeyDown?.(event);
        } else {
            event.stopPropagation();
        }
    };
    const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            event.stopPropagation();
            move(event.key === 'ArrowDown' ? 1 : -1);
            return;
        }
        if (event.key === 'Enter' && open && at >= 0 && offered[at]) {
            event.preventDefault();
            event.stopPropagation();
            choose(offered[at]);
            return;
        }
        if (event.key === 'Enter' && open && search.loading) {
            // The search for what is typed hasn't answered: Enter neither chooses nor saves yet.
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        if (event.key === 'Escape' && (open || query)) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setQuery('');
            setActive(-1);
            return;
        }
        if ((event.key === 'Backspace' || event.key === 'Delete') && !query && value.length) {
            event.preventDefault();
            event.stopPropagation();
            onChange(value.slice(0, -1));
            return;
        }
        onKeyDown?.(event);
    };

    const status = !open
        ? ''
        : search.loading
          ? t('dataspace.views:picker.searching')
          : search.failed
            ? t('dataspace.views:picker.failed')
            : !offered.length
              ? t('dataspace.views:picker.none-found')
              : t('dataspace.views:picker.found', { count: offered.length });

    return (
        <span className="relative grid min-w-0 gap-1" data-slot="person-picker">
            {!!value.length && (
                <ul className="flex flex-wrap gap-1" aria-label={t('dataspace.views:picker.chosen', { label })}>
                    {value.map((id) => {
                        const shown = nameOf(id);
                        return (
                            <li
                                key={id}
                                data-part="person-chip"
                                data-muted={shown.muted || undefined}
                                className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${shown.muted ? 'text-muted-foreground' : ''}`}
                            >
                                <span>{shown.text}</span>
                                <button
                                    type="button"
                                    className="rounded-full hover:bg-muted"
                                    aria-label={t('dataspace.views:picker.remove', { name: shown.text })}
                                    onClick={() => remove(id)}
                                    onKeyDown={forward}
                                >
                                    <X className="size-3" aria-hidden />
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
            <input
                ref={input}
                type="text"
                role="combobox"
                aria-label={label}
                aria-autocomplete="list"
                aria-expanded={open}
                aria-controls={listId}
                aria-activedescendant={activeId}
                aria-invalid={invalid || undefined}
                aria-required={required || undefined}
                aria-describedby={[describedBy, statusId].filter(Boolean).join(' ') || undefined}
                autoFocus={autoFocus}
                autoComplete="off"
                placeholder={t('dataspace.views:picker.placeholder')}
                className={`${fieldClass} w-full min-w-0`}
                value={query}
                onChange={(event) => {
                    setQuery(event.target.value);
                    setOpen(true);
                    setActive(0);
                }}
                onClick={() => setOpen(true)}
                onKeyDown={keyDown}
            />
            <span id={statusId} className="sr-only" aria-live="polite">
                {status}
            </span>
            {open && (
                <div
                    className="absolute top-full z-50 mt-1 grid max-h-60 w-full min-w-48 overflow-y-auto rounded-md border bg-popover p-1 text-sm shadow-md"
                    data-part="person-list"
                >
                    <ul id={listId} role="listbox" aria-label={label}>
                        {offered.map((choice, index) => (
                            <li
                                key={choice.id}
                                id={`${optionId}-${index}`}
                                role="option"
                                aria-selected={index === at}
                                data-active={index === at || undefined}
                                className="cursor-default rounded-sm px-2 py-1 data-[active]:bg-accent"
                                // Keeps the focus in the search.
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => choose(choice)}
                            >
                                {choice.name}
                            </li>
                        ))}
                    </ul>
                    {status && (search.loading || search.failed || !offered.length) && (
                        <p className="px-2 py-1 text-muted-foreground" aria-hidden>
                            {status}
                        </p>
                    )}
                    {search.more && !search.loading && (
                        <button
                            type="button"
                            className="rounded-sm px-2 py-1 text-start text-muted-foreground hover:bg-accent"
                            data-part="person-more"
                            onKeyDown={forward}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => search.loadMore()}
                        >
                            {t('dataspace.views:picker.more')}
                        </button>
                    )}
                </div>
            )}
        </span>
    );
}
