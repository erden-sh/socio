import { afterEach, describe, expect, it } from 'vitest';

import { approvalAsk, carryingOn, decidedOnCard, mustOpenFirst, upperStart } from '@socio/shared/approvals-view';
import { daysBetween, zoneName } from '@socio/shared/dashboards/recorded-notes';
import type { ErdenWord } from '@socio/shared/erden/api';
import { calledTheSame } from '@socio/shared/erden/called';
import { compareBoardOrder, filterIssues, NO_FILTERS } from '@socio/shared/issues/issue-board';
import type { IssueSummary } from '@socio/shared/issues/issue-types';
import { APP_LOCALE, daysText, quarterText, setActiveLocale } from '@socio/shared/locale';
import { personTones } from '@socio/shared/rooms/room-speakers';
import { answeringSocios, messageTargets, problemText, targetsLine } from '@socio/shared/rooms/room-view';
import type { RoomSocioView } from '@socio/shared/rooms/rooms';
import { searchCommands } from '@socio/shared/search/rank';
import { ianaTimeZone } from '@socio/shared/time-zone';

// Hermes, which runs the app, has no Intl.supportedValuesOf, so the socio/hermes
// lint rule flags it (scripts/lint/socio-rules.mjs). Shared's time-zone code
// checks for it before the call; this runs that code with it gone.
describe('shared’s time zones without Intl.supportedValuesOf, as on Hermes', () => {
    const original = Object.getOwnPropertyDescriptor(Intl, 'supportedValuesOf');
    afterEach(() => {
        if (original) {
            Object.defineProperty(Intl, 'supportedValuesOf', original);
        }
    });

    it('still takes zone names, and gives a link in lower case the zone it resolves to', () => {
        Reflect.deleteProperty(Intl, 'supportedValuesOf');
        expect('supportedValuesOf' in Intl).toBe(false);
        expect(ianaTimeZone('America/New_York')).toBe('America/New_York');
        expect(ianaTimeZone(' america/new_york ')).toBe('America/New_York');
        expect(ianaTimeZone('US/Eastern')).toBe('US/Eastern');
        expect(ianaTimeZone('us/eastern')).toBe('America/New_York');
        expect(ianaTimeZone('Mars/Olympus_Mons')).toBeUndefined();
    });
});

// The board's filter and sort on what Hermes has: the search folds
// case and accents with normalize('NFKD') and \p{M} (shared's foldText),
// and neither may reach for the array methods Hermes lacks.
describe('the board’s filter and sort without Array#toSorted, toReversed or toSpliced, as on Hermes', () => {
    const methods = ['toSorted', 'toReversed', 'toSpliced'] as const;
    const originals = methods.map((name) => [name, Object.getOwnPropertyDescriptor(Array.prototype, name)] as const);
    afterEach(() => {
        for (const [name, descriptor] of originals) {
            if (descriptor) {
                Object.defineProperty(Array.prototype, name, descriptor);
            }
        }
    });

    const row = (number: number, fields: Partial<IssueSummary> = {}): IssueSummary => ({
        number,
        title: `Issue ${number}`,
        status: 'open',
        priority: 'medium',
        kind: 'bug',
        area: null,
        labels: [],
        assigneeId: null,
        updatedAt: 1,
        excerpt: '',
        ...fields,
    });

    it('folds case and accents in the search, and sorts in the server’s order', () => {
        for (const name of methods) {
            Reflect.deleteProperty(Array.prototype, name);
            expect(name in []).toBe(false);
        }
        const issues = [
            row(1, { title: 'Café menu', priority: 'low' }),
            row(2, { title: 'ÉCOLE', excerpt: 'Ñandú crossing', priority: 'critical' }),
            row(3, { title: 'Résumé upload', updatedAt: 5 }),
            row(4, { title: 'cafe hours', updatedAt: 5 }),
        ];
        const numbers = (q: string) => filterIssues(issues, { ...NO_FILTERS, q }).map((issue) => issue.number);
        expect(numbers('CAFE')).toEqual([1, 4]);
        expect(numbers('café')).toEqual([1, 4]);
        expect(numbers('ecole nandu')).toEqual([2]);
        expect(numbers('resume')).toEqual([3]);
        expect(numbers('cb-4')).toEqual([4]);
        expect([...issues].sort(compareBoardOrder).map((issue) => issue.number)).toEqual([2, 4, 3, 1]);
    });
});

