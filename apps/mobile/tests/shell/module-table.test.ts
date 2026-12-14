import { existsSync, globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MODULE_IDS } from '@socio/shared/modules';

import { MODULES, moduleLine, moduleNavLine } from '../../src/shell/modules';
import { theme } from '../../src/theme/theme';
import { SYMBOLS } from '../../src/ui/symbols';
import { en } from '../helpers/words';

// The module table (src/shell/modules.ts) against the web's modules: each
// client module file (packages/client/src/modules/*/module.ts*, an input of
// the app's test task) read as text, its ClientModule's
// own id, title, memberTitle, navLabel, icon and tone. Its names are keys of
// the web's `modules` namespace: the table holds the same keys as lines, and
// says them, through the app's own i18next, in the web's en-US words. Every icon must exist in
// lucide-react-native 1.80.0, the app's, and src/screens/module-icons.ts must
// map it to the app's name for it (src/ui/symbols.ts), lucide's file name.

const app = join(import.meta.dirname, '../..');
const modules = join(app, '../../packages/client/src/modules');
const lucide = join(app, 'node_modules/lucide-react-native');
/** The web's en-US module words: a manifest names them by key (`modules:title.chat`). */
const moduleWords = JSON.parse(
    readFileSync(join(app, '../../packages/i18n/locales/en-US/modules.json'), 'utf8'),
) as Record<string, Record<string, string>>;
const english = (key: string) => {
    const [group, id] = key.replace(/^modules:/, '').split('.') as [string, string];
    return moduleWords[group]?.[id];
};

/** A module file's fields; its names are the keys it gives (`modules:title.chat`). */
interface WebModule {
    file: string;
    id: string;
    title: string;
    memberTitle?: string;
    navLabel?: string;
    icon: string;
    tone: string;
}

/** A ClientModule's own fields: the object after `: ClientModule = {`, at its first indent. */
function readModule(file: string): WebModule {
    const text = readFileSync(join(modules, file), 'utf8');
    const start = text.indexOf(': ClientModule = {');
    expect(start, `${file} declares no ClientModule`).toBeGreaterThan(-1);
    const body = text.slice(start);
    const field = (name: string) => body.match(new RegExp(`\\n    ${name}: ([^\\n]+),\\n`))?.[1];
    const string = (name: string) => {
        const value = field(name);
        if (value === undefined) {
            return undefined;
        }
        const quoted = value.match(/^'([^']*)'$/);
        expect(quoted, `${file}: ${name} isn't a plain string (${value})`).not.toBeNull();
        return quoted![1];
    };
    const id = field('id')?.match(/^MODULE_IDS\.(\w+)$/)?.[1];
    expect(id, `${file}: its id isn't MODULE_IDS.<name>`).toBeDefined();
    const icon = field('icon');
    expect(icon, `${file}: its icon isn't a lucide import`).toMatch(/^[A-Z]\w*$/);
    return {
        file,
        id: MODULE_IDS[id as keyof typeof MODULE_IDS],
        title: string('title')!,
        memberTitle: string('memberTitle'),
        navLabel: string('navLabel'),
        icon: icon!,
        tone: string('tone')!,
    };
}

/** lucide's file name for an export: `Clock3` is `clock-3`, `ListTodo` is `list-todo`. */
const kebab = (name: string) =>
    name
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .replace(/([a-zA-Z])([0-9])/g, '$1-$2')
        .toLowerCase();

const web = globSync('*/module.{ts,tsx}', { cwd: modules })
    .sort()
    .map((file) => readModule(file));

/**
 * Dashboards (CB-452) is in the app's table before the web's Dashboards section (12d) lands with
 * its module file; until then the table's row is checked against the web's words alone. Once
 * packages/client/src/modules/dashboards/module.ts exists, this set is empty and the row is held to
 * it like every other.
 */
const AHEAD_OF_WEB = new Set(
    existsSync(join(modules, 'dashboards/module.ts')) ? [] : [MODULE_IDS.dashboards as string],
);

describe('the module table', () => {
    it('has every web module and no other, with its title, member title and nav label keys, icon and tone', () => {
        expect(web.length).toBeGreaterThan(10);
        const fromWeb = web.map(({ file: _, ...entry }) => entry).sort((a, b) => a.id.localeCompare(b.id));
        const ours = MODULES.filter((entry) => !AHEAD_OF_WEB.has(entry.id))
            .map(({ titleLine, memberTitleLine, navLine, ...entry }) => ({
                ...entry,
                title: titleLine.key,
                memberTitle: memberTitleLine?.key,
                navLabel: navLine?.key,
            }))
            .sort((a, b) => a.id.localeCompare(b.id));
        expect(ours).toEqual(fromWeb);
        for (const id of AHEAD_OF_WEB) {
            const entry = MODULES.find((module) => module.id === id)!;
            expect(entry.titleLine.key, id).toBe(`modules:title.${id}`);
            expect(entry.memberTitleLine ?? entry.navLine, id).toBeUndefined();
        }
        expect(new Set(MODULES.map((entry) => entry.id)).size).toBe(MODULES.length);
    });

    it('says each name in the web’s en-US words, for admins and members', () => {
        const byId = new Map(web.map((module) => [module.id, module]));
        for (const entry of MODULES) {
            const module = byId.get(entry.id);
            const title = english(module?.title ?? `modules:title.${entry.id}`);
            const member = module?.memberTitle === undefined ? title : english(module.memberTitle);
            const nav = (admin: boolean) =>
                module?.navLabel === undefined ? (admin ? title : member) : english(module.navLabel);
            expect(title, entry.id).toBeTruthy();
            expect(en(entry.titleLine), entry.id).toBe(title);
            expect(en(moduleLine(entry, true)), entry.id).toBe(title);
            expect(en(moduleLine(entry, false)), entry.id).toBe(member);
            expect(en(moduleNavLine(entry, true)), entry.id).toBe(nav(true));
            expect(en(moduleNavLine(entry, false)), entry.id).toBe(nav(false));
        }
    });

    it('uses only tones the theme carries', () => {
        for (const entry of MODULES) {
            expect(Object.keys(theme.light.tones)).toContain(entry.tone);
        }
    });

    it('names icons lucide-react-native 1.80.0 has, each mapped to the app’s symbol of that name', () => {
        expect(JSON.parse(readFileSync(join(lucide, 'package.json'), 'utf8')).version).toBe('1.80.0');
        const icons = readFileSync(join(app, 'src/screens/module-icons.ts'), 'utf8');
        for (const name of new Set(MODULES.map((entry) => entry.icon))) {
            expect(existsSync(join(lucide, 'dist/esm/icons', `${kebab(name)}.mjs`)), `${name}`).toBe(true);
            expect(icons).toContain(`${name}: '${kebab(name)}',`);
            expect(Object.keys(SYMBOLS)).toContain(kebab(name));
        }
    });

    it('reads the kebab names lucide uses', () => {
        expect(kebab('Clock3')).toBe('clock-3');
        expect(kebab('ListTodo')).toBe('list-todo');
        expect(kebab('MessageCircleQuestion')).toBe('message-circle-question');
        expect(kebab('Settings2')).toBe('settings-2');
    });
});
