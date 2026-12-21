/**
 * What a service plugin's own identity may call on the host workspace's
 * issues board (`hostAccess.issues` in its installed manifest): methods and
 * paths under /api, by level, each level adding to the one before it.
 * Everything else is refused at the edge (`mountPluginHostCalls`), so the
 * issues routes' own checks (a member's or an admin's) run only on these.
 * An issue is named by its number (`12` or `CB-12`), never one of the
 * board's other paths (`search`, `export.md`, `subscriptions`…).
 */
import { PLUGIN_ISSUES_ACCESS, pluginIssuesAccessRank, type PluginIssuesAccess } from '@socio/shared/plugins/plugins';

const ISSUE = '(?:[Cc][Bb]-)?[1-9]\\d{0,8}';
const path = (pattern: string) => new RegExp(`^/api/issues${pattern}$`);

const ROUTES: Record<PluginIssuesAccess, [method: string, path: RegExp][]> = {
    // The list (filters, sort, limit, offset) and one issue with its comments and history.
    read: [
        ['GET', path('')],
        ['GET', path(`/${ISSUE}`)],
    ],
    // A member's: file into triage, comment and edit its own comments, and
    // edit its own issues' title and description while in triage.
    write: [
        ['POST', path('')],
        ['POST', path(`/${ISSUE}/comments`)],
        ['PATCH', path(`/${ISSUE}/comments/[^/]+`)],
        ['PATCH', path(`/${ISSUE}`)],
    ],
    // An admin's fields of an issue (the same PATCH and POST, as an admin;
    // never components, which the issues routes refuse a plugin), and who
    // can be assigned.
    triage: [['GET', path('/assignees')]],
};

/** Whether a plugin with `level` may make this request. */
export function hostIssuesAllow(level: PluginIssuesAccess | undefined, method: string, pathname: string) {
    const verb = method === 'HEAD' ? 'GET' : method;
    const rank = pluginIssuesAccessRank(level);
    return PLUGIN_ISSUES_ACCESS.filter((each) => pluginIssuesAccessRank(each) <= rank).some((each) =>
        ROUTES[each].some(([allowed, pattern]) => allowed === verb && pattern.test(pathname)),
    );
}

/** The lowest level that allows this request, if any does. */
export function hostIssuesLevelFor(method: string, pathname: string): PluginIssuesAccess | undefined {
    return PLUGIN_ISSUES_ACCESS.find((level) => hostIssuesAllow(level, method, pathname));
}
