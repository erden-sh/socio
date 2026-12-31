import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import type { Dictionary } from '@socio/i18n/keys';
import { DASHBOARD_ROUTE_CODES, DASHBOARD_RUN_CODES } from '@socio/shared/dashboards/api';

import { BUNDLED } from '../../src/i18n/bundled';
import { createAppI18n } from '../../src/i18n/instance';
import { dashboards, DASHBOARDS, say, type Translate, type Words } from '../../src/i18n/words';
import { DASHBOARD_DONE, dashboardQuestion } from '../../src/shell/dashboard-actions';
import { ROUTE_COPY, RUN_COPY } from '../../src/shell/dashboards';

// Dashboards on the phone (CB-452) say every line through `app.dashboards`,
// en-US only for now, with a translator's note on every key. As in the other
// waves the tests run under Node: every key is said through the app's own
// i18next instance in en-XA (made from en-US), and the dashboard screens'
// source is read for English left in it.

const locales = join(import.meta.dirname, '../../../../packages/i18n/locales');
const notesDir = join(import.meta.dirname, '../../../../packages/i18n/notes');
const src = join(import.meta.dirname, '../../src');

const read = (locale: string, ns: string) =>
    JSON.parse(readFileSync(join(locales, locale, `${ns}.json`), 'utf8')) as Dictionary;

/** Every leaf of a dictionary, as its dotted key. */
function leaves(dictionary: Dictionary, prefix = ''): Map<string, string> {
    const found = new Map<string, string>();
    for (const [key, value] of Object.entries(dictionary)) {
        const at = prefix === '' ? key : `${prefix}.${key}`;
        if (typeof value === 'string') {
            found.set(at, value);
        } else {
            for (const [deep, words] of leaves(value, at)) {
                found.set(deep, words);
            }
        }
    }
    return found;
}

const ENGLISH = leaves(read('en-US', DASHBOARDS));

/** Values for any key's variables. */
const VALUES: Record<string, unknown> = {
    time: Date.UTC(2026, 11, 2, 15, 0),
    since: '12:37 PM',
    source: 'orders',
    space: 'Everyday',
    window: 'previous year',
    value: 4.2,
    sign: '+',
    label: 'Dec',
    title: 'Net sales by month',
    labels: ['Mar', 'Apr'],
    series: ['Online', 'In store'],
    x: 'Month',
    count: 3,
    done: 2,
    parts: ['Sep 28 (5 of 7 days)', 'Dec 28 (1 of 7 days)'],
    name: 'Last year',
    days: ['7', '4'],
    partial: '* Dec 2026 is partial',
    earlier: 'Last year: all 31 days',
    unmatched: 2,
    left: '$10',
    right: '$12',
    difference: '$2',
    tolerance: '$1',
    share: '11.3%',
    max: '2%',
    newest: 'Dec 26, 2026',
    limit: 'Dec 27, 2026',
    whole: '$20',
    from: Date.UTC(2026, 0, 1, 12),
    to: Date.UTC(2026, 2, 31, 12),
    missing: ['Sep 2026'],
    figure: '168',
    day: 'November 27',
};

/** Every leaf key said as it is, with every value: a plural form or context reads as its own key. */
const EVERY_KEY: readonly Words[] = [...ENGLISH.keys()].map((leaf) => dashboards(leaf, VALUES as Words['values']));

const translate = (locale: string, bundled = BUNDLED): Translate => {
    const { i18n } = createAppI18n(locale, bundled);
    return (key, options) => i18n.t(key, options as never) as unknown as string;
};
const en = translate('en-US');

