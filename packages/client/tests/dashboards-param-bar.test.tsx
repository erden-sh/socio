// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import type { DashboardParam } from '@socio/shared/dashboards/definition';
import type { ParamValue, ParamValues } from '@socio/shared/dashboards/resolve';

import { ParamBar } from '../src/modules/dashboards/ParamBar';

// A window parameter without choices takes any window: the person can see
// and change two dates or "the last N units", not just the named windows.

declare global {
    var IS_REACT_ACT_ENVIRONMENT: boolean;
}

let host: HTMLDivElement;
let root: Root;
let changes: Array<[string, ParamValue]>;

beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    changes = [];
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});
afterEach(() => {
    act(() => root.unmount());
    host.remove();
});

const period = (patch: Partial<DashboardParam> = {}) =>
    ({ name: 'period', label: 'Period', kind: 'window', default: 'ytd', ...patch }) as DashboardParam;

function render(param: DashboardParam, values: ParamValues) {
    act(() =>
        root.render(
            <ParamBar parameters={[param]} values={values} onChange={(name, value) => changes.push([name, value])} />,
        ),
    );
}

const type = (input: HTMLInputElement, value: string) =>
    act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
const field = (label: string) => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

it('shows a custom window’s dates, and changes either', () => {
    render(period(), { period: { between: ['2026-01-01', '2026-03-31'] } as ParamValue });
    expect(host.querySelector('[data-slot="select-trigger"]')!.textContent).toBe('Dates');
    expect([field('From').value, field('To').value]).toEqual(['2026-01-01', '2026-03-31']);
    type(field('To'), '2026-02-28');
    expect(changes).toEqual([['period', { between: ['2026-01-01', '2026-02-28'] }]]);
});

it('shows "the last N units", and changes the count within its limits', () => {
    render(period(), { period: { last_n: { count: 7, unit: 'week' } } as ParamValue });
    expect(host.querySelector('[data-slot="select-trigger"]')!.textContent).toBe('Last');
    expect(field('How many').value).toBe('7');
    expect(host.querySelector('[aria-label="Unit"]')!.textContent).toBe('weeks');
    type(field('How many'), '12');
    type(field('How many'), '0');
    expect(changes).toEqual([['period', { last_n: { count: 12, unit: 'week' } }]]);
});

it('offers only the named windows a parameter lists, with no custom ones', () => {
    render(period({ choices: ['ytd', 'previous_year'] } as Partial<DashboardParam>), {
        period: { between: ['2026-01-01', '2026-03-31'] } as ParamValue,
    });
    expect(host.querySelector('input[type="date"]')).toBeNull();
});

it('tells the chosen option from the others, to the eye and to a screen reader', () => {
    const basis = {
        name: 'basis',
        label: 'Basis',
        kind: 'choice',
        default: 'cash',
        choices: [
            { value: 'cash', label: 'Cash' },
            { value: 'accrual', label: 'Accrual' },
        ],
    } as DashboardParam;
    render(basis, { basis: 'accrual' });
    const options = [...host.querySelectorAll('button')];
    expect(options.map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
        ['Cash', 'false'],
        ['Accrual', 'true'],
    ]);
    // Without a data-slot, style.css's base button gives every option the chosen one's background.
    expect(options.every((button) => button.matches('[data-slot]'))).toBe(true);
    const group = host.querySelector('[role="group"] [role="group"]')!;
    expect(document.getElementById(group.getAttribute('aria-labelledby')!)!.textContent).toBe('Basis');
});
