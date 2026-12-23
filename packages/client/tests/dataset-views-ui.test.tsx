// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getI18n, setI18n } from 'react-i18next';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';

import { createReactI18n, I18nextProvider } from '@socio/i18n/react';
import type { FilterCondition, FilterNode, QueryGroup, QuerySort } from '@socio/shared/dataset-query/spec';
import {
    diffViews,
    type FieldDisplay,
    type ViewConflict,
    type ViewDefinitionResponse,
    type ViewListResponse,
    type ViewRow,
    type ViewRowsPage,
    type ViewSummary,
} from '@socio/shared/dataset-views/contract';
import type { ViewDefinition } from '@socio/shared/dataset-views/definition';

import { ConflictDialog } from '../src/modules/dataspace/views/ConflictDialog';
import { TableView } from '../src/modules/dataspace/views/TableView';
import {
    fieldEntries,
    filterFrom,
    fromZonedInput,
    readFilter,
    toDisplay,
    toStored,
    toZonedInput,
} from '../src/modules/dataspace/views/view-model';
import { FieldsEditor, FilterEditor, GroupEditor, SortEditor } from '../src/modules/dataspace/views/ViewEditors';
import { ViewSwitcher } from '../src/modules/dataspace/views/ViewSwitcher';
import { ViewTable, viewerTimeZone } from '../src/modules/dataspace/views/ViewTable';
import { forgetSessionMemory } from '../src/shell/auth-channel';

// The table view of a dataset (CB-451, step 8): the view switcher,
// the filter, sort, grouping and fields editors built on the query spec,
// typed read-only cells, keyset paging, personal drafts, Save and Save as
// new view, and the conflict dialog of decision 3.
declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const field = (name: string, patch: Partial<FieldDisplay> = {}): FieldDisplay => ({
    field: name,
    label: name[0]!.toUpperCase() + name.slice(1),
    kind: 'text',
    fallback: 'text',
    editable: true,
    required: false,
    isKey: false,
    settings: {},
    ...patch,
});
const FIELDS: FieldDisplay[] = [
    field('id', { kind: 'id', isKey: true, editable: false }),
    field('title'),
    field('stage', {
        kind: 'select',
        settings: {
            options: [
                { id: 'open', label: 'Open', color: 'blue' },
                { id: 'won', label: 'Won', color: 'green' },
            ],
        },
    }),
    field('amount', { kind: 'currency', fallback: 'number', settings: { currency: 'USD' } }),
    field('done', { kind: 'checkbox', fallback: 'number' }),
    field('due', { kind: 'date' }),
];
const view = (patch: Partial<ViewDefinition> = {}): ViewDefinition => ({
    schema: 1,
    id: 'v1',
    dataset: 'd1',
    table: 'deals',
    name: 'Pipeline',
    layout: 'table',
    query: {},
    fields: [{ field: 'title' }, { field: 'stage' }, { field: 'amount' }, { field: 'done' }],
    options: {},
    visibility: 'dataset',
    version: 3,
    ...patch,
});
const VIEWS: ViewSummary[] = [
    { id: 'default', name: 'All rows', layout: 'table', visibility: 'dataset', version: 0, hasDraft: false },
    { id: 'mine', name: 'My deals', layout: 'table', visibility: 'personal', version: 1, hasDraft: true },
    { id: 'v1', name: 'Pipeline', layout: 'table', visibility: 'dataset', version: 3, hasDraft: false },
];

let root: Root;
let host: HTMLElement;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
});

async function until(check: () => boolean, what: string) {
    for (let i = 0; i < 200; i++) {
        if (check()) {
            return;
        }
        await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
    }
    throw new Error(`Timed out waiting for ${what}: ${document.body.textContent}`);
}
const render = (node: React.ReactNode) => act(() => root.render(node));
const control = <T extends HTMLElement>(label: string, within: ParentNode = document) =>
    within.querySelector<T>(`[aria-label="${label}"]`)!;
const type = (element: HTMLInputElement | HTMLSelectElement, value: string) =>
    act(() => {
        const proto = element instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
        Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(element, value);
        element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
    });
const click = (element: Element) => act(() => (element as HTMLElement).click());
const button = (text: string, within: ParentNode = document) =>
    [...within.querySelectorAll('button')].find(
        (item) => item.textContent?.trim() === text || item.getAttribute('aria-label') === text,
    );
const key = (element: Element, name: string, init: KeyboardEventInit = {}) =>
    act(() => {
        element.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }));
    });

