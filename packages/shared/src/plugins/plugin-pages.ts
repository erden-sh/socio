/**
 * A plugin's pages that show one of its own dataset views (factory-292):
 * `PluginManifest.pages`. At such a page's address the workspace draws its
 * own view of the plugin's dataset, as the person, in place of the
 * plugin's frame. The plugin names its own declared dataset need, a table
 * that need declares and the `key` of a view declared on it; the data
 * space records which real view each key became (`data_plugin_views`).
 */
import type { PluginDataset, PluginManifest } from './plugins.js';

/** The most pages one manifest may declare. */
export const PLUGIN_PAGES_MAX = 16;
/** A page's `title`, and its empty state's `title`, in characters. */
export const PLUGIN_PAGE_TITLE_MAX = 80;
/** A page's empty state's `body`, in characters. */
export const PLUGIN_PAGE_BODY_MAX = 300;

/** What a page's view shows when it has no rows and no filter is on: the plugin's own words. */
export interface PluginPageEmpty {
    title: string;
    body?: string;
}

/** The dataset view a page shows (`PluginPage.view`). */
export interface PluginPageView {
    /** A dataset need the manifest declares (`PluginDataset.name`), with `write` access. */
    dataset: string;
    /** A table that need declares. */
    table: string;
    /** The `key` of a view declared on that table (`PluginDatasetView.key`). */
    view: string;
    /**
     * Shown in place of the rows when the view has none and no filter is on:
     * the plugin's first-run hint. Plain text, shown as written (like the
     * manifest's `name` and `description`, it isn't translated).
     */
    empty?: PluginPageEmpty;
}

/** One page a manifest declares (`PluginManifest.pages`). */
export interface PluginPage {
    /**
     * The page's route on the plugin's origin, matched exactly: `/`, or
     * segments of letters, digits, `_`, `.`, `~` and `-` (none `.` or
     * `..`), with no trailing `/`. Its workspace address is
     * `/plugins/<id><path>`. Any path but `/` needs `bridge.routes`.
     */
    path: string;
    /** The page's name, plain text, as people read it ("Backlog"). */
    title: string;
    /** The plugin's own dataset view the workspace draws there. */
    view: PluginPageView;
}

/**
 * Why a page's view reference doesn't name a view the plugin declares: the
 * page is shown as invalid and the rest of the plugin works.
 */
export const PLUGIN_PAGE_PROBLEMS = {
    /** `view.dataset` isn't a dataset need of the manifest, or is a `read` need (it declares no views). */
    datasetUndeclared: 'plugins.page_dataset_undeclared',
    /** `view.table` isn't a table that need declares. */
    tableUndeclared: 'plugins.page_table_undeclared',
    /** `view.view` isn't the key of a view declared on that table. */
    viewUndeclared: 'plugins.page_view_undeclared',
} as const;
export type PluginPageProblemCode = (typeof PLUGIN_PAGE_PROBLEMS)[keyof typeof PLUGIN_PAGE_PROBLEMS];

