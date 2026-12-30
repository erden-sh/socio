import { z } from 'zod';

/**
 * A person's Home layout (socio-196): which widgets, and where. One
 * document per person, kept under `home` in their preferences and saved
 * only once they change it, so the default can keep improving until then.
 * A widget that shows something of the workspace holds its ids, not its name:
 * what it shows is read, with the person's access, each time the page is
 * drawn. A link widget is the exception: it stores the title and address the
 * person typed.
 *
 * `boxed` (the column layout) and `canvas` (free placement) are separate
 * placements of the same widgets, so switching modes loses nothing. A boxed
 * list's order is the reading, keyboard and phone order.
 */
/** The document's format. A later one is never drawn over or written over. */
export const HOME_LAYOUT_VERSION = 1;
/** A boxed height is counted in steps of this many pixels. */
export const HOME_STEP = 8;
export const HOME_MODES = ['boxed', 'canvas'] as const;
export const HOME_COLUMNS = 12;
export const HOME_WIDGET_LIMIT = 40;
export const HOME_SHORTCUT_LIMIT = 12;
/** How many shortcuts show until the person says otherwise. */
export const HOME_SHORTCUT_DEFAULT = 5;
/** A widget's settings as JSON, at most this long. */
const CONFIG_LIMIT = 2048;

const instanceId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const widgetType = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);

/**
 * A thing a shortcut opens, by its launcher id. A mini app's id is made of
 * its name and socio, so a new app can take a deleted one's: its reference
 * also names when that app was made, and matches no other.
 */
export const shortcutRefSchema = z.union([
    z.strictObject({ id: z.string().regex(/^app:[^\s]{1,100}$/), createdAt: z.number().int().nonnegative() }),
    z.strictObject({ id: z.string().regex(/^(?!app:)(?:plugin:)?[A-Za-z0-9._-]{1,100}$/) }),
]);
export type ShortcutRef = z.infer<typeof shortcutRefSchema>;

const none = z.strictObject({});
/** Which shortcuts (unset: the default list), and how many of them show (unset: all chosen). */
export const shortcutsConfigSchema = z.strictObject({
    items: z.array(shortcutRefSchema).max(HOME_SHORTCUT_LIMIT).optional(),
    count: z.number().int().min(1).max(HOME_SHORTCUT_LIMIT).optional(),
});

const ref = z.string().min(1).max(200);
/** A link a person pastes: the web only, never a script or a file. */
export const linkUrlSchema = z
    .url()
    .max(1000)
    .regex(/^https?:\/\//i);

/** What each widget type this version has may be configured with. */
export const HOME_WIDGET_CONFIGS = {
    ask: none,
    shortcuts: shortcutsConfigSchema,
    // How many rows a list shows is its placement's height, not a setting.
    waiting: none,
    resume: none,
    'assigned-issues': none,
    upcoming: none,
    // Kinds that stand for one thing: ids only, read as the person may.
    page: z.strictObject({ spaceId: ref, pageId: ref }),
    chat: z.strictObject({ threadId: ref }),
    space: z.strictObject({ spaceId: ref }),
    link: z.strictObject({ url: linkUrlSchema, title: z.string().max(120) }),
    'issue-chart': none,
    // What the Home before this one showed.
    socios: none,
    apps: none,
    glance: none,
    'recent-chats': none,
} as const;
export type HomeWidgetType = keyof typeof HOME_WIDGET_CONFIGS;

const instance = z.strictObject({
    id: instanceId,
    type: widgetType,
    config: z.record(z.string(), z.unknown()).optional(),
});
const boxedPlacement = z.strictObject({
    id: instanceId,
    /** Its first column; unset: wherever it fits highest. */
    x: z.number().int().min(0).max(11).optional(),
    span: z.number().int().min(1).max(HOME_COLUMNS),
    height: z.number().int().min(1).max(200).optional(),
});
const coordinate = z.number().int().min(-10_000).max(10_000);
const size = z.number().int().min(1).max(10_000);
const canvasPlacement = z.strictObject({ id: instanceId, x: coordinate, y: coordinate, w: size, h: size });

/** A document as it may be saved: every part bounded and consistent. */
export const homeLayoutSchema = z
    .strictObject({
        version: z.literal(HOME_LAYOUT_VERSION),
        mode: z.enum(HOME_MODES),
        widgets: z.array(instance).max(HOME_WIDGET_LIMIT),
        boxed: z.array(boxedPlacement).max(HOME_WIDGET_LIMIT),
        canvas: z.array(canvasPlacement).max(HOME_WIDGET_LIMIT).nullable(),
    })
    .superRefine((layout, context) => {
        const problem = (path: (string | number)[], message: string) =>
            context.addIssue({ code: 'custom', path, message });
        const ids = new Set(layout.widgets.map((widget) => widget.id));
        if (ids.size !== layout.widgets.length) {
            problem(['widgets'], 'Two widgets share an id.');
        }
        if (layout.widgets.filter((widget) => widget.type === 'ask').length > 1) {
            problem(['widgets'], 'A Home has one ask box.');
        }
        for (const key of ['boxed', 'canvas'] as const) {
            const placed = (layout[key] ?? []).map((placement) => placement.id);
            if (new Set(placed).size !== placed.length || placed.some((id) => !ids.has(id))) {
                problem([key], 'A placement repeats or names no widget.');
            }
        }
        layout.boxed.forEach((placement, index) => {
            if ((placement.x ?? 0) + placement.span > HOME_COLUMNS) {
                problem(['boxed', index], 'A widget runs past the last column.');
            }
        });
        layout.widgets.forEach((widget, index) => {
            const config = widget.config ?? {};
            // A type this version doesn't have is kept (another version's widget), only bounded.
            const known = Object.hasOwn(HOME_WIDGET_CONFIGS, widget.type)
                ? HOME_WIDGET_CONFIGS[widget.type as HomeWidgetType]
                : undefined;
            if (JSON.stringify(config).length > CONFIG_LIMIT || (known && !known.safeParse(config).success)) {
                problem(['widgets', index, 'config'], 'Those settings don’t fit this widget.');
            }
        });
    });
export type HomeLayout = z.infer<typeof homeLayoutSchema>;

/**
 * What is stored: the document and a count of its saves, which a save must
 * name. No document: the person went back to the default, which stays live;
 * the count goes on, so an older tab still can't save over it.
 */
export interface StoredHomeLayout {
    revision: number;
    layout: HomeLayout | null;
}

/** `PUT /api/home/layout`. */
export const homeLayoutSaveSchema = z.strictObject({
    expectedRevision: z.number().int().nonnegative(),
    /** Null: back to the default. */
    layout: homeLayoutSchema.nullable(),
});

/** The Home of someone who has changed nothing. */
export function defaultHomeLayout(): HomeLayout {
    const widgets: [HomeWidgetType, number][] = [
        ['ask', 12],
        ['shortcuts', 12],
        ['waiting', 6],
        ['resume', 6],
        ['assigned-issues', 6],
        ['upcoming', 6],
    ];
    return {
        version: HOME_LAYOUT_VERSION,
        mode: 'boxed',
        widgets: widgets.map(([type]) => ({ id: type, type })),
        boxed: widgets.map(([id, span]) => ({ id, span })),
        canvas: null,
    };
}