it('lists the default view, shared views, then the person’s own, and moves between them by keyboard', () => {
    const chosen: string[] = [];
    render(<ViewSwitcher views={VIEWS} current="default" label="Views of deals" onSelect={(id) => chosen.push(id)} />);
    const tabs = [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
    expect(control('Views of deals', host).getAttribute('role')).toBe('tablist');
    expect(tabs.map((tab) => tab.dataset.viewId)).toEqual(['default', 'v1', 'mine']);
    expect(tabs[0]!.textContent).toBe('All rows');
    expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
    // The personal view is marked as only theirs, and as changed for them.
    expect(tabs[2]!.textContent).toContain('(only you)');
    expect(tabs[2]!.querySelector('[data-part="draft-mark"]')).not.toBeNull();
    key(tabs[0]!, 'ArrowRight');
    key(tabs[0]!, 'End');
    key(tabs[0]!, 'ArrowLeft');
    click(tabs[1]!);
    expect(chosen).toEqual(['v1', 'mine', 'mine', 'v1']);
});

it('marks a view a connected agent or a socio made, and no view a person made', () => {
    const views: ViewSummary[] = [
        ...VIEWS,
        {
            id: 'agent',
            name: 'Biggest',
            layout: 'table',
            visibility: 'personal',
            version: 1,
            hasDraft: false,
            createdVia: { kind: 'agent', id: 'grant-1' },
        },
        {
            id: 'socio',
            name: 'Late ones',
            layout: 'table',
            visibility: 'personal',
            version: 1,
            hasDraft: false,
            createdVia: { kind: 'socio', id: 'dot-1' },
        },
    ];
    render(<ViewSwitcher views={views} current="default" label="Views of deals" onSelect={() => {}} />);
    const tab = (id: string) => host.querySelector<HTMLElement>(`[role="tab"][data-view-id="${id}"]`)!;
    expect(tab('agent').querySelector('[data-part="via-mark"]')!.getAttribute('data-via')).toBe('agent');
    expect(tab('agent').textContent).toContain('Made by a connected agent.');
    expect(tab('agent').querySelector('[aria-hidden]:not(.sr-only)')?.textContent).toBe('Agent');
    expect(tab('socio').querySelector('[data-part="via-mark"]')!.getAttribute('data-via')).toBe('socio');
    expect(tab('socio').textContent).toContain('Made by a socio.');
    for (const id of ['default', 'mine', 'v1']) {
        expect(tab(id).querySelector('[data-part="via-mark"]')).toBeNull();
    }
});

it('builds a filter from finished conditions only, by each field’s kind', () => {
    const changes: Array<FilterNode | undefined> = [];
    render(<FilterEditor filter={undefined} fields={FIELDS} users={{}} onChange={(f) => changes.push(f)} />);
    expect(host.textContent).toContain('No filter');
    click(button('Add condition', host)!);
    // A text condition without its value doesn't reach the view yet.
    expect(changes).toEqual([]);
    type(control<HTMLSelectElement>('Field of condition 1', host), 'stage');
    expect([...control<HTMLSelectElement>('Operator of condition 1', host).options].map((o) => o.textContent)).toEqual([
        'is',
        'is not',
        'is any of',
        'is none of',
        'is empty',
        'is not empty',
    ]);
    // A select's value is one of its options.
    type(control<HTMLSelectElement>('Value of condition 1', host), 'won');
    expect(changes.at(-1)).toEqual({ all: [{ field: 'stage', op: 'is', value: 'won' }] });
    click(button('Add condition', host)!);
    type(control<HTMLSelectElement>('Field of condition 2', host), 'amount');
    type(control<HTMLSelectElement>('Operator of condition 2', host), 'gte');
    type(control<HTMLInputElement>('Value of condition 2', host), '100');
    expect(changes.at(-1)).toEqual({
        all: [
            { field: 'stage', op: 'is', value: 'won' },
            { field: 'amount', op: 'gte', value: 100 },
        ],
    });
    type(host.querySelector<HTMLSelectElement>('[data-slot="filter-editor"] label select')!, 'any');
    expect(changes.at(-1)).toMatchObject({ any: [{ field: 'stage' }, { field: 'amount' }] });
    click(button('Remove condition 1', host)!);
    expect(changes.at(-1)).toEqual({ any: [{ field: 'amount', op: 'gte', value: 100 }] });
});

it('filters a number in the units people read: dollars for an amount stored in cents, percent for a fraction', () => {
    const cents = field('price', {
        kind: 'currency',
        fallback: 'number',
        settings: { currency: 'USD', minorUnits: true },
    });
    const share = field('share', { kind: 'percent', fallback: 'number' });
    const changes: Array<FilterNode | undefined> = [];
    render(
        <FilterEditor
            filter={{ all: [{ field: 'price', op: 'gte', value: 250050 }] }}
            fields={[cents, share]}
            users={{}}
            onChange={(f) => changes.push(f)}
        />,
    );
    const value = control<HTMLInputElement>('Value of condition 1', host);
    // Stored 250050 cents reads as 2500.5 dollars, with the currency's symbol beside it.
    expect(value.value).toBe('2500.5');
    expect(host.querySelector('[data-part="filter-unit"]')!.textContent).toBe('$');
    expect(document.getElementById(value.getAttribute('aria-describedby')!)!.textContent).toBe('$');
    type(value, '10000');
    expect(changes.at(-1)).toEqual({ all: [{ field: 'price', op: 'gte', value: 1000000 }] });
    click(button('Add condition', host)!);
    type(control<HTMLSelectElement>('Field of condition 2', host), 'share');
    type(control<HTMLSelectElement>('Operator of condition 2', host), 'gt');
    type(control<HTMLInputElement>('Value of condition 2', host), '12.5');
    expect(changes.at(-1)).toEqual({
        all: [
            { field: 'price', op: 'gte', value: 1000000 },
            { field: 'share', op: 'gt', value: 0.125 },
        ],
    });
    expect([...host.querySelectorAll('[data-part="filter-unit"]')].map((e) => e.textContent)).toEqual(['$', '%']);
});

it('keeps a number as typed, key by key: decimal zeros and a minus sign on the way stay', () => {
    const cents = field('price', {
        kind: 'currency',
        fallback: 'number',
        settings: { currency: 'USD', minorUnits: true },
    });
    const changes: Array<FilterNode | undefined> = [];
    render(
        <FilterEditor
            filter={{ field: 'price', op: 'gte', value: 500 }}
            fields={[cents]}
            users={{}}
            onChange={(f) => changes.push(f)}
        />,
    );
    const value = control<HTMLInputElement>('Value of condition 1', host);
    expect(value.value).toBe('5');
    for (const text of ['', '1', '1.0', '1.05']) {
        type(value, text);
        expect(value.value).toBe(text);
    }
    expect(changes.at(-1)).toEqual({ all: [{ field: 'price', op: 'gte', value: 105 }] });
    for (const text of ['', '-0', '-0.5']) {
        type(value, text);
        expect(value.value).toBe(text);
    }
    expect(changes.at(-1)).toEqual({ all: [{ field: 'price', op: 'gte', value: -50 }] });
    // A value from elsewhere (a reset) replaces the text.
    render(
        <FilterEditor
            filter={{ field: 'price', op: 'gte', value: 700 }}
            fields={[cents]}
            users={{}}
            onChange={(f) => changes.push(f)}
        />,
    );
    expect(control<HTMLInputElement>('Value of condition 1', host).value).toBe('7');
});

it('keeps a saved condition that reads as unfinished, and each condition’s own values when another is removed', () => {
    // `is_not ''` is a filter the server takes: adding a condition never drops it.
    const changes: Array<FilterNode | undefined> = [];
    render(
        <FilterEditor
            filter={{ all: [{ field: 'title', op: 'is_not', value: '' }] }}
            fields={FIELDS}
            users={{}}
            onChange={(f) => changes.push(f)}
        />,
    );
    click(button('Add condition', host)!);
    expect(changes).toEqual([]);
    type(control<HTMLInputElement>('Value of condition 2', host), 'a');
    const made = changes.at(-1) as { all: unknown[] };
    expect(made.all).toHaveLength(2);
    expect(made.all[0]).toEqual({ field: 'title', op: 'is_not', value: '' });
    expect(made.all[1]).toMatchObject({ value: 'a' });

    // Typed lists: removing the first condition leaves the second's own values in its box.
    const tags = field('tags', { kind: 'multi_select' });
    const listChanges: Array<FilterNode | undefined> = [];
    render(
        <FilterEditor
            filter={{
                all: [
                    { field: 'tags', op: 'has_any_of', value: ['red'] },
                    { field: 'tags', op: 'has_any_of', value: ['blue'] },
                ],
            }}
            fields={[...FIELDS, tags]}
            users={{}}
            onChange={(f) => listChanges.push(f)}
        />,
    );
    click(button('Remove condition 1', host)!);
    const box = control<HTMLTextAreaElement>('Value of condition 1', host);
    expect(box.value).toBe('blue');
    act(() => {
        box.focus();
        box.blur();
    });
    expect(listChanges.at(-1)).toEqual({ all: [{ field: 'tags', op: 'has_any_of', value: ['blue'] }] });
});

it('keeps a typed list as each key is typed, so closing the popover with Escape (no blur) loses nothing', () => {
    const tags = field('tags', { kind: 'multi_select' });
    const changes: Array<FilterNode | undefined> = [];
    render(
        <FilterEditor
            filter={{ field: 'tags', op: 'has_any_of', value: ['red'] }}
            fields={[...FIELDS, tags]}
            users={{}}
            onChange={(f) => changes.push(f)}
        />,
    );
    const box = control<HTMLTextAreaElement>('Value of condition 1', host);
    const typeText = (text: string) =>
        act(() => {
            Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
            box.dispatchEvent(new Event('input', { bubbles: true }));
        });
    typeText('blue');
    expect(changes.at(-1)).toEqual({ all: [{ field: 'tags', op: 'has_any_of', value: ['blue'] }] });
    // A new line on the way to the next value stays as typed.
    typeText('blue\n');
    expect(box.value).toBe('blue\n');
    typeText('blue\ngreen');
    expect(changes.at(-1)).toEqual({ all: [{ field: 'tags', op: 'has_any_of', value: ['blue', 'green'] }] });
    // The popover goes (Escape removes it without a blur): the edit was already sent.
    const sent = changes.length;
    render(<p>Closed</p>);
    expect(changes).toHaveLength(sent);
    expect(changes.at(-1)).toEqual({ all: [{ field: 'tags', op: 'has_any_of', value: ['blue', 'green'] }] });
});

it('converts numbers exactly: untouched without a unit, by a shifted decimal point with one', () => {
    const plain = field('n', { kind: 'number' });
    const cents = field('price', { kind: 'currency', settings: { currency: 'USD', minorUnits: true } });
    const share = field('share', { kind: 'percent' });
    expect(toStored(plain, 1234567890123456)).toBe(1234567890123456);
    expect(toDisplay(plain, 1234567890123456)).toBe(1234567890123456);
    expect(toStored(plain, 0.1 + 0.2)).toBe(0.1 + 0.2);
    expect(toStored(cents, 0.29)).toBe(29);
    expect(toStored(cents, 1234567890123.45)).toBe(123456789012345);
    expect(toDisplay(cents, 123456789012345)).toBe(1234567890123.45);
    expect(toStored(share, 7)).toBe(0.07);
    expect(toDisplay(share, 0.07)).toBe(7);
    expect(toDisplay(share, 0.125)).toBe(12.5);
});

it('filters a date and time in the viewer’s zone, and keeps it as UTC', () => {
    // Read and written in a zone, through its daylight-saving change.
    expect(toZonedInput('2026-12-01T12:30:00Z', 'America/New_York')).toBe('2026-12-01T07:30');
    expect(toZonedInput('2026-07-01T12:30:00Z', 'America/New_York')).toBe('2026-07-01T08:30');
    expect(fromZonedInput('2026-12-01T07:30', 'America/New_York')).toBe('2026-12-01T12:30:00.000Z');
    expect(fromZonedInput('2026-07-01T08:30', 'America/New_York')).toBe('2026-07-01T12:30:00.000Z');
    // Text without an offset is the viewer's wall clock, as the server's queries read it.
    expect(toZonedInput('2026-12-01 12:30:00', 'America/New_York')).toBe('2026-12-01T12:30');
    expect(toZonedInput('today', 'UTC')).toBe('');
    expect(fromZonedInput('', 'UTC')).toBeUndefined();

    const at = field('at', { kind: 'datetime' });
    const changes: Array<FilterNode | undefined> = [];
    render(
        <FilterEditor
            filter={{ field: 'at', op: 'before', value: '2026-12-01T12:30:00Z' }}
            fields={[...FIELDS, at]}
            users={{}}
            onChange={(f) => changes.push(f)}
        />,
    );
    const input = control<HTMLInputElement>('Value of condition 1', host);
    expect(input.type).toBe('datetime-local');
    const zone = viewerTimeZone();
    expect(input.value).toBe(toZonedInput('2026-12-01T12:30:00Z', zone));
    type(input, '2026-12-02T09:15');
    expect(changes.at(-1)).toEqual({
        all: [{ field: 'at', op: 'before', value: fromZonedInput('2026-12-02T09:15', zone) }],
    });
});

it('reads a saved datetime filter as the server does: no offset is wall time, a whole day or today is kept as set', () => {
    const at = field('at', { kind: 'datetime' });
    const due = field('due2', { kind: 'date' });
    const fields = [...FIELDS, at, due];
    const changes: Array<FilterNode | undefined> = [];
    // A cutoff saved without an offset shows as typed, and an edit to its minutes keeps the hour.
    render(
        <FilterEditor
            filter={{ field: 'at', op: 'before', value: '2026-11-20T10:00' }}
            fields={fields}
            users={{}}
            onChange={(f) => changes.push(f)}
        />,
    );
    const input = control<HTMLInputElement>('Value of condition 1', host);
    expect(input.value).toBe('2026-11-20T10:00');
    type(input, '2026-11-20T10:30');
    const zone = viewerTimeZone();
    expect(changes.at(-1)).toEqual({
        all: [{ field: 'at', op: 'before', value: fromZonedInput('2026-11-20T10:30', zone) }],
    });
    expect(toZonedInput(fromZonedInput('2026-11-20T10:30', zone), zone)).toBe('2026-11-20T10:30');
    // A whole day or `today` has no control here: kept as set, never cleared by an edit.
    for (const kept of [
        { field: 'at', op: 'on_or_after', value: '2026-11-20' },
        { field: 'at', op: 'is', value: 'today' },
        { field: 'at', op: 'between', value: ['2026-11-01T00:00', 'today'] },
        { field: 'due2', op: 'is', value: 'today' },
    ] as FilterCondition[]) {
        expect(readFilter({ all: [kept] }, fields)).toEqual({ nested: true, why: 'values' });
    }
    expect(readFilter({ field: 'due2', op: 'is', value: '2026-11-20' }, fields).nested).toBe(false);
    expect(readFilter({ field: 'at', op: 'is', value: '2026-11-20T10:00:00Z' }, fields).nested).toBe(false);
    const kept: string[] = [];
    render(
        <FilterEditor
            filter={{ field: 'at', op: 'is', value: 'today' }}
            fields={fields}
            users={{}}
            onChange={(f) => kept.push(JSON.stringify(f))}
        />,
    );
    expect(host.querySelector('[data-slot="filter-read-only"]')).not.toBeNull();
    expect(kept).toEqual([]);
});

it('leaves a filter with groups inside it, a value it has no control for, or from a newer version, as it is', () => {
    const nested: FilterNode = {
        all: [{ field: 'title', op: 'contains', value: 'a' }, { any: [{ field: 'done', op: 'is', value: true }] }],
    };
    expect(readFilter(nested)).toEqual({ nested: true, why: 'groups' });
    render(<FilterEditor filter={nested} fields={FIELDS} users={{}} onChange={() => {}} />);
    expect(host.querySelector('[data-slot="filter-read-only"]')!.textContent).toContain('groups of conditions');
    expect(button('Add condition', host)).toBeUndefined();
    render(<FilterEditor filter={undefined} fields={FIELDS} users={{}} readOnly onChange={() => {}} />);
    expect(host.textContent).toContain('Filter set in a newer version');
    expect(filterFrom('all', [{ field: 'title', op: 'contains' }])).toBeUndefined();
    // A calendar period (or a dashboard parameter): kept as set, never dropped by an edit.
    const period: FilterNode = {
        all: [
            { field: 'title', op: 'contains', value: 'a' },
            { field: 'due', op: 'within', value: { period: 'this_month' } },
        ],
    };
    expect(readFilter(period)).toEqual({ nested: true, why: 'values' });
    expect(readFilter({ field: 'stage', op: 'is', value: { $param: 'stage' } })).toEqual({
        nested: true,
        why: 'values',
    });
    const changes: unknown[] = [];
    render(<FilterEditor filter={period} fields={FIELDS} users={{}} onChange={(f) => changes.push(f)} />);
    expect(host.querySelector('[data-slot="filter-read-only"]')!.textContent).toContain('calendar period');
    expect(button('Add condition', host)).toBeUndefined();
    expect(changes).toEqual([]);
    // What the editor does show stays editable: a relative range, "Me".
    expect(readFilter({ field: 'due', op: 'within', value: { relative: 'past', count: 7, unit: 'day' } }).nested).toBe(
        false,
    );
    expect(readFilter({ field: 'owner', op: 'is', value: { $me: true } }).nested).toBe(false);
});

it('edits sorts and the grouping', () => {
    const sorts: QuerySort[][] = [];
    render(<SortEditor sort={[]} fields={FIELDS} onChange={(s) => sorts.push(s)} />);
    click(button('Add sort', host)!);
    expect(sorts.at(-1)).toEqual([{ field: 'id', dir: 'asc' }]);
    render(<SortEditor sort={[{ field: 'due', dir: 'asc' }]} fields={FIELDS} onChange={(s) => sorts.push(s)} />);
    type(control<HTMLSelectElement>('Direction of sort 1', host), 'desc');
    expect(sorts.at(-1)).toEqual([{ field: 'due', dir: 'desc' }]);
    click(button('Remove sort 1', host)!);
    expect(sorts.at(-1)).toEqual([]);

    const groups: Array<QueryGroup | undefined> = [];
    render(<GroupEditor group={undefined} fields={FIELDS} onChange={(g) => groups.push(g)} />);
    const by = host.querySelector<HTMLSelectElement>('[data-slot="group-editor"] select')!;
    // Checkbox, select, date and key fields group; a field of an unknown kind doesn't.
    expect([...by.options].map((o) => o.value)).toEqual(['', 'id', 'title', 'stage', 'amount', 'done', 'due']);
    type(by, 'due');
    expect(groups.at(-1)).toEqual({ field: 'due', bucket: 'month' });
    render(<GroupEditor group={{ field: 'due', bucket: 'month' }} fields={FIELDS} onChange={(g) => groups.push(g)} />);
    type(host.querySelectorAll<HTMLSelectElement>('[data-slot="group-editor"] select')[1]!, 'year');
    expect(groups.at(-1)).toEqual({ field: 'due', bucket: 'year' });
});

it('shows, hides and orders fields, the unlisted ones last and hidden', () => {
    const entries = fieldEntries(view(), FIELDS);
    expect(entries.map((e) => [e.field, !!e.hidden])).toEqual([
        ['title', false],
        ['stage', false],
        ['amount', false],
        ['done', false],
        ['id', true],
        ['due', true],
    ]);
    const changes: Array<typeof entries> = [];
    render(<FieldsEditor entries={entries} fields={FIELDS} onChange={(next) => changes.push(next)} />);
    click(button('Move Stage up', host)!);
    expect(
        changes
            .at(-1)!
            .map((e) => e.field)
            .slice(0, 2),
    ).toEqual(['stage', 'title']);
    click(host.querySelectorAll<HTMLInputElement>('[data-slot="fields-editor"] input:not([data-part="priority"])')[5]!);
    expect(changes.at(-1)!.find((e) => e.field === 'due')).toEqual({ field: 'due' });
    expect(button('Move Title up', host)!.disabled).toBe(true);
});

it('shows a saved person the loaded rows don’t name by the lookup, else as unknown, never an empty control', async () => {
    forgetSessionMemory();
    const asked: unknown[] = [];
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        asked.push([input, init?.body && JSON.parse(String(init.body))]);
        // Cy is known (deactivated); nobody has u-bob.
        return Response.json({ schema: 1, users: { 'u-cy': { name: 'Cy', avatar: null, active: false } } });
    });
    const owner = field('owner', { kind: 'person' });
    const people = field('team', { kind: 'people' });
    render(
        <FilterEditor
            filter={{
                all: [
                    { field: 'owner', op: 'is_not', value: 'u-bob' },
                    { field: 'team', op: 'has_any_of', value: ['u-ann', 'u-cy'] },
                ],
            }}
            fields={[...FIELDS, owner, people]}
            users={{ 'u-ann': { name: 'Ann', avatar: null, active: true } }}
            onChange={() => {}}
        />,
    );
    const chips = () =>
        [...host.querySelectorAll('[data-slot="filter-condition"]')].map((condition) =>
            [...condition.querySelectorAll('[data-part="person-chip"]')].map((chip) => chip.textContent),
        );
    await until(() => !host.textContent!.includes('Looking up'), 'the lookup');
    expect(chips()).toEqual([['Unknown person'], ['Ann', 'Cy (deactivated)']]);
    // Only the ids the view hasn't named are looked up, once.
    expect(asked).toEqual([
        ['/api/people/lookup', { schema: 1, ids: ['u-bob'] }],
        ['/api/people/lookup', { schema: 1, ids: ['u-cy'] }],
    ]);
    expect(control<HTMLInputElement>('Value of condition 1', host).getAttribute('role')).toBe('combobox');
    forgetSessionMemory();
});

