import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
    INLINE_TITLE_ROOM,
    tabHasInlineTitle,
    tabWorkspaceSelector,
    workspaceBarReserve,
    workspaceSelectorMaxWidth,
    WORKSPACE_SELECTOR_MIN,
} from '../../src/navigation/tab-workspace';
import { TAB_NAMES } from '../../src/navigation/tabs';

const src = (file: string) => readFileSync(join(import.meta.dirname, '../../src', file), 'utf8');

// The workspace selector at the start of each tab root's bar (a TestFlight ask, 2026-12-05).

describe('the workspace selector on the tab roots', () => {
    it('keeps the name on Home and on iOS, and only the logo on Android’s roots, where the title shares the row', () => {
        expect(tabWorkspaceSelector('Home', 'ios')).toBe('named');
        expect(tabWorkspaceSelector('Home', 'android')).toBe('named');
        for (const tab of ['Chats', 'Spaces', 'More', 'Search'] as const) {
            expect(tabWorkspaceSelector(tab, 'ios')).toBe('named');
            expect(tabWorkspaceSelector(tab, 'android')).toBe('logo');
        }
        // Every tab has a form: there is no tab root without the selector.
        for (const tab of TAB_NAMES) {
            expect(['named', 'logo']).toContain(tabWorkspaceSelector(tab, 'ios'));
        }
    });

    it('gives every root but Home an inline title to leave room for', () => {
        expect(tabHasInlineTitle('Home')).toBe(false);
        for (const tab of ['Chats', 'Spaces', 'More', 'Search'] as const) {
            expect(tabHasInlineTitle(tab)).toBe(true);
        }
    });

    it('keeps Home’s 150 points for its two end items', () => {
        expect(workspaceBarReserve(2)).toBe(150);
        expect(workspaceBarReserve(1)).toBe(98);
        expect(workspaceBarReserve(0)).toBe(46);
        expect(workspaceBarReserve(-1)).toBe(46);
        // Home's button is as wide as it was: up to the account and ⋯.
        expect(workspaceSelectorMaxWidth(393, { endItems: 2, inlineTitle: false })).toBe(393 - 150);
    });

    it('leaves a tab root’s collapsed title its room beside the end items', () => {
        for (const width of [320, 375, 393, 430, 1024]) {
            for (const endItems of [0, 1]) {
                const widest = workspaceSelectorMaxWidth(width, { endItems, inlineTitle: true });
                expect(widest).toBe(
                    Math.max(WORKSPACE_SELECTOR_MIN, width - workspaceBarReserve(endItems) - INLINE_TITLE_ROOM),
                );
                expect(widest).toBeLessThan(workspaceSelectorMaxWidth(width, { endItems, inlineTitle: false }));
            }
        }
        // A 393 pt iPhone with Compose: 199 points, room for "Workspace A" whole; a long name truncates.
        expect(workspaceSelectorMaxWidth(393, { endItems: 1, inlineTitle: true })).toBe(199);
    });

    it('never gets narrower than its logo and chevron', () => {
        expect(workspaceSelectorMaxWidth(100, { endItems: 2, inlineTitle: true })).toBe(WORKSPACE_SELECTOR_MIN);
        expect(workspaceSelectorMaxWidth(100, { endItems: 2, inlineTitle: false })).toBe(WORKSPACE_SELECTOR_MIN);
    });

    it('is Home’s button, label and drawer on each tab root, leading its bar', () => {
        const hook = src('screens/tab-workspace-bar.tsx');
        expect(hook).toContain("import { useWorkspaceName, WorkspaceBarButton } from './home-parts';");
        expect(hook).toContain('bare: true,');
        expect(hook).toContain('const testID = `open-workspaces-${tab.toLowerCase()}`;');
        const button = src('screens/home-parts.tsx');
        const bar = button.slice(button.indexOf('export function WorkspaceBarButton'));
        expect(bar).toContain('accessibilityRole="button"');
        expect(bar).toContain('accessibilityLabel={say(workspacesLabel(name))}');
        expect(bar).toContain('accessibilityHint={say(WORKSPACES_HINT)}');
        expect(bar).toContain('onPress={drawer?.open}');
        expect(bar).toContain("testID = 'open-workspaces',");
        // Android's logo form keeps Material's gap before the title that follows it.
        expect(bar).toContain("form === 'logo' && 'pr-4'");
        // The name truncates rather than pushing the end items.
        expect(bar).toMatch(/<Text\s+variant="headline"\s+numberOfLines=\{1\}\s+className="shrink"/);
        expect(src('screens/chats.tsx')).toContain(
            "const left = useTabWorkspaceBar('Chats', firstItem === undefined ? 0 : 1);",
        );
        expect(src('screens/spaces.tsx')).toContain("const left = useTabWorkspaceBar('Spaces', creates ? 1 : 0);");
        expect(src('screens/more.tsx')).toContain("const left = useTabWorkspaceBar('More', 0);");
        expect(src('screens/search.tsx')).toContain("const left = useTabWorkspaceBar('Search', 0);");
        for (const file of ['chats', 'spaces', 'more', 'search']) {
            expect(src(`screens/${file}.tsx`)).toMatch(/useNativeBar\(\{[\s\S]*?\bleft\b[,\s]/);
        }
    });

    it('stays off pushed pages, whose bar has Back in that place', () => {
        const pushed = ['space.tsx', 'page.tsx', 'issue.tsx', 'chat.tsx', 'board.tsx', 'more-item.tsx', 'settings.tsx'];
        for (const file of pushed) {
            expect(src(`screens/${file}`)).not.toContain('useTabWorkspaceBar');
        }
    });
});
