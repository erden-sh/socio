import { MODULE_IDS, type ModuleId } from '@socio/shared/modules';

import { moduleName, type Words } from '../i18n/words';
import type { ToneName } from '../theme/theme';

// The web's modules as the app names and draws them: each client module's
// title, its title for members, its label in the navigation, its lucide icon
// and its tone (packages/client/src/modules/*/ module.ts*), in the web's order.
// The app has no module registry of its own: it draws the web's identity, and
// tests/shell/module-table.test.ts reads every module file as text and fails
// when this table drifts from them, or names an icon lucide-react-native
// doesn't have. The icons' components are in src/screens/module-icons.ts; no
// React Native here.
//
// The names are lines, never words: the keys of the web's `modules` namespace that each module
// file names (`modules:title.<id>`, `modules:member-title.<id>`, `modules:nav.<id>`), so a feature
// is called the same on the web and on the phone. A screen says them (`moduleLine`, `moduleNavLine`),
// and a plain string (a route's param, a bar's title) is the said words.

/** A lucide icon, by its export's name (`ListTodo`). */
export type ModuleIconName =
    | 'AppWindow'
    | 'BookA'
    | 'BookOpen'
    | 'Bot'
    | 'CalendarClock'
    | 'Clock3'
    | 'Database'
    | 'Folder'
    | 'Gauge'
    | 'LayoutDashboard'
    | 'GraduationCap'
    | 'History'
    | 'Images'
    | 'ListTodo'
    | 'MessageCircle'
    | 'MessageCircleQuestion'
    | 'PlugZap'
    | 'Puzzle'
    | 'Send'
    | 'ServerCog'
    | 'Settings2'
    | 'ShieldCheck';

export interface ModuleEntry {
    readonly id: ModuleId;
    /** Its title: `modules:title.<id>`, the module file's `title`. */
    readonly titleLine: Words;
    /** Its title for members, where it differs (Learning is Skills): the module file's `memberTitle`. */
    readonly memberTitleLine?: Words;
    /** Its label in the navigation, where it differs from the title: the module file's `navLabel`. */
    readonly navLine?: Words;
    readonly icon: ModuleIconName;
    /** One of the web's tones (shell/tones.ts), which theme.json carries. */
    readonly tone: ToneName;
}

const title = (id: string) => moduleName(`title.${id}`);

export const MODULES: readonly ModuleEntry[] = [
    { id: MODULE_IDS.chat, titleLine: title('chat'), icon: 'MessageCircle', tone: 'mint' },
    { id: MODULE_IDS.spaces, titleLine: title('spaces'), icon: 'Folder', tone: 'sky' },
    {
        id: MODULE_IDS.activity,
        titleLine: title('activity'),
        navLine: moduleName('nav.activity'),
        icon: 'Clock3',
        tone: 'amber',
    },
    { id: MODULE_IDS.memories, titleLine: title('memories'), icon: 'BookOpen', tone: 'violet' },
    { id: MODULE_IDS.data, titleLine: title('data'), icon: 'Database', tone: 'emerald' },
    { id: MODULE_IDS.dashboards, titleLine: title('dashboards'), icon: 'LayoutDashboard', tone: 'sky' },
    { id: MODULE_IDS.erden, titleLine: title('erden'), icon: 'BookA', tone: 'emerald' },
    { id: MODULE_IDS.approvals, titleLine: title('approvals'), icon: 'ShieldCheck', tone: 'amber' },
    { id: MODULE_IDS.media, titleLine: title('media'), icon: 'Images', tone: 'sky' },
    { id: MODULE_IDS.apps, titleLine: title('apps'), icon: 'AppWindow', tone: 'violet' },
    {
        id: MODULE_IDS.schedules,
        titleLine: title('schedules'),
        navLine: moduleName('nav.schedules'),
        icon: 'CalendarClock',
        tone: 'violet',
    },
    { id: MODULE_IDS.plugins, titleLine: title('plugins'), icon: 'Puzzle', tone: 'violet' },
    {
        id: MODULE_IDS.learning,
        titleLine: title('learning'),
        memberTitleLine: moduleName('member-title.learning'),
        icon: 'GraduationCap',
        tone: 'emerald',
    },
    { id: MODULE_IDS.issues, titleLine: title('issues'), icon: 'ListTodo', tone: 'orange' },
    { id: MODULE_IDS.runs, titleLine: title('runs'), icon: 'History', tone: 'slate' },
    { id: MODULE_IDS.dots, titleLine: title('dots'), icon: 'Bot', tone: 'indigo' },
    { id: MODULE_IDS.connectedAgents, titleLine: title('connected-agents'), icon: 'PlugZap', tone: 'slate' },
    { id: MODULE_IDS.telegram, titleLine: title('telegram'), icon: 'Send', tone: 'sky' },
    {
        id: MODULE_IDS.settings,
        titleLine: title('settings'),
        navLine: moduleName('nav.settings'),
        icon: 'Settings2',
        tone: 'slate',
    },
    { id: MODULE_IDS.operations, titleLine: title('operations'), icon: 'Gauge', tone: 'sky' },
    { id: MODULE_IDS.operator, titleLine: title('operator'), icon: 'ServerCog', tone: 'indigo' },
    { id: MODULE_IDS.ask, titleLine: title('ask'), icon: 'MessageCircleQuestion', tone: 'mint' },
    { id: MODULE_IDS.help, titleLine: title('help'), icon: 'BookOpen', tone: 'sky' },
];

/** A module's entry. Throws for an id the table doesn't have. */
export function moduleEntry(id: ModuleId): ModuleEntry {
    const entry = MODULES.find((module) => module.id === id);
    if (entry === undefined) {
        throw new Error(`No module ${id} in the table.`);
    }
    return entry;
}

/** Its title, as a line (`modules:title.<id>`). */
export const moduleTitleLine = (entry: ModuleEntry): Words => entry.titleLine;

/** What a person sees it called, as a line: its member title for members (`modules:member-title.<id>`), else its title. */
export const moduleLine = (entry: ModuleEntry, admin: boolean): Words =>
    admin ? entry.titleLine : (entry.memberTitleLine ?? entry.titleLine);

/** Its label in the navigation, as a line (`modules:nav.<id>` where it has one), else what a person sees it called. */
export const moduleNavLine = (entry: ModuleEntry, admin: boolean): Words => entry.navLine ?? moduleLine(entry, admin);