// The approval rules lower a label with toLocaleLowerCase and the
// app's locale, which Hermes has; nothing else beyond plain JavaScript.
describe('shared’s approval rules, as the app runs them', () => {
    it('import into the app and give what is asked as data', () => {
        expect(
            approvalAsk({ dotName: 'Ada', capability: 'schedule.create', capabilityLabel: 'Create a schedule' }),
        ).toEqual({
            socio: 'Ada',
            capability: 'create a schedule',
            key: 'approvals.capabilities:schedule-create',
        });
        expect(upperStart('create a Space')).toBe('Create a Space');
        expect(mustOpenFirst({ review: { mustOpen: true, opened: false } })).toBe(true);
        expect(decidedOnCard({ card: null })).toBe(false);
        expect(carryingOn({ continuation: { status: 'running', id: null, detail: null, waitingFor: 0 } })).toBe(true);
    });
});

// The palette's ranking folds text with shared's foldText:
// String.prototype.normalize('NFKD') and the \p{M} property escape, both in
// Hermes. It needs no Intl.Segmenter, which Hermes lacks; this runs it with it gone.
describe('shared’s palette ranking without Intl.Segmenter, as on Hermes', () => {
    const original = Object.getOwnPropertyDescriptor(Intl, 'Segmenter');
    afterEach(() => {
        if (original) {
            Object.defineProperty(Intl, 'Segmenter', original);
        }
    });

    it('matches across case and accents, composed or not, and ranks the exact key first', () => {
        Reflect.deleteProperty(Intl, 'Segmenter');
        expect('Segmenter' in Intl).toBe(false);
        const entries = [
            { label: 'Crash in CB-120 export', hint: 'CB-120', group: 'Issues' },
            { label: 'Login fails on Safari', hint: 'CB-12', group: 'Issues' },
            { label: 'Cafe\u0301 notes', group: 'Pages' },
            { label: 'Résumé', group: 'Pages' },
        ];
        const labels = (query: string) => searchCommands(entries, query).map((entry) => entry.label);
        expect(labels('cb-12')).toEqual(['Login fails on Safari', 'Crash in CB-120 export']);
        expect(labels('CAFÉ')).toEqual(['Cafe\u0301 notes']);
        expect(labels('resume')).toEqual(['Résumé']);
    });
});

// The room view rules sort copies, and word an unanswered turn from
// its code with shared's table: nothing beyond plain JavaScript. This runs
// them with the array methods Hermes lacks gone.
describe('shared’s room view rules without Array#toSorted, toReversed or toSpliced, as on Hermes', () => {
    const methods = ['toSorted', 'toReversed', 'toSpliced'] as const;
    const originals = methods.map((name) => [name, Object.getOwnPropertyDescriptor(Array.prototype, name)] as const);
    afterEach(() => {
        for (const [name, descriptor] of originals) {
            if (descriptor) {
                Object.defineProperty(Array.prototype, name, descriptor);
            }
        }
    });

    it('routes a message, tones same-named people and words a failed turn', () => {
        for (const name of methods) {
            Reflect.deleteProperty(Array.prototype, name);
            expect(name in []).toBe(false);
        }
        const socios: RoomSocioView[] = [
            { dotId: 'd2', name: 'Manny', status: 'active', lead: false },
            { dotId: 'd1', name: 'Sebas', status: 'active', lead: true },
        ];
        expect(answeringSocios(socios).map((socio) => socio.name)).toEqual(['Sebas', 'Manny']);
        expect(targetsLine(messageTargets('@Manny then @Sebas', socios))).toBe('Manny, then Sebas');
        const tones = personTones(
            [
                { id: 'b', name: 'Ana' },
                { id: 'a', name: 'Ana' },
            ],
            6,
        );
        expect(tones.get('b')).toBe(((tones.get('a') ?? 0) + 1) % 6);
        expect(
            problemText({ runId: 'r', status: 'failed', code: 'cycle_tokens', author: { name: 'Ben', you: false } }),
        ).toBe(
            'Ben’s message wasn’t answered: It used the most model tokens one message may use, so the socio stopped.',
        );
        expect(problemText({ runId: 'r', status: 'failed', author: { name: 'Ben', you: false } })).toBe(
            'Ben’s message wasn’t answered: The socio couldn’t finish this turn.',
        );
    });
});

