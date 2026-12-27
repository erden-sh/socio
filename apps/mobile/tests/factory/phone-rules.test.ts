import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    BUTTON_MIN_PT,
    BUTTON_SLOP,
    countsInWords,
    shownText,
    slopTo,
    TOUCH_TARGET_PT,
} from '../../src/factory/phone-rules';

// The Factory app's phone rules (memos/factory-backlog/MOBILE-INPUT-LIVE-POLISH.md): the rules
// themselves, then the factory screens' source, which must use the components that apply them.

const FACTORY = join(import.meta.dirname, '../../src/factory');

/** Every .tsx under src/factory, subfolders included, as a path relative to it. */
function sourceFiles(dir = FACTORY, prefix = ''): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
            ? sourceFiles(join(dir, entry.name), `${prefix}${entry.name}/`)
            : entry.name.endsWith('.tsx')
              ? [`${prefix}${entry.name}`]
              : [],
    );
}

// The scan parses each file (Babel, already the app's compiler) and reads the JSX itself, so a prop on its
// own line, a callback's `=>` or a component of another name can't slip past it.
// The slice of Babel's API and AST the scan reads (@babel/core ships no types, and the app needs none).
interface JsxName {
    readonly type: string;
    readonly name?: string | JsxName;
    readonly property?: { readonly name: string };
}
interface JsxAttribute {
    readonly type: string;
    readonly name?: { readonly name: string | JsxName };
    readonly value?: {
        readonly type: string;
        readonly expression?: { readonly type: string; readonly value?: unknown };
    } | null;
}
interface JsxPath {
    readonly node: {
        readonly name: JsxName;
        readonly attributes: readonly JsxAttribute[];
        readonly loc?: { readonly start: { readonly line: number } } | null;
        readonly openingElement?: { readonly name: JsxName };
    };
    isJSXElement(): boolean;
    findParent(test: (parent: JsxPath) => boolean): JsxPath | null;
}
interface Babel {
    parseSync(source: string, options: object): unknown;
    traverse(ast: unknown, visitors: { JSXOpeningElement(path: JsxPath): void }): void;
}
const babel = createRequire(import.meta.url)('@babel/core') as Babel;

/** Elements a factory screen must not draw: their factory versions apply the 48 pt rule. */
const BARE = new Set([
    'Button',
    'Field',
    'Pressable',
    'Switch',
    'TouchableOpacity',
    'TouchableHighlight',
    'TouchableWithoutFeedback',
]);
/** Lists that can scroll sideways themselves: only WideBox may. */
const SCROLLERS = new Set(['ScrollView', 'FlatList', 'SectionList', 'FlashList']);

/** Whether a JSX attribute is set to anything but a literal false. */
function isOn(attributes: readonly JsxAttribute[], name: string): boolean {
    return attributes.some(
        (attribute) =>
            attribute.type === 'JSXAttribute' &&
            attribute.name?.name === name &&
            !(attribute.value?.expression?.type === 'BooleanLiteral' && attribute.value.expression.value === false),
    );
}

/** An element's own name: `Text`, or `TouchableOpacity` for `RN.TouchableOpacity`. */
const tagOf = (name: JsxName): string =>
    name.type === 'JSXIdentifier' && typeof name.name === 'string'
        ? name.name
        : name.type === 'JSXMemberExpression'
          ? (name.property?.name ?? '')
          : '';

/** Where a source breaks the phone rules, as "line: what". */
function phoneRuleBreaks(source: string, filename = 'screen.tsx'): string[] {
    const ast = babel.parseSync(source, {
        configFile: false,
        babelrc: false,
        filename,
        parserOpts: { plugins: ['jsx', 'typescript'] },
    });
    const breaks: string[] = [];
    babel.traverse(ast, {
        JSXOpeningElement(path) {
            const { name, attributes } = path.node;
            const tag = tagOf(name);
            const line = path.node.loc?.start.line ?? 0;
            if (BARE.has(tag)) {
                breaks.push(`${line}: a bare ${tag}`);
            }
            if (SCROLLERS.has(tag) && isOn(attributes, 'horizontal')) {
                breaks.push(`${line}: a sideways ${tag} of its own`);
            }
            if (isOn(attributes, 'mono')) {
                const boxed = path.findParent(
                    (parent) =>
                        parent.isJSXElement() &&
                        parent.node.openingElement !== undefined &&
                        tagOf(parent.node.openingElement.name) === 'WideBox',
                );
                if (boxed === null) {
                    breaks.push(`${line}: monospace ${tag} outside a WideBox`);
                }
            }
        },
    });
    return breaks;
}