it('shows a conflict part by part and offers the three choices', async () => {
    const mine = view({
        query: { sort: [{ field: 'due', dir: 'asc' }], groupBy: [{ field: 'due', bucket: 'month' }] },
        fields: [{ field: 'title' }],
    });
    const theirs = view({
        name: 'Pipeline 2026',
        version: 4,
        query: { filter: { field: 'stage', op: 'is', value: 'won' }, groupBy: [{ field: 'due', bucket: 'year' }] },
        fields: [{ field: 'title' }, { field: 'amount' }],
    });
    const conflict: ViewConflict = {
        error: 'Someone saved this view since you opened it.',
        code: 'view_conflict',
        current: theirs,
        diff: diffViews(mine, theirs),
        savedBy: 'bob',
        savedAt: Date.UTC(2026, 10, 30, 15, 0),
        users: { bob: { name: 'Bob', avatar: null, active: true } },
    };
    const chosen: string[] = [];
    render(
        <ConflictDialog
            conflict={conflict}
            fields={FIELDS}
            onKeepMine={() => chosen.push('keep')}
            onTakeTheirs={() => chosen.push('take')}
            onSaveAsNew={() => chosen.push('new')}
            onClose={() => chosen.push('close')}
        />,
    );
    await until(() => !!document.querySelector('[data-slot="view-conflict"]'), 'the dialog');
    const dialog = document.querySelector('[data-slot="view-conflict"]')!;
    expect(dialog.textContent).toContain('Someone saved this view');
    expect(dialog.textContent).toContain('Bob saved it');
    const row = (part: string) =>
        [...dialog.querySelector(`tr[data-part="${part}"]`)!.querySelectorAll('th, td')].map((c) => c.textContent);
    expect(row('name')).toEqual(['Name', 'Pipeline', 'Pipeline 2026']);
    expect(row('filter')).toEqual(['Filter', 'None', 'Stage is won']);
    expect(row('sort')).toEqual(['Sort', 'Due ascending', 'None']);
    // A grouping shows its period: by month and by year are told apart.
    expect(row('groupBy')).toEqual(['Grouping', 'Due by month', 'Due by year']);
    expect(dialog.querySelector('[data-slot="conflict-fields"]')!.textContent).toBe(
        'Amount: hidden in yours, shown in theirs.',
    );
    click(button('Keep mine', dialog)!);
    click(button('Take theirs', dialog)!);
    click(button('Save mine as a new view', dialog)!);
    expect(chosen).toEqual(['keep', 'take', 'new']);
});

// The whole view against stubbed view routes ------------------------------------

let calls: Array<{ method: string; path: string; body?: Record<string, unknown> }>;
let replies: Record<string, Array<{ status: number; body: unknown }>>;
/** Per route: an answer held back until released. */
let held: Record<string, Promise<void>>;

const page = (patch: Partial<ViewRowsPage>): ViewRowsPage => ({
    schema: 1,
    viewId: 'v1',
    viewVersion: 3,
    draftUsed: false,
    datasetToken: 'g1.5',
    fields: FIELDS.filter((f) => ['title', 'stage', 'amount', 'done'].includes(f.field)),
    compact: ['title'],
    rows: [],
    users: {},
    files: {},
    next: null,
    truncated: false,
    at: 1,
    ...patch,
});
const row = (n: number) => ({
    key: JSON.stringify(`k${n}`),
    stamp: `g1.${n}`,
    values: { title: `Deal ${n}`, stage: n % 2 ? 'won' : 'gone', amount: n * 1000, done: n % 2 },
});