/** A page's problem: its code, and the English for the log. */
export interface PluginPageProblem {
    code: PluginPageProblemCode;
    reason: string;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether a page's view names the manifest's own declared dataset need
 * (with `write` access), one of its declared tables and a view key declared
 * on that table, compared as the data space compares them (without regard
 * to case); undefined when it does.
 */
export function pluginPageProblem(
    datasets: readonly PluginDataset[] | undefined,
    page: Pick<PluginPage, 'path' | 'view'>,
): PluginPageProblem | undefined {
    const ref = page.view;
    const need = datasets?.find((item) => same(item.name, ref.dataset));
    if (!need || (need.access ?? 'write') !== 'write') {
        return {
            code: PLUGIN_PAGE_PROBLEMS.datasetUndeclared,
            reason: `page ${page.path} shows dataset ${ref.dataset}, which the manifest doesn't declare as a write need.`,
        };
    }
    const table = need.tables?.find((item) => same(item.table, ref.table));
    if (!table) {
        return {
            code: PLUGIN_PAGE_PROBLEMS.tableUndeclared,
            reason: `page ${page.path} shows table ${ref.table}, which dataset ${need.name} doesn't declare.`,
        };
    }
    if (!table.views?.some((item) => same(item.key, ref.view))) {
        return {
            code: PLUGIN_PAGE_PROBLEMS.viewUndeclared,
            reason: `page ${page.path} shows view ${ref.view}, which table ${table.table} doesn't declare.`,
        };
    }
    return undefined;
}

/** Every page of a manifest with a problem, in order. */
export const pluginPageProblems = (manifest: Pick<PluginManifest, 'datasets' | 'pages'>) =>
    (manifest.pages ?? []).flatMap((page) => {
        const problem = pluginPageProblem(manifest.datasets, page);
        return problem ? [{ path: page.path, ...problem }] : [];
    });

/**
 * A page's path (`PluginPage.path`): `/`, or 1 to 8 segments of letters,
 * digits, `_`, `.`, `~` and `-`, none `.` or `..`, with no trailing `/`,
 * and never under the proxy's own `/__cb/`.
 */
export function pluginPagePath(value: unknown): value is string {
    return (
        typeof value === 'string' &&
        (value === '/' ||
            (/^(?:\/[A-Za-z0-9_.~-]{1,64}){1,8}$/.test(value) &&
                !value.split('/').some((segment) => segment === '.' || segment === '..') &&
                !/^\/__cb(?:\/|$)/i.test(value)))
    );
}

/**
 * A page as the workspace's shell lists it for a person
 * (`PluginLauncherEntry.pages`): its path and title, and the problem code
 * when its reference is bad. Where the view lives is asked for at the
 * page (`GET /api/plugins/:id/page-view`), as the person.
 */
export interface PluginLauncherPage {
    path: string;
    title: string;
    problem?: PluginPageProblemCode;
}

/** The page of `pages` at an app route's path, if any: exact, case-sensitive, as a route is. */
export const pluginPageAt = <T extends { path: string }>(pages: readonly T[] | undefined, path: string) =>
    pages?.find((page) => page.path === path);

/** What `GET /api/plugins/:id/page-view?path=…` answers for a page with a view, as the person. */
export type PluginPageViewAnswer =
    | {
          state: 'view';
          /** The dataset bound to the page's need, and its name. */
          datasetId: string;
          datasetName: string;
          /** The table as the dataset names it. */
          table: string;
          /**
           * The real view the page's key became, or the table's default view
           * (`default`) when it is gone (deleted, or never made): `fallback`.
           */
          viewId: string;
          fallback: boolean;
          /** That view's layout (`board`, `table`, …): the page's words say "board" for a board, "view" otherwise. */
          layout: string;
          empty?: PluginPageEmpty;
          /**
           * For an admin who manages the dataset, when it isn't shared with any
           * Space: members can't open the page yet. Absent for anyone else.
           */
          unshared?: true;
      }
    | {
          /** The person can't read the bound dataset (`plugins.page_view_not_shared`). */
          state: 'not_shared';
          code: typeof PLUGIN_PAGE_VIEW_CODES.notShared;
          /** The need's name, the plugin's own label for the dataset. */
          dataset: string;
          /** The layout of the view the page would open, for its words ("board" or "view"). */
          layout: string;
          /** Only for an admin: where they share it. */
          datasetId?: string;
      }
    | {
          /** The page can't show its view: its reference is bad, the need is unbound, or the table is gone. */
          state: 'unavailable';
          code:
              | PluginPageProblemCode
              | typeof PLUGIN_PAGE_VIEW_CODES.unbound
              | typeof PLUGIN_PAGE_VIEW_CODES.tableMissing;
      };

/** The page view route's own codes. */
export const PLUGIN_PAGE_VIEW_CODES = {
    /** The person reads neither the dataset nor a Space it is shared with. */
    notShared: 'plugins.page_view_not_shared',
    /** The page's need isn't bound to a dataset. */
    unbound: 'plugins.page_view_unbound',
    /** The bound dataset has no such table now. */
    tableMissing: 'plugins.page_view_table_missing',
    /** No page with a view at that path, or the plugin isn't open to the person. */
    notFound: 'plugins.page_not_found',
} as const;