// Two dates as one stretch need Intl.DateTimeFormat#formatRange, which Hermes lacks (the tests' setup
// takes it away): a dashboard's date range would throw as its screen opens.
describe('shared’s two dates without formatRange, as on Hermes', () => {
    afterEach(() => setActiveLocale(APP_LOCALE));

    it('reads as one stretch in each language, the year once when they share it', () => {
        expect('formatRange' in Intl.DateTimeFormat.prototype).toBe(false);
        const said = (from: string, to: string) => daysText(from, to).replaceAll(/\s/g, ' ');
        expect(said('2026-11-30', '2026-12-29')).toBe('Nov 30 – Dec 29, 2026');
        expect(said('2025-12-30', '2026-01-28')).toBe('Dec 30, 2025 – Jan 28, 2026');
        expect(said('2026-12-01', '2026-12-29')).toBe('Dec 1 – Dec 29, 2026');
        expect(said('2026-12-29', '2026-12-29')).toBe('Dec 29, 2026');
        setActiveLocale('es-419');
        expect(said('2026-11-30', '2026-12-29')).toBe('30 nov – 29 dic 2026');
        setActiveLocale('pt-BR');
        expect(said('2026-11-30', '2026-12-29')).toBe('30 de nov. – 29 de dez. de 2026');
    });

    it('names a quarter by its months in each language', () => {
        const said = () => [true, false].map((year) => quarterText('2026-04-01', year).replaceAll(/\s/g, ' '));
        expect(said()).toEqual(['Apr – Jun 2026', 'Apr – Jun']);
        setActiveLocale('es-419');
        expect(said()).toEqual(['abr – jun 2026', 'abr – jun']);
        setActiveLocale('pt-BR');
        expect(said()).toEqual(['abr. – jun. de 2026', 'abr. – jun.']);
    });

    it('names the days a figure wasn’t recorded on, with what they share said once', () => {
        const said = (from: string, to: string) => daysBetween({ from, to }, '2026-12-29').days.replaceAll(/\s/g, ' ');
        expect(said('2026-11-30', '2026-11-30')).toBe('November 30');
        expect(said('2026-11-29', '2026-11-30')).toBe('November 29 and 30');
        expect(said('2026-11-27', '2026-11-30')).toBe('November 27 – 30');
        expect(said('2026-11-30', '2026-12-01')).toBe('November 30 and December 1');
        expect(said('2025-11-29', '2025-11-30')).toBe('November 29 and 30, 2025');
        expect(said('2025-12-30', '2026-01-02')).toBe('December 30, 2025 – January 2, 2026');
        setActiveLocale('es-419');
        expect(said('2026-11-29', '2026-11-30')).toBe('29 y 30 de noviembre');
        expect(said('2026-11-27', '2026-11-30')).toBe('27 – 30 de noviembre');
        setActiveLocale('pt-BR');
        expect(said('2026-11-29', '2026-11-30')).toBe('29 e 30 de novembro');
    });
});