function stubRoutes() {
    calls = [];
    held = {};
    const list: ViewListResponse = {
        schema: 1,
        dataset: { id: 'd1', name: 'Sales', spaceId: 's1', version: 1 },
        table: { name: 'deals', title: 'deals', hasKey: true, analytical: false },
        rights: { read: true, write: true, saveShared: true },
        fields: FIELDS,
        views: VIEWS,
        lastUsedViewId: 'v1',
    };
    const definition: ViewDefinitionResponse = { schema: 1, view: view(), skipped: [], fields: FIELDS };
    replies = {
        'GET /api/data/datasets/d1/tables/deals/views': [{ status: 200, body: list }],
        'GET /api/data/datasets/d1/tables/deals/views/v1': [{ status: 200, body: definition }],
        'POST /api/data/datasets/d1/tables/deals/views/v1/rows': [
            {
                status: 200,
                body: page({
                    rows: [row(1), row(2)],
                    next: 'c.1',
                    totals: { amount: 3000 },
                    users: { ada: { name: 'Ada', avatar: null, active: true } },
                }),
            },
            { status: 200, body: page({ rows: [row(3)], users: {} }) },
        ],
    };
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
        const url = new URL(input, 'http://app.test');
        const method = init?.method ?? 'GET';
        calls.push({ method, path: url.pathname, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
        await held[`${method} ${url.pathname}`];
        const queue = replies[`${method} ${url.pathname}`];
        const reply = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? { status: 200, body: { ok: true } };
        return new Response(JSON.stringify(reply.body), {
            status: reply.status,
            headers: { 'Content-Type': 'application/json' },
        });
    });
}

it('opens the last-used view with typed read-only cells, pages by cursor and moves by keyboard', async () => {
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('table[aria-label="Pipeline: rows of deals"] tbody tr[data-key]'), 'rows');
    const table = host.querySelector('table[aria-label="Pipeline: rows of deals"]')!;
    expect([...table.querySelectorAll('thead th')].map((th) => [th.textContent, th.getAttribute('scope')])).toEqual([
        ['Title', 'col'],
        ['Stage', 'col'],
        ['Amount', 'col'],
        ['Done', 'col'],
    ]);
    const cells = () =>
        [...table.querySelectorAll('tbody tr[data-key]')].map((tr) =>
            [...tr.querySelectorAll('td')].map((td) => td.textContent),
        );
    // Through formatCell: an option's label, an unknown option, a currency, a checkbox.
    expect(cells()).toEqual([
        ['Deal 1', 'Won', '$1,000.00', 'Yes'],
        ['Deal 2', 'Unknown option', '$2,000.00', 'No'],
    ]);
    expect(table.querySelector('tfoot')!.textContent).toContain('$3,000.00');
    // Read-only: nothing to type into.
    expect(table.querySelector('input, textarea, [contenteditable]')).toBeNull();
    const rowsRead = calls.filter((c) => c.path.endsWith('/rows'));
    expect(rowsRead[0]!.body).toEqual({ schema: 1 });
    expect(host.querySelector('[data-slot="view-count"]')!.textContent).toBe('2 rows shown, more below');

    // One cell is the tab stop; arrows move it.
    const first = table.querySelector<HTMLElement>('[data-cell="0:0"]')!;
    expect(first.tabIndex).toBe(0);
    act(() => first.focus());
    key(first, 'ArrowDown');
    expect(document.activeElement).toBe(table.querySelector('[data-cell="1:0"]'));
    key(document.activeElement!, 'End');
    expect(document.activeElement).toBe(table.querySelector('[data-cell="1:3"]'));
    key(document.activeElement!, 'Home', { ctrlKey: true });
    expect(document.activeElement).toBe(first);

    click(button('Load more', host)!);
    await until(() => cells().length === 3, 'the next page');
    expect(calls.filter((c) => c.path.endsWith('/rows'))[1]!.body).toEqual({ schema: 1, cursor: 'c.1' });
    expect(button('Load more', host)).toBeUndefined();
    // A later page has no totals of its own: the first page's stay.
    expect(table.querySelector('tfoot')!.textContent).toContain('$3,000.00');
    expect(host.querySelector('[data-slot="view-count"]')!.textContent).toBe('3 rows');
});

it('says over the open view that an agent made it, and nothing over a person’s', async () => {
    stubRoutes();
    const list = replies['GET /api/data/datasets/d1/tables/deals/views']![0]!.body as ViewListResponse;
    list.views = list.views.map((v) => (v.id === 'v1' ? { ...v, createdVia: { kind: 'agent', id: 'grant-1' } } : v));
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('[data-slot="view-made-by"]'), 'the made-by note');
    const note = host.querySelector('[data-slot="view-made-by"]')!;
    expect(note.getAttribute('data-via')).toBe('agent');
    expect(note.textContent).toBe('Made by a connected agent.');
    act(() => root.unmount());
    root = createRoot(host);
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('table[aria-label="Pipeline: rows of deals"] tbody tr[data-key]'), 'rows');
    expect(host.querySelector('[data-slot="view-made-by"]')).toBeNull();
});

it('says the dataset is being prepared, with its progress, and reads the rows once the server is ready', async () => {
    stubRoutes();
    const rowsPath = 'POST /api/data/datasets/d1/tables/deals/views/v1/rows';
    const preparing = (percent: number) => ({
        status: 503,
        body: {
            error: 'This dataset is being prepared for views; try again in a moment.',
            code: 'dataspace.stamps_preparing',
            params: { done: percent, total: 100, percent },
        },
    });
    const ready = replies[rowsPath]![0]!;
    replies[rowsPath] = [preparing(40), ready];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('[data-slot="rows-preparing"]'), 'the preparing state');
    // Translated, with the progress, and no error toast or table yet.
    expect(host.querySelector('[data-slot="rows-preparing"]')!.textContent).toContain('40% done');
    expect(host.querySelector('table')).toBeNull();
    // It asks again by itself, and the state goes once rows come.
    for (let i = 0; i < 60 && host.querySelector('[data-slot="rows-preparing"]'); i++) {
        await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    }
    expect(host.querySelector('[data-slot="rows-preparing"]')).toBeNull();
    expect(host.querySelector('table')).not.toBeNull();
    expect(calls.filter((c) => c.path.endsWith('/rows'))).toHaveLength(2);
}, 15_000);

it('keeps an edit as a draft, and on a conflict keeps mine over the version now saved', async () => {
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    // An edit made through the Fields editor (as its popover would).
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        {
            status: 200,
            body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } },
        },
    ];
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/draft')), 'the draft');
    const draft = calls.find((c) => c.method === 'PUT' && c.path.endsWith('/draft'))!;
    expect(draft.body).toMatchObject({ schema: 1, baseVersion: 3 });
    expect((draft.body!.definition as ViewDefinition).fields.slice(0, 2).map((f) => f.field)).toEqual([
        'stage',
        'title',
    ]);
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the draft bar');
    expect(host.querySelector('[data-slot="draft-bar"]')!.textContent).toContain('Save for everyone, or reset.');

    const current = view({ name: 'Pipeline 2026', version: 4 });
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 409,
            body: {
                error: 'Someone saved this view since you opened it.',
                code: 'view_conflict',
                current,
                diff: diffViews(view(), current),
                savedBy: 'bob',
                savedAt: 5,
                users: { bob: { name: 'Bob', avatar: null, active: true } },
            } satisfies ViewConflict,
        },
        { status: 200, body: { schema: 1, view: { ...view(), version: 5 } } },
    ];
    click(button('Save for everyone', host)!);
    await until(() => !!document.querySelector('[data-slot="view-conflict"]'), 'the conflict');
    click(button('Keep mine')!);
    await until(
        () => calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/views/v1')).length === 2,
        'keep mine',
    );
    const [first, again] = calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/views/v1'));
    expect(first!.body).toMatchObject({ baseVersion: 3 });
    expect(first!.body).not.toHaveProperty('overwrite');
    expect(again!.body).toMatchObject({ baseVersion: 4, overwrite: true });
    await until(() => !host.querySelector('[data-slot="draft-bar"]'), 'the saved view');
});

it('sends an edit made just before leaving the view, and drops rows that come for a view already left', async () => {
    stubRoutes();
    replies['GET /api/data/datasets/d1/tables/deals/views/mine'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: view({ id: 'mine', name: 'My deals', visibility: 'personal', version: 1 }),
                skipped: [],
                fields: FIELDS,
            },
        },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/mine/rows'] = [
        { status: 200, body: page({ viewId: 'mine', viewVersion: 1, rows: [row(7)] }) },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    // Another view before the edit's pause: the edit is still kept for the view it was made in.
    click(host.querySelector('[data-view-id="mine"]')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')), 'the draft');
    await until(() => !!host.querySelector('[data-key=\'"k7"\']'), 'the other view’s rows');

    // Rows still out for a view the person left never show under another.
    let release = () => {};
    held['POST /api/data/datasets/d1/tables/deals/views/v1/rows'] = new Promise((resolve) => (release = resolve));
    held['GET /api/data/datasets/d1/tables/deals/views/mine'] = new Promise(() => {});
    click(host.querySelector('[data-view-id="v1"]')!);
    await until(
        () => calls.filter((c) => c.path.endsWith('/views/v1/rows')).length === 2,
        'the first view’s rows asked',
    );
    click(host.querySelector('[data-view-id="mine"]')!);
    release();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(host.querySelector('[data-view-id="mine"]')!.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('tbody tr[data-key]')).toBeNull();
});