describe('dashboards in another language', () => {
    const t = translate('en-XA');
    it('en-XA: every line is said, with no raw key and no English left', () => {
        const offenders: string[] = [];
        for (const line of [...Object.values(ROUTE_COPY), ...Object.values(RUN_COPY), ...EVERY_KEY]) {
            const english = say(en, line);
            const words = say(t, line);
            const raw = words.includes(`${DASHBOARDS}:`) || words.includes(line.key);
            const left = !words.startsWith('[') || words === english;
            const unfilled = /\{\{|\}\}/.test(words);
            if (raw || left || unfilled) {
                offenders.push(`${line.key}: ${words}`);
            }
        }
        expect(offenders).toEqual([]);
        expect(EVERY_KEY.length).toBeGreaterThan(80);
    });

    it('words every route and run code', () => {
        expect(Object.keys(ROUTE_COPY).sort()).toEqual(Object.values(DASHBOARD_ROUTE_CODES).sort());
        expect(Object.keys(RUN_COPY).sort()).toEqual(Object.values(DASHBOARD_RUN_CODES).sort());
    });

    it('says the lines with their values', () => {
        expect(say(en, dashboards('block.no-access', { source: 'payouts' }))).toBe(
            'This data is no longer available, or you don’t have access to it.',
        );
        expect(say(en, dashboards('pill.status', { context: 'fail', count: 2 }))).toBe('2 checks failing');
        expect(say(en, dashboards('checks.gap', { label: 'No date', count: 1 }))).toBe('No date: 1 row');
        expect(say(en, dashboards('tile.versus', { window: dashboards('versus.previous_year') }))).toBe(
            'vs previous year',
        );
        expect(say(en, dashboards('window.last', { context: 'week', count: 2 }))).toBe('Last 2 weeks');
        expect(say(en, dashboards('change.points', { sign: '−', value: 4 }))).toBe('−4 pts');
    });

    it('asks before an action in plain words, with none of the web’s tags, and says what came of it', () => {
        const at = { status: 'published', spaceId: 'everyday' } as const;
        const lines = ([1, 3, 0, null] as const).map((others) =>
            say(en, dashboardQuestion('unshare', at, 'Everyday', { others, withoutData: 0 }).message[0]!),
        );
        expect(lines).toEqual([
            '1 other person in Everyday will no longer see it.',
            '3 other people in Everyday will no longer see it.',
            'Nobody loses access. Only you can see it now.',
            'People in Everyday will no longer see it.',
        ]);
        expect(say(en, DASHBOARD_DONE.publish)).toBe('Published.');
    });
});

describe('the dashboards’ notes', () => {
    it('has a note for every key, on the key or its plural or context base', () => {
        const notes = JSON.parse(readFileSync(join(notesDir, `${DASHBOARDS}.json`), 'utf8')) as Record<string, string>;
        const noted = (key: string) => {
            if (Object.hasOwn(notes, key)) {
                return true;
            }
            const base = key.replace(/_(zero|one|two|few|many|other)$/, '');
            if (Object.hasOwn(notes, base)) {
                return true;
            }
            const at = base.lastIndexOf('_');
            return at > 0 && Object.hasOwn(notes, base.slice(0, at));
        };
        expect([...ENGLISH.keys()].filter((key) => !noted(key))).toEqual([]);
    });
});

const DASHBOARD_FILES = [
    'screens/dashboards.tsx',
    'screens/dashboard.tsx',
    'screens/dashboard-actions.tsx',
    'screens/dashboard-unrecorded.tsx',
    'screens/dashboard-blocks.tsx',
    'screens/dashboard-chart.tsx',
];

const withoutComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('the dashboards’ source', () => {
    it('keeps no English of its own in the dashboard screens', () => {
        const offenders: string[] = [];
        for (const file of DASHBOARD_FILES) {
            const code = withoutComments(readFileSync(join(src, file), 'utf8'));
            const patterns = [
                /\b(?:label|accessibilityLabel|accessibilityHint|hint|placeholder|title|headline|line|subtitle|error|empty)="[^"]*[A-Za-z]{2}[^"]*"/g,
                /\b(?:label|title|text|headline|placeholder|accessibilityHint|accessibilityLabel): '[^']*[A-Za-z]{2}[^']*'/g,
                />\s*[A-Z][a-z][^<>{}();=]*</g,
                /`[A-Z][a-z]+ [^`]*\$\{/g,
                /\{'[^']*[A-Za-z]{2}[^']*'\}/g,
                /\? '[A-Z][a-z][^']*' :/g,
                /Alert\.alert\(\s*'/g,
            ];
            for (const pattern of patterns) {
                for (const match of code.matchAll(pattern)) {
                    offenders.push(`${file}: ${match[0].trim()}`);
                }
            }
        }
        expect(offenders).toEqual([]);
    });

    it('names only keys en-US has', () => {
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const at = join(dir, entry.name);
                if (entry.isDirectory()) {
                    walk(at);
                } else if (/\.tsx?$/.test(entry.name)) {
                    files.push(at);
                }
            }
        };
        walk(src);
        const bases = new Set(
            [...ENGLISH.keys()].flatMap((key) => {
                const base = key.replace(/_(zero|one|two|few|many|other)$/, '');
                const at = base.lastIndexOf('_');
                return at > 0 ? [key, base, base.slice(0, at)] : [key, base];
            }),
        );
        const named = new Set<string>();
        for (const file of files) {
            const code = readFileSync(file, 'utf8');
            for (const match of code.matchAll(/\bdashboards\(\s*'([^']+)'/g)) {
                named.add(match[1]!);
            }
            for (const match of code.matchAll(/\bdashboards\(\s*[a-z.]+ \? '([^']+)' : '([^']+)'/g)) {
                named.add(match[1]!);
                named.add(match[2]!);
            }
        }
        expect(named.size).toBeGreaterThan(40);
        expect([...named].filter((key) => !bases.has(key))).toEqual([]);
    });
});