describe('touch targets', () => {
    it('reach 48 pt: the shared button is drawn 44 pt, and the slop makes up the rest on every side', () => {
        expect(TOUCH_TARGET_PT).toBe(48);
        expect(BUTTON_MIN_PT + BUTTON_SLOP.top + BUTTON_SLOP.bottom).toBeGreaterThanOrEqual(TOUCH_TARGET_PT);
        expect(BUTTON_MIN_PT + BUTTON_SLOP.left + BUTTON_SLOP.right).toBeGreaterThanOrEqual(TOUCH_TARGET_PT);
        expect(slopTo(30)).toEqual({ top: 9, bottom: 9, left: 9, right: 9 });
        expect(slopTo(60)).toEqual({ top: 0, bottom: 0, left: 0, right: 0 });
    });

    it("hold the shared button's drawn size: a smaller button would need a bigger slop", () => {
        const button = readFileSync(join(import.meta.dirname, '../../src/ui/button.tsx'), 'utf8');
        // min-h-11 is 44 pt (Tailwind's 0.25 rem steps at 16 pt).
        expect(button).toContain("'min-h-11 ");
        expect(button).toContain('hitSlop={hitSlop}');
    });

    it('hold for text fields: the minimum height reaches the input, its border counted', () => {
        const field = readFileSync(join(import.meta.dirname, '../../src/ui/field.tsx'), 'utf8');
        expect(field).toContain('{ minHeight: minHeight - 2 }');
        const ui = readFileSync(join(FACTORY, 'phone-ui.tsx'), 'utf8');
        expect(ui).toContain('minHeight={TOUCH_TARGET_PT}');
    });

    it('hold for switches: TapSwitchRow makes the whole row, 48 pt at least, the switch', () => {
        const ui = readFileSync(join(FACTORY, 'phone-ui.tsx'), 'utf8');
        const row = ui.slice(ui.indexOf('export function TapSwitchRow'));
        const body = row.slice(0, row.indexOf('\n}\n'));
        expect(body).toContain('accessibilityRole="switch"');
        expect(body).toContain('onPress={onToggle}');
        expect(body).toContain('style={{ minHeight: TOUCH_TARGET_PT }}');
    });

    it('are every factory button and field: no factory screen draws a bare Button, Field, Pressable or Switch', () => {
        for (const file of sourceFiles()) {
            if (file === 'phone-ui.tsx') {
                continue;
            }
            const breaks = phoneRuleBreaks(readFileSync(join(FACTORY, file), 'utf8'), file).filter((found) =>
                found.includes('a bare'),
            );
            expect(breaks, file).toEqual([]);
        }
    });
});

describe('never "null"', () => {
    it('shows the fallback for every kind of missing value', () => {
        for (const missing of [
            null,
            undefined,
            '',
            '  ',
            'null',
            'NULL',
            'undefined',
            Number.NaN,
            Number.POSITIVE_INFINITY,
        ]) {
            expect(shownText(missing, 'no session found')).toBe('no session found');
        }
    });

    it('shows a value as it is, zero included', () => {
        expect(shownText(0, 'unknown')).toBe('0');
        expect(shownText(' rog ', 'unknown')).toBe('rog');
        expect(shownText('Fix the null check', 'unknown')).toBe('Fix the null check');
    });
});

describe('words, not run-together counts', () => {
    it('says each count with what it counts, and leaves out the zeros', () => {
        expect(
            countsInWords(
                [
                    { count: 1, what: 'running' },
                    { count: 2, what: 'waiting for load' },
                    { count: 0, what: 'queued' },
                ],
                'free',
            ),
        ).toBe('1 running · 2 waiting for load');
    });

    it('says the idle word when every count is zero', () => {
        expect(countsInWords([{ count: 0, what: 'running' }], 'free')).toBe('free');
        expect(countsInWords([], 'free')).toBe('free');
    });
});

describe('wide content', () => {
    it('scrolls in its own box: every monospace text in a factory screen sits in a WideBox, and no screen scrolls sideways itself', () => {
        for (const file of sourceFiles()) {
            if (file === 'phone-ui.tsx') {
                continue;
            }
            expect(phoneRuleBreaks(readFileSync(join(FACTORY, file), 'utf8'), file), file).toEqual([]);
        }
    });

    it('finds every file, subfolders included', () => {
        expect(sourceFiles()).toContain('phone-ui.tsx');
        const root = mkdtempSync(join(tmpdir(), 'phone-rules-'));
        try {
            mkdirSync(join(root, 'rows', 'deep'), { recursive: true });
            for (const file of ['top.tsx', 'rows/row.tsx', 'rows/deep/cell.tsx', 'rows/note.ts']) {
                writeFileSync(join(root, file), '');
            }
            expect(sourceFiles(root).sort()).toEqual(['rows/deep/cell.tsx', 'rows/row.tsx', 'top.tsx']);
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('the scan itself', () => {
    const screen = (body: string) => `export function S() {\n    return (\n${body}\n    );\n}\n`;

    it('finds a mono prop on its own line, and mono on any component', () => {
        expect(phoneRuleBreaks(screen('<Text\n    mono\n>{path}</Text>'))).toEqual([
            '3: monospace Text outside a WideBox',
        ]);
        expect(phoneRuleBreaks(screen('<ShownText mono value={path} fallback="none" />'))).toEqual([
            '3: monospace ShownText outside a WideBox',
        ]);
    });

    it('accepts mono text inside a WideBox at any depth, and mono={false} anywhere', () => {
        expect(phoneRuleBreaks(screen('<WideBox><View><Text mono>{path}</Text></View></WideBox>'))).toEqual([]);
        expect(phoneRuleBreaks(screen('<Text mono={false}>{path}</Text>'))).toEqual([]);
    });

    it("finds a sideways list past a callback's arrow, and on its own line", () => {
        expect(phoneRuleBreaks(screen('<ScrollView onScroll={() => go()} horizontal>{rows}</ScrollView>'))).toEqual([
            '3: a sideways ScrollView of its own',
        ]);
        expect(phoneRuleBreaks(screen('<FlatList\n    data={rows}\n    horizontal\n/>'))).toEqual([
            '3: a sideways FlatList of its own',
        ]);
        expect(phoneRuleBreaks(screen('<ScrollView horizontal={false}>{rows}</ScrollView>'))).toEqual([]);
    });

    it('finds bare touchables, member names included', () => {
        expect(
            phoneRuleBreaks(screen('<View><Pressable onPress={() => go()} /><RN.TouchableOpacity /></View>')),
        ).toEqual(['3: a bare Pressable', '3: a bare TouchableOpacity']);
    });

    it('finds a bare Switch: its own size is under 48 pt, so a switch is a whole row (TapSwitchRow)', () => {
        expect(phoneRuleBreaks(screen('<View><Switch value onValueChange={() => go()} /></View>'))).toEqual([
            '3: a bare Switch',
        ]);
    });
});