it('keeps a late answer to a save or a draft from changing the view on screen', async () => {
    stubRoutes();
    const mine = view({ id: 'mine', name: 'My deals', visibility: 'personal', version: 1 });
    replies['GET /api/data/datasets/d1/tables/deals/views/mine'] = [
        { status: 200, body: { schema: 1, view: mine, skipped: [], fields: FIELDS } },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/mine/rows'] = [
        { status: 200, body: page({ viewId: 'mine', viewVersion: 1, rows: [row(7)] }) },
    ];
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    const fieldsTool = () => button('Fields', host)!;

    // A draft write still out when Reset is chosen: the reset waits for it, and its answer changes nothing.
    let releaseDraft = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseDraft = r));
    click(fieldsTool());
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')), 'the draft write');
    click(button('Reset', host)!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    releaseDraft();
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/views/v1/draft')), 'the reset');
    await until(() => !host.querySelector('[data-slot="draft-bar"]'), 'the view as saved');
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(host.querySelector('[data-slot="draft-bar"]')).toBeNull();

    // A save still out when the person opens another view: its answer leaves that view alone.
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = Promise.resolve();
    click(button('Move Stage up')!);
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the draft bar');
    let releaseSave = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1'] = new Promise((r) => (releaseSave = r));
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1'] = [
        { status: 200, body: { schema: 1, view: { ...view(), version: 4 } } },
    ];
    click(button('Save for everyone', host)!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1')), 'the save');
    click(host.querySelector('[data-view-id="mine"]')!);
    await until(() => !!host.querySelector('[data-key=\'"k7"\']'), 'the other view');
    releaseSave();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(host.querySelector('[data-view-id="mine"]')!.getAttribute('aria-selected')).toBe('true');
    expect(host.querySelector('[data-key=\'"k7"\']')).not.toBeNull();
    click(fieldsTool());
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/mine/draft')), 'its draft');
    const draft = calls.find((c) => c.method === 'PUT' && c.path.endsWith('/views/mine/draft'))!;
    expect(draft.body).toMatchObject({ baseVersion: 1, definition: { id: 'mine', name: 'My deals' } });
});

it('sends draft writes one after another, and a reset waits for every one still out', async () => {
    stubRoutes();
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    const drafts = () => calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft'));
    // The first write stalls on the server.
    let releaseFirst = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseFirst = r));
    click(button('Move Stage up')!);
    await until(() => drafts().length === 1, 'the first write');
    // A second edit's write waits its turn behind the first.
    click(button('Move Amount up')!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(drafts()).toHaveLength(1);
    // Reset now: nothing is deleted while a write is still out, and the queued one is never sent.
    click(button('Reset', host)!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    releaseFirst();
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/views/v1/draft')), 'the reset');
    const order = calls.filter((c) => c.path.endsWith('/views/v1/draft')).map((c) => c.method);
    expect(order).toEqual(['PUT', 'DELETE']);
    await until(() => !host.querySelector('[data-slot="draft-bar"]'), 'the view as saved');
});

it('keeps another view’s queued edits through a reset, and a save’s late refresh from taking the rows of the view now open', async () => {
    stubRoutes();
    const mine = view({ id: 'mine', name: 'My deals', visibility: 'personal', version: 1 });
    replies['GET /api/data/datasets/d1/tables/deals/views/mine'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: mine,
                draft: {
                    definition: { ...mine, query: { sort: [{ field: 'due', dir: 'desc' }] } },
                    baseVersion: 1,
                    updatedAt: 2,
                },
                skipped: [],
                fields: FIELDS,
            } satisfies ViewDefinitionResponse,
        },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/mine/rows'] = [
        { status: 200, body: page({ viewId: 'mine', viewVersion: 1, rows: [row(7)] }) },
    ];
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    const v1Drafts = () => calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft'));
    // Two edits to the first view: the first write stalls, the second waits behind it.
    let releaseFirst = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseFirst = r));
    click(button('Move Stage up')!);
    await until(() => v1Drafts().length === 1, 'the first write');
    click(button('Move Amount up')!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(v1Drafts()).toHaveLength(1);
    // Reset another view's draft: it has its own queue, and the first view's edit still goes.
    click(host.querySelector('[data-view-id="mine"]')!);
    await until(() => !!host.querySelector('[data-key=\'"k7"\']'), 'the other view');
    click(button('Reset', host)!);
    releaseFirst();
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/views/mine/draft')), 'the reset');
    await until(() => v1Drafts().length === 2, 'the first view’s queued edit');
    // Each view's writes keep their own order; the other view's reset doesn't wait on these.
    const order = (id: string) => calls.filter((c) => c.path.endsWith(`/views/${id}/draft`)).map((c) => c.method);
    expect(order('v1')).toEqual(['PUT', 'PUT']);
    expect(order('mine')).toEqual(['DELETE']);

    // Back on the first view, save; while the list refreshes after it, open the other view.
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: view(),
                draft: {
                    definition: view({ query: { sort: [{ field: 'due', dir: 'desc' }] } }),
                    baseVersion: 3,
                    updatedAt: 2,
                },
                skipped: [],
                fields: FIELDS,
            } satisfies ViewDefinitionResponse,
        },
    ];
    click(host.querySelector('[data-view-id="v1"]')!);
    await until(
        () =>
            host.querySelector('[data-view-id="v1"]')!.getAttribute('aria-selected') === 'true' &&
            !!host.querySelector('tbody tr[data-key]') &&
            !!button('Save for everyone', host),
        'the first view',
    );
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1'] = [
        { status: 200, body: { schema: 1, view: { ...view(), version: 4 } } },
    ];
    const lists = () => calls.filter((c) => c.method === 'GET' && c.path.endsWith('/tables/deals/views')).length;
    const listsBefore = lists();
    let releaseList = () => {};
    held['GET /api/data/datasets/d1/tables/deals/views'] = new Promise((r) => (releaseList = r));
    let releaseRows = () => {};
    held['POST /api/data/datasets/d1/tables/deals/views/mine/rows'] = new Promise((r) => (releaseRows = r));
    click(button('Save for everyone', host)!);
    await until(() => lists() === listsBefore + 1, 'the list refresh');
    const v1Reads = calls.filter((c) => c.path.endsWith('/views/v1/rows')).length;
    click(host.querySelector('[data-view-id="mine"]')!);
    await until(
        () => calls.filter((c) => c.path.endsWith('/views/mine/rows')).length === 2,
        'the other view’s rows asked',
    );
    releaseList();
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    // The save's own rows read is for a view already left: it isn't sent and drops nothing.
    expect(calls.filter((c) => c.path.endsWith('/views/v1/rows'))).toHaveLength(v1Reads);
    releaseRows();
    await until(() => !!host.querySelector('[data-key=\'"k7"\']'), 'the other view’s rows');
    expect(host.querySelector('[data-view-id="mine"]')!.getAttribute('aria-selected')).toBe('true');
});

it('removes the draft with a new view even when the draft’s first write is still out', async () => {
    stubRoutes();
    replies['POST /api/data/datasets/d1/tables/deals/views'] = [
        {
            status: 201,
            body: { schema: 1, view: view({ id: 'v9', name: 'Mine', visibility: 'personal', version: 1 }) },
        },
    ];
    held['GET /api/data/datasets/d1/tables/deals/views/v9'] = new Promise(() => {});
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    let releaseDraft = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseDraft = r));
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')), 'the draft write');
    click(button('Save as new view', host.querySelector('[data-slot="draft-bar"]')!)!);
    await until(() => !!document.querySelector('[data-slot="save-as-new"]'), 'the dialog');
    const dialog = document.querySelector('[data-slot="save-as-new"]')!;
    type(dialog.querySelector<HTMLInputElement>('input')!, 'Mine');
    click(button('Save view', dialog)!);
    releaseDraft();
    await until(() => calls.some((c) => c.method === 'POST' && c.path.endsWith('/views')), 'the create');
    expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/views'))!.body).toMatchObject({
        fromDraft: 'v1',
    });
});

it('drops a view’s definition from an earlier opening, and takes no edit while a save is out', async () => {
    stubRoutes();
    const mine = view({ id: 'mine', name: 'My deals', visibility: 'personal', version: 1 });
    replies['GET /api/data/datasets/d1/tables/deals/views/mine'] = [
        { status: 200, body: { schema: 1, view: mine, skipped: [], fields: FIELDS } },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/mine/rows'] = [
        { status: 200, body: page({ viewId: 'mine', viewVersion: 1, rows: [row(7)] }) },
    ];
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    // The first opening's definition stalls; the person leaves, comes back and edits.
    let releaseFirst = () => {};
    held['GET /api/data/datasets/d1/tables/deals/views/v1'] = new Promise((r) => (releaseFirst = r));
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => calls.some((c) => c.path.endsWith('/views/v1')), 'the first opening');
    click(host.querySelector('[data-view-id="mine"]')!);
    await until(() => !!host.querySelector('[data-key=\'"k7"\']'), 'the other view');
    held['GET /api/data/datasets/d1/tables/deals/views/v1'] = Promise.resolve();
    click(host.querySelector('[data-view-id="v1"]')!);
    await until(() => !!button('Fields', host), 'the first view again');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the edit');
    releaseFirst();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(host.querySelector('[data-slot="draft-bar"]')).not.toBeNull();

    // While Save is out, the editors take nothing: its answer would wipe the edit.
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')), 'the draft');
    let releaseSave = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1'] = new Promise((r) => (releaseSave = r));
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1'] = [
        { status: 200, body: { schema: 1, view: { ...view(), version: 4 } } },
    ];
    click(button('Save for everyone', host)!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1')), 'the save');
    const move = button('Move Amount up')!;
    expect(move.closest('fieldset')!.disabled).toBe(true);
    expect(button('Reset', host)!.disabled).toBe(true);
    releaseSave();
    await until(() => !host.querySelector('[data-slot="draft-bar"]'), 'the saved view');
    expect(button('Move Amount up')!.closest('fieldset')!.disabled).toBe(false);
});