// A project's words that are called the same, folded with normalize('NFC') and toLowerCase, which Hermes has.
describe('shared’s Erden words, as the app runs them', () => {
    const word = (name: string, label: string | undefined, file: string): ErdenWord => ({
        kind: 'class',
        name,
        file,
        ...(label && { label: { text: label } }),
        also: [],
        kindOf: [],
        rules: [],
        moreRules: 0,
    });

    it('finds the others with the same name, file by file, and says how many more there are', () => {
        const words = [
            word('Cafe', 'CAFÉ', 'a.ttl'),
            word('Pen', 'pen', 'a.ttl'),
            word('cafe\u0301', undefined, 'b.ttl'),
            word('Shop', ' Café', 'a.ttl'),
            ...Array.from({ length: 7 }, (_, i) => word(`Order${i}`, 'order', i ? 'b.ttl' : 'a.ttl')),
        ];
        const lines = calledTheSame(words);
        expect(lines[0]).toEqual([
            { file: 'b.ttl', here: false, words: [2], more: 0 },
            { file: 'a.ttl', here: true, words: [3], more: 0 },
        ]);
        expect(lines[1]).toEqual([]);
        expect(lines[5]).toEqual([
            { file: 'a.ttl', here: false, words: [4], more: 0 },
            { file: 'b.ttl', here: true, words: [6, 7, 8, 9], more: 1 },
        ]);
    });
});

// Which names of a zone an engine has is its platform's: Android's Hermes has them all, an iPhone's
// may refuse one, or leave it out. The line that says whose days a dashboard's are must still name one.
describe('shared’s time zone name where the engine lacks a style', () => {
    const original = Object.getOwnPropertyDescriptor(Intl, 'DateTimeFormat')!;
    afterEach(() => {
        Object.defineProperty(Intl, 'DateTimeFormat', original);
    });
    type Style = Intl.DateTimeFormatOptions['timeZoneName'];
    /** Without the styles in `lacks`: refused, or with no name among the parts. */
    const engine = (lacks: readonly Style[], how: 'refuses' | 'leaves out') => {
        const Real = original.value as typeof Intl.DateTimeFormat;
        const Without = function (locale?: string, options: Intl.DateTimeFormatOptions = {}) {
            const lacking = lacks.includes(options.timeZoneName);
            if (lacking && how === 'refuses') {
                throw new RangeError(`Invalid timeZoneName: ${options.timeZoneName}`);
            }
            const { timeZoneName: _, ...rest } = options;
            return new Real(locale, lacking ? rest : options);
        };
        Object.defineProperty(Intl, 'DateTimeFormat', { ...original, value: Without });
    };
    /** An engine whose names of New York's zone are these, by style. */
    const names = (by: Partial<Record<NonNullable<Style>, string>>) => {
        const Named = function (_: string, options: Intl.DateTimeFormatOptions = {}) {
            const value = by[options.timeZoneName!];
            return { formatToParts: () => (value ? [{ type: 'timeZoneName', value }] : []) };
        };
        Object.defineProperty(Intl, 'DateTimeFormat', { ...original, value: Named });
    };
    const said = () => ['America/New_York', 'UTC', 'Etc/UTC'].map((zone) => zoneName(zone, '2026-12-29'));

    it('says the next name it has, the zone’s id at last, and never UTC for another zone', () => {
        expect(said()).toEqual(['Eastern Time', 'UTC', 'UTC']);
        for (const how of ['refuses', 'leaves out'] as const) {
            engine(['longGeneric'], how);
            expect(said()).toEqual(['Eastern Standard Time', 'UTC', 'UTC']);
            engine(['longGeneric', 'long'], how);
            expect(said()).toEqual(['America/New_York', 'UTC', 'UTC']);
        }
    });

    it('takes the whole name where the generic one is cut short, as an iPhone cuts it', () => {
        const name = (by: Parameters<typeof names>[0]) => {
            names(by);
            return zoneName('America/New_York', '2026-12-29');
        };
        expect(name({ longGeneric: 'Eastern', long: 'Eastern Standard Time' })).toBe('Eastern Standard Time');
        expect(name({ longGeneric: 'hora oriental', long: 'hora estándar oriental' })).toBe('hora oriental');
        // Written without spaces, either is whole.
        expect(name({ longGeneric: '北美东部时间', long: '北美东部标准时间' })).toBe('北美东部标准时间');
        // An offset is no name: the short one still says more.
        expect(name({ longGeneric: 'Eastern', long: 'GMT-05:00' })).toBe('Eastern');
        expect(name({ long: 'GMT-05:00' })).toBe('America/New_York');
    });
});