it('drops a list, or a new view’s answer, that comes for a dataset already left', async () => {
    stubRoutes();
    const other = structuredClone(
        replies['GET /api/data/datasets/d1/tables/deals/views']![0]!.body,
    ) as ViewListResponse;
    other.dataset = { ...other.dataset, id: 'd2', name: 'Other' };
    replies['GET /api/data/datasets/d2/tables/deals/views'] = [{ status: 200, body: other }];
    replies['GET /api/data/datasets/d2/tables/deals/views/v1'] =
        replies['GET /api/data/datasets/d1/tables/deals/views/v1']!;
    replies['POST /api/data/datasets/d2/tables/deals/views/v1/rows'] = [
        { status: 200, body: page({ rows: [row(8)] }) },
    ];
    let releaseOld = () => {};
    held['GET /api/data/datasets/d1/tables/deals/views'] = new Promise((r) => (releaseOld = r));
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => calls.some((c) => c.path === '/api/data/datasets/d1/tables/deals/views'), 'the first list');
    // The same table name in another dataset, the view kept: its list and rows come first.
    render(<TableView datasetId="d2" table="deals" />);
    await until(() => !!host.querySelector('[data-key=\'"k8"\']'), 'the other dataset’s rows');
    releaseOld();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(calls.some((c) => c.path.startsWith('/api/data/datasets/d1/tables/deals/views/'))).toBe(false);
    expect(host.querySelector('[data-key=\'"k8"\']')).not.toBeNull();

    // A new view saved from the other dataset's draft, answered after the page moved on:
    // the page stays where it is, and the new view isn't opened over it.
    replies['PUT /api/data/datasets/d2/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    replies['POST /api/data/datasets/d2/tables/deals/views'] = [
        {
            status: 201,
            body: { schema: 1, view: view({ id: 'v9', name: 'Mine', visibility: 'personal', version: 1 }) },
        },
    ];
    let releaseCreate = () => {};
    held['POST /api/data/datasets/d2/tables/deals/views'] = new Promise((r) => (releaseCreate = r));
    held['GET /api/data/datasets/d1/tables/deals/views'] = Promise.resolve();
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    click(button('Save as new view', host.querySelector('[data-slot="draft-bar"]')!)!);
    await until(() => !!document.querySelector('[data-slot="save-as-new"]'), 'the dialog');
    const dialog = document.querySelector('[data-slot="save-as-new"]')!;
    type(dialog.querySelector<HTMLInputElement>('input')!, 'Mine');
    click(button('Save view', dialog)!);
    await until(
        () => calls.some((c) => c.method === 'POST' && c.path === '/api/data/datasets/d2/tables/deals/views'),
        'the create',
    );
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('[data-key=\'"k1"\']'), 'the first dataset again');
    releaseCreate();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(calls.some((c) => c.path.endsWith('/views/v9'))).toBe(false);
    expect(host.querySelector('[data-key=\'"k1"\']')).not.toBeNull();
});

it('reopens a view only after its draft write is in, and keeps a conflict when its draft could not be dropped', async () => {
    stubRoutes();
    const mine = view({ id: 'mine', name: 'My deals', visibility: 'personal', version: 1 });
    replies['GET /api/data/datasets/d1/tables/deals/views/mine'] = [
        { status: 200, body: { schema: 1, view: mine, skipped: [], fields: FIELDS } },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/mine/rows'] = [
        { status: 200, body: page({ viewId: 'mine', viewVersion: 1, rows: [row(7)] }) },
    ];
    const edited = view({ query: { sort: [{ field: 'due', dir: 'desc' }] } });
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: edited, baseVersion: 3, updatedAt: 2 } } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    // The edit's write stalls; the person leaves and comes back before it is in.
    let releaseDraft = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseDraft = r));
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')), 'the draft write');
    click(host.querySelector('[data-view-id="mine"]')!);
    await until(() => !!host.querySelector('[data-key=\'"k7"\']'), 'the other view');
    const reads = () => calls.filter((c) => c.method === 'GET' && c.path.endsWith('/views/v1')).length;
    const before = reads();
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: view(),
                draft: { definition: edited, baseVersion: 3, updatedAt: 2 },
                skipped: [],
                fields: FIELDS,
            } satisfies ViewDefinitionResponse,
        },
    ];
    click(host.querySelector('[data-view-id="v1"]')!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(reads()).toBe(before);
    releaseDraft();
    await until(() => reads() === before + 1, 'the view read back');
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the draft kept');

    // A conflict, then Take theirs while the draft can't be dropped: the draft and the choice stay.
    const current = view({ name: 'Pipeline 2026', version: 4 });
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 409,
            body: {
                error: 'Someone saved this view since you opened it.',
                code: 'view_conflict',
                current,
                diff: diffViews(edited, current),
                savedBy: 'bob',
                savedAt: 5,
                users: { bob: { name: 'Bob', avatar: null, active: true } },
            } satisfies ViewConflict,
        },
    ];
    replies['DELETE /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 500, body: { error: 'Something went wrong.' } },
    ];
    click(button('Save for everyone', host)!);
    await until(() => !!document.querySelector('[data-slot="view-conflict"]'), 'the conflict');
    click(button('Take theirs')!);
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/views/v1/draft')), 'the drop');
    await until(() => !!document.querySelector('[data-slot="view-conflict"]'), 'the conflict again');
    expect(host.querySelector('[data-slot="draft-bar"]')).not.toBeNull();
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).toContain('Pipeline');
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).not.toContain('2026');
});

it('opens a view only after its writes still out are in, across a remount and after a reset', async () => {
    stubRoutes();
    const other = structuredClone(
        replies['GET /api/data/datasets/d1/tables/deals/views']![0]!.body,
    ) as ViewListResponse;
    other.dataset = { ...other.dataset, id: 'd2', name: 'Other' };
    replies['GET /api/data/datasets/d2/tables/deals/views'] = [{ status: 200, body: other }];
    replies['GET /api/data/datasets/d2/tables/deals/views/v1'] =
        replies['GET /api/data/datasets/d1/tables/deals/views/v1']!;
    replies['POST /api/data/datasets/d2/tables/deals/views/v1/rows'] = [
        { status: 200, body: page({ rows: [row(8)] }) },
    ];
    const mine = view({ id: 'mine', name: 'My deals', visibility: 'personal', version: 1 });
    replies['GET /api/data/datasets/d1/tables/deals/views/mine'] = [
        { status: 200, body: { schema: 1, view: mine, skipped: [], fields: FIELDS } },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/mine/rows'] = [
        { status: 200, body: page({ viewId: 'mine', viewVersion: 1, rows: [row(7)] }) },
    ];
    const edited = view({ query: { sort: [{ field: 'due', dir: 'desc' }] } });
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: edited, baseVersion: 3, updatedAt: 2 } } },
    ];
    const reads = () =>
        calls.filter((c) => c.method === 'GET' && c.path === '/api/data/datasets/d1/tables/deals/views/v1').length;
    render(<TableView key="d1" datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    // A draft write stalls; the page moves to another dataset and back (a new component).
    let releaseDraft = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseDraft = r));
    click(button('Move Stage up')!);
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')), 'the draft write');
    render(<TableView key="d2" datasetId="d2" table="deals" />);
    await until(() => !!host.querySelector('[data-key=\'"k8"\']'), 'the other dataset');
    const before = reads();
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: view(),
                draft: { definition: edited, baseVersion: 3, updatedAt: 2 },
                skipped: [],
                fields: FIELDS,
            } satisfies ViewDefinitionResponse,
        },
    ];
    render(<TableView key="d1" datasetId="d1" table="deals" />);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(reads()).toBe(before);
    releaseDraft();
    await until(() => reads() === before + 1, 'the view read after its write');
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the draft');

    // A reset still out when the person leaves and comes back: the view is read after it.
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: { schema: 1, view: view(), skipped: [], fields: FIELDS } satisfies ViewDefinitionResponse,
        },
    ];
    let releaseReset = () => {};
    held['DELETE /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseReset = r));
    click(button('Reset', host)!);
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/views/v1/draft')), 'the reset');
    click(host.querySelector('[data-view-id="mine"]')!);
    await until(() => !!host.querySelector('[data-key=\'"k7"\']'), 'the other view');
    const afterReset = reads();
    click(host.querySelector('[data-view-id="v1"]')!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(reads()).toBe(afterReset);
    releaseReset();
    await until(() => reads() === afterReset + 1, 'the view read after the reset');
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'its rows');
    expect(host.querySelector('[data-slot="draft-bar"]')).toBeNull();
});

it('keeps an edit saved at once as a draft when the save meets a conflict', async () => {
    stubRoutes();
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    const current = view({ name: 'Pipeline 2026', version: 4 });
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 409,
            body: {
                error: 'Someone saved this view since you opened it.',
                code: 'view_conflict',
                current,
                diff: diffViews(view(), current),
                savedBy: 'bob',
                savedAt: 5,
                users: { bob: { name: 'Bob', avatar: null, active: true } },
            } satisfies ViewConflict,
        },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    // Save before the edit's pause is over.
    click(button('Move Stage up')!);
    click(button('Save for everyone', host)!);
    await until(() => !!document.querySelector('[data-slot="view-conflict"]'), 'the conflict');
    const writes = calls.filter((c) => c.method === 'PUT').map((c) => c.path.split('/').slice(-2).join('/'));
    expect(writes).toEqual(['v1/draft', 'views/v1']);
    const draft = calls.find((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft'))!;
    expect((draft.body!.definition as ViewDefinition).fields.slice(0, 2).map((f) => f.field)).toEqual([
        'stage',
        'title',
    ]);
});

it('keeps the rows and the cursor when a page can’t be read for the connection, so it can be tried again', async () => {
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    const rowsRead = () => calls.filter((c) => c.path.endsWith('/views/v1/rows'));
    // The connection drops for the next page.
    Object.defineProperty(held, 'POST /api/data/datasets/d1/tables/deals/views/v1/rows', {
        get: () => Promise.reject(new Error('offline')),
        configurable: true,
    });
    click(button('Load more', host)!);
    await until(() => rowsRead().length === 2, 'the next page asked');
    await until(() => !button('Load more', host)!.disabled, 'Load more again');
    expect(host.querySelectorAll('tbody tr[data-key]')).toHaveLength(2);
    // Back online: the same cursor reads the page.
    delete held['POST /api/data/datasets/d1/tables/deals/views/v1/rows'];
    click(button('Load more', host)!);
    await until(() => host.querySelectorAll('tbody tr[data-key]').length === 3, 'the next page');
    expect(rowsRead().map((c) => c.body)).toEqual([
        { schema: 1 },
        { schema: 1, cursor: 'c.1' },
        { schema: 1, cursor: 'c.1' },
    ]);
});

it('puts its words in for each value of a cell, never for data that reads the same, and gives each group its own row group', async () => {
    const english = JSON.parse(
        readFileSync(join(import.meta.dirname, '../../i18n/locales/en-US/dataspace.views.json'), 'utf8'),
    ) as { cell: Record<string, string> };
    // Its own words for the stand-ins; the app's instance is put back after (creating one replaces it).
    const appI18n = getI18n();
    onTestFinished(() => setI18n(appI18n));
    const i18n = createReactI18n({
        locale: 'en-US',
        resources: {
            'en-US': {
                'dataspace.views': {
                    ...english,
                    cell: { ...english.cell, 'unknown-option': 'Option gone', 'unknown-person': 'Someone gone' },
                },
            },
        },
        namespaces: ['dataspace.views'],
    });
    const tags = field('tags', {
        kind: 'multi_select',
        settings: {
            options: [
                { id: 'a', label: 'Unknown option', color: 'gray' },
                { id: 'b', label: 'Won', color: 'green' },
            ],
        },
    });
    const owner = field('owner', { kind: 'people' });
    const rowOf = (key: string, group: string, values: Record<string, unknown>) =>
        ({ key: JSON.stringify(key), stamp: 'g1.1', group, values }) as ViewRow;
    render(
        <I18nextProvider i18n={i18n}>
            <ViewTable
                datasetId="d1"
                label="Tags"
                fields={[tags, owner]}
                entries={[]}
                rows={[
                    rowOf('k1', 'x', { tags: ['gone', 'b'], owner: ['ada', 'zed'] }),
                    rowOf('k2', 'x', { tags: ['a'], owner: ['ada'] }),
                    rowOf('k3', 'y', { tags: ['b'], owner: [] }),
                ]}
                groups={[
                    { key: 'x', label: 'X', count: 2, next: null, folded: false },
                    { key: 'y', label: 'Y', count: 1, next: null, folded: false },
                ]}
                users={{ ada: { name: 'Ada', avatar: null, active: true } }}
                files={{}}
            />
        </I18nextProvider>,
    );
    const cell = (at: string) => host.querySelector(`[data-cell="${at}"]`)!.textContent;
    expect(cell('0:0')).toBe('Option gone, Won');
    expect(cell('0:1')).toBe('Ada, Someone gone');
    // An option named like the stand-in is the person's data.
    expect(cell('1:0')).toBe('Unknown option');
    // One row group per group, its header first; the keys move from one to the next.
    const bodies = [...host.querySelectorAll('tbody')];
    expect(bodies).toHaveLength(2);
    expect(bodies.map((b) => b.querySelector('th[scope="rowgroup"]')!.textContent)).toEqual(['X 2 rows', 'Y 1 row']);
    expect(bodies.map((b) => b.querySelectorAll('tr[data-key]').length)).toEqual([2, 1]);
    const second = host.querySelector<HTMLElement>('[data-cell="1:0"]')!;
    act(() => second.focus());
    key(second, 'ArrowDown');
    expect(document.activeElement).toBe(host.querySelector('[data-cell="2:0"]'));
});

it('takes theirs as the view is saved now, and keeps the choice when the connection fails', async () => {
    stubRoutes();
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    const current = view({ name: 'Pipeline 2026', version: 4 });
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 409,
            body: {
                error: 'Someone saved this view since you opened it.',
                code: 'view_conflict',
                current,
                diff: diffViews(view(), current),
                savedBy: 'bob',
                savedAt: 5,
                users: { bob: { name: 'Bob', avatar: null, active: true } },
            } satisfies ViewConflict,
        },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    click(button('Move Stage up')!);
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the draft');
    click(button('Save for everyone', host)!);
    await until(() => !!document.querySelector('[data-slot="view-conflict"]'), 'the conflict');
    // The connection drops as the draft is dropped: the choice comes back.
    Object.defineProperty(held, 'DELETE /api/data/datasets/d1/tables/deals/views/v1/draft', {
        get: () => Promise.reject(new Error('offline')),
        configurable: true,
    });
    click(button('Take theirs')!);
    await until(() => calls.some((c) => c.method === 'DELETE'), 'the drop');
    await until(() => !!document.querySelector('[data-slot="view-conflict"]'), 'the choice again');
    // Saved again (a filter added) while the choice was open: taking theirs shows that.
    delete held['DELETE /api/data/datasets/d1/tables/deals/views/v1/draft'];
    const savedAgain = view({
        name: 'Pipeline 2026',
        version: 5,
        query: { filter: { field: 'stage', op: 'is', value: 'won' } },
    });
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: { schema: 1, view: savedAgain, skipped: [], fields: FIELDS } satisfies ViewDefinitionResponse,
        },
    ];
    click(button('Take theirs')!);
    await until(() => !document.querySelector('[data-slot="view-conflict"]'), 'the choice made');
    const filterTool = () => host.querySelector('[data-tool="Filter"]')!.textContent!.trim();
    await until(() => filterTool() === 'Filter1', 'the view as saved now');
    expect(host.querySelector('[data-slot="draft-bar"]')).toBeNull();
});

it('sends an edit made just before a reset that fails to the draft after all', async () => {
    stubRoutes();
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    replies['DELETE /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 500, body: { error: 'Something went wrong.' } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    const writes = () =>
        calls
            .filter((c) => c.path.endsWith('/views/v1/draft'))
            .map((c) => [c.method, (c.body?.definition as ViewDefinition | undefined)?.fields[0]?.field]);
    // An edit, then Reset before the edit's pause is over; the server refuses the reset.
    click(button('Move Stage up')!);
    click(button('Reset', host)!);
    await until(() => writes().length === 2, 'the edit after the refused reset');
    expect(writes()).toEqual([
        ['DELETE', undefined],
        ['PUT', 'stage'],
    ]);
    expect(host.querySelector('[data-slot="draft-bar"]')).not.toBeNull();
    // The same when the connection fails.
    Object.defineProperty(held, 'DELETE /api/data/datasets/d1/tables/deals/views/v1/draft', {
        get: () => Promise.reject(new Error('offline')),
        configurable: true,
    });
    click(button('Move Amount up')!);
    click(button('Reset', host)!);
    await until(() => writes().length === 4, 'the edit after the failed reset');
    expect(writes().slice(2)).toEqual([
        ['DELETE', undefined],
        ['PUT', 'stage'],
    ]);
    expect(
        (
            calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')).at(-1)!.body!
                .definition as ViewDefinition
        ).fields
            .map((f) => f.field)
            .slice(0, 3),
    ).toEqual(['stage', 'amount', 'title']);
});

it('never sends a write queued before a sign-out, and edits by the open view’s own field settings', async () => {
    stubRoutes();
    // The list's copy of Amount predates its minor units; the view as opened has them.
    const cents = FIELDS.map((f) =>
        f.field === 'amount' ? { ...f, settings: { currency: 'USD', minorUnits: true } } : f,
    );
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: view({ query: { filter: { field: 'amount', op: 'gte', value: 1250 } } }),
                skipped: [],
                fields: cents,
            } satisfies ViewDefinitionResponse,
        },
    ];
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: view(), baseVersion: 3, updatedAt: 2 } } },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(host.querySelector('[data-tool="Filter"]')!);
    await until(() => !!document.querySelector('[data-slot="filter-editor"]'), 'the filter editor');
    expect(control<HTMLInputElement>('Value of condition 1').value).toBe('12.5');

    // A draft write stalls, a reset waits behind it, and the person signs out.
    const drafts = () => calls.filter((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft'));
    let releaseFirst = () => {};
    held['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = new Promise((r) => (releaseFirst = r));
    type(control<HTMLInputElement>('Value of condition 1'), '13');
    await until(() => drafts().length === 1, 'the first write');
    expect(drafts()[0]!.body).toMatchObject({
        definition: { query: { filter: { all: [{ field: 'amount', op: 'gte', value: 1300 }] } } },
    });
    // A reset waits behind it (a draft write would be skipped anyway; a reset or save must be too).
    click(button('Reset', host)!);
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    forgetSessionMemory();
    releaseFirst();
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
});

it('drops an edit still waiting when the session ends, and reopens a view whose cursor went stale', async () => {
    stubRoutes();
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    click(button('Fields', host)!);
    await until(() => !!document.querySelector('[data-slot="fields-editor"]'), 'the fields editor');
    // An edit inside its pause, then a sign-out, then the page goes (which sends waiting edits).
    click(button('Move Stage up')!);
    forgetSessionMemory();
    render(<p>Signed out</p>);
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);

    // Someone saved a filter since the first page: Load more finds the cursor stale, and the
    // view opens again, its editors showing the filter the rows are now read by.
    stubRoutes();
    const plain = replies['GET /api/data/datasets/d1/tables/deals/views/v1']![0]!;
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        plain,
        {
            status: 200,
            body: {
                schema: 1,
                view: view({ version: 4, query: { filter: { field: 'stage', op: 'is', value: 'won' } } }),
                skipped: [],
                fields: FIELDS,
            } satisfies ViewDefinitionResponse,
        },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/v1/rows'] = [
        { status: 200, body: page({ rows: [row(1), row(2)], next: 'c.1' }) },
        { status: 409, body: { error: 'The view changed.', code: 'cursor_stale' } },
        { status: 200, body: page({ viewVersion: 4, rows: [row(1)] }) },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows again');
    const filterTool = () => host.querySelector('[data-tool="Filter"]')!.textContent!.trim();
    expect(filterTool()).toBe('Filter');
    click(button('Load more', host)!);
    await until(() => filterTool() === 'Filter1', 'the view as saved now');
    expect(host.querySelectorAll('tbody tr[data-key]')).toHaveLength(1);
});

it('reads the open view’s rows again when the dataset is refreshed, keeping what is on screen', async () => {
    stubRoutes();
    replies['POST /api/data/datasets/d1/tables/deals/views/v1/rows'] = [
        { status: 200, body: page({ rows: [row(1)] }) },
        { status: 200, body: page({ rows: [row(1), row(2)] }) },
    ];
    render(<TableView datasetId="d1" table="deals" refreshed={1} />);
    await until(() => host.querySelectorAll('tbody tr[data-key]').length === 1, 'rows');
    const definitionReads = () =>
        calls.filter((c) => c.method === 'GET' && c.path.split('?')[0]!.endsWith('/views/v1')).length;
    expect(definitionReads()).toBe(1);
    // Rows changed in another tab; coming back revalidates the dataset.
    render(<TableView datasetId="d1" table="deals" refreshed={2} />);
    await until(() => host.querySelectorAll('tbody tr[data-key]').length === 2, 'the changed rows');
    expect(definitionReads()).toBe(1);
});

it('opens a view again when someone saved it between its definition and its first rows', async () => {
    stubRoutes();
    const plain = replies['GET /api/data/datasets/d1/tables/deals/views/v1']![0]!;
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        plain,
        {
            status: 200,
            body: {
                schema: 1,
                view: view({ version: 4, query: { filter: { field: 'stage', op: 'is', value: 'won' } } }),
                skipped: [],
                fields: FIELDS,
            } satisfies ViewDefinitionResponse,
        },
    ];
    // Version 3 is read, then the rows come from version 4 (saved in between).
    replies['POST /api/data/datasets/d1/tables/deals/views/v1/rows'] = [
        { status: 200, body: page({ viewVersion: 4, rows: [row(1)] }) },
        { status: 200, body: page({ viewVersion: 4, rows: [row(1)] }) },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    const filterTool = () => host.querySelector('[data-tool="Filter"]')?.textContent?.trim();
    await until(() => filterTool() === 'Filter1' && !!host.querySelector('tbody tr[data-key]'), 'version 4, as one');
    expect(calls.filter((c) => c.method === 'GET' && c.path.split('?')[0]!.endsWith('/views/v1'))).toHaveLength(2);
});

it('reads a field’s new units when its settings are saved on the page, before the next edit', async () => {
    stubRoutes();
    const filtered = view({ query: { filter: { field: 'amount', op: 'gte', value: 1250 } } });
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: { schema: 1, view: filtered, skipped: [], fields: FIELDS } satisfies ViewDefinitionResponse,
        },
    ];
    replies['PUT /api/data/datasets/d1/tables/deals/views/v1/draft'] = [
        { status: 200, body: { schema: 1, draft: { definition: filtered, baseVersion: 3, updatedAt: 2 } } },
    ];
    render(<TableView datasetId="d1" table="deals" fieldsSaved={0} />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    const openFilter = async () => {
        click(host.querySelector('[data-tool="Filter"]')!);
        await until(() => !!document.querySelector('[data-slot="filter-editor"]'), 'the filter editor');
    };
    await openFilter();
    expect(control<HTMLInputElement>('Value of condition 1').value).toBe('1250');
    // Amount is now kept in cents (the Fields panel saved it): the view reads its fields again.
    const cents = FIELDS.map((f) =>
        f.field === 'amount' ? { ...f, settings: { currency: 'USD', minorUnits: true } } : f,
    );
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: { schema: 1, view: filtered, skipped: [], fields: cents } satisfies ViewDefinitionResponse,
        },
    ];
    const reads = calls.filter((c) => c.method === 'GET' && c.path.endsWith('/views/v1')).length;
    render(<TableView datasetId="d1" table="deals" fieldsSaved={1} />);
    await until(
        () => calls.filter((c) => c.method === 'GET' && c.path.endsWith('/views/v1')).length === reads + 1,
        'the view read again',
    );
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows again');
    if (!document.querySelector('[data-slot="filter-editor"]')) {
        await openFilter();
    }
    expect(control<HTMLInputElement>('Value of condition 1').value).toBe('12.5');
    type(control<HTMLInputElement>('Value of condition 1'), '10');
    await until(() => calls.some((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft')), 'the draft');
    expect(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/views/v1/draft'))!.body).toMatchObject({
        definition: { query: { filter: { all: [{ field: 'amount', op: 'gte', value: 1000 }] } } },
    });
});

it('opens a view whose filter has a shape from a newer version, and keeps it as set', async () => {
    stubRoutes();
    const newer = { not: { field: 'title', op: 'is', value: 'x' } } as unknown as FilterNode;
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: { schema: 1, view: view({ query: { filter: newer } }), skipped: [], fields: FIELDS },
        },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('tbody tr[data-key]'), 'rows');
    expect(host.querySelector('[data-tool="Filter"]')!.textContent!.trim()).toBe('Filter1');
    click(host.querySelector('[data-tool="Filter"]')!);
    await until(() => !!document.querySelector('[data-slot="filter-read-only"]'), 'the filter kept as set');
    // The conflict dialog reads filters the same way: a newer shape is shown as it is, not read.
    expect(readFilter(newer)).toEqual({ nested: true, why: 'groups' });
    expect(readFilter({ all: [newer] })).toEqual({ nested: true, why: 'groups' });
});

it('shows a count total as a plain number, whatever its field', () => {
    const amount = FIELDS.find((f) => f.field === 'amount')!;
    const done = FIELDS.find((f) => f.field === 'done')!;
    render(
        <ViewTable
            datasetId="d1"
            label="Totals"
            fields={[amount, done]}
            entries={[]}
            rows={[]}
            totals={{ amount: 3, done: 2 }}
            totalOps={{ amount: 'count', done: 'filled' }}
            users={{}}
            files={{}}
        />,
    );
    expect([...host.querySelectorAll('tfoot td')].map((td) => td.textContent)).toEqual(['Totals 3', '2']);
    render(
        <ViewTable
            datasetId="d1"
            label="Totals"
            fields={[amount]}
            entries={[]}
            rows={[]}
            totals={{ amount: 3 }}
            totalOps={{ amount: 'sum' }}
            users={{}}
            files={{}}
        />,
    );
    expect(host.querySelector('tfoot td')!.textContent).toBe('Totals $3.00');
});

it('saves a reader’s change as a new personal view, and resets a draft', async () => {
    stubRoutes();
    const list = replies['GET /api/data/datasets/d1/tables/deals/views']![0]!.body as ViewListResponse;
    list.rights = { read: true, write: false, saveShared: false };
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: view(),
                draft: {
                    definition: view({ query: { sort: [{ field: 'due', dir: 'desc' }] } }),
                    baseVersion: 3,
                    updatedAt: 2,
                },
                skipped: [],
                fields: FIELDS,
            } satisfies ViewDefinitionResponse,
        },
    ];
    render(<TableView datasetId="d1" table="deals" />);
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the draft bar');
    // A reader can't save the shared view: only as a new one, or reset.
    expect(button('Save for everyone', host)).toBeUndefined();
    expect(host.querySelector('[data-slot="draft-bar"]')!.textContent).toContain('Save it as a new view');
    replies['POST /api/data/datasets/d1/tables/deals/views'] = [
        {
            status: 201,
            body: { schema: 1, view: view({ id: 'v9', name: 'Mine', visibility: 'personal', version: 1 }) },
        },
    ];
    replies['GET /api/data/datasets/d1/tables/deals/views/v9'] = [
        {
            status: 200,
            body: {
                schema: 1,
                view: view({ id: 'v9', name: 'Mine', visibility: 'personal', version: 1 }),
                skipped: [],
                fields: FIELDS,
            },
        },
    ];
    replies['POST /api/data/datasets/d1/tables/deals/views/v9/rows'] = [
        { status: 200, body: page({ viewId: 'v9', viewVersion: 1, rows: [row(1)] }) },
    ];
    click(button('Save as new view', host.querySelector('[data-slot="draft-bar"]')!)!);
    await until(() => !!document.querySelector('[data-slot="save-as-new"]'), 'the dialog');
    const dialog = document.querySelector('[data-slot="save-as-new"]')!;
    // Sharing is for people who may write the dataset.
    expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
    type(dialog.querySelector<HTMLInputElement>('input')!, 'Mine');
    click(button('Save view', dialog)!);
    await until(() => calls.some((c) => c.method === 'POST' && c.path.endsWith('/views')), 'the create');
    const create = calls.find((c) => c.method === 'POST' && c.path.endsWith('/views'))!;
    expect(create.body).toMatchObject({
        schema: 1,
        fromDraft: 'v1',
        definition: { name: 'Mine', visibility: 'personal' },
    });
    expect(create.body!.definition).not.toHaveProperty('id');
    expect(create.body!.definition).not.toHaveProperty('version');
    expect((create.body!.definition as ViewDefinition).query).toEqual({ sort: [{ field: 'due', dir: 'desc' }] });
    await until(() => calls.some((c) => c.path.endsWith('/views/v9')), 'the new view');

    // Back on the shared view, Reset drops the draft, and reads the view again: someone
    // saved it meanwhile (a filter added), and the editors show that, not the opening's copy.
    const withDraft = replies['GET /api/data/datasets/d1/tables/deals/views/v1']![0]!;
    const savedSince = view({ version: 4, query: { filter: { field: 'stage', op: 'is', value: 'won' } } });
    replies['GET /api/data/datasets/d1/tables/deals/views/v1'] = [
        withDraft,
        {
            status: 200,
            body: { schema: 1, view: savedSince, skipped: [], fields: FIELDS } satisfies ViewDefinitionResponse,
        },
    ];
    click(host.querySelector('[data-view-id="v1"]')!);
    await until(() => !!host.querySelector('[data-slot="draft-bar"]'), 'the draft again');
    const filterTool = () => host.querySelector('[data-tool="Filter"]')!.textContent!.trim();
    expect(filterTool()).toBe('Filter');
    click(button('Reset', host)!);
    await until(() => calls.some((c) => c.method === 'DELETE' && c.path.endsWith('/views/v1/draft')), 'the reset');
    await until(() => !host.querySelector('[data-slot="draft-bar"]'), 'the view as saved');
    await until(() => filterTool() === 'Filter1', 'the view as saved now');
});
