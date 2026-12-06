import { Platform } from 'react-native';

import type { BarItem } from '../navigation/native-bar';
import { tabHasInlineTitle, tabWorkspaceSelector } from '../navigation/tab-workspace';
import type { TabName } from '../navigation/tabs';

import { useWorkspaceName, WorkspaceBarButton } from './home-parts';

// The workspace selector leading a tab root's bar (navigation/tab-workspace.ts):
// Home's `WorkspaceBarButton`, the same drawer, label and hint, as a `bare`
// custom `left` item. Only a tab's root calls it: a pushed page has Back there.

/**
 * The `left` items of `tab`'s root bar: the workspace selector, sized to leave `endItems` buttons at
 * the bar's end their room. Its testID is `open-workspaces-<tab>` (Home's stays `open-workspaces`), so
 * a Maestro flow finds the shown tab's and not another tab's kept under it.
 */
export function useTabWorkspaceBar(tab: Exclude<TabName, 'Home'>, endItems: number): readonly BarItem[] {
    const name = useWorkspaceName();
    const form = tabWorkspaceSelector(tab, Platform.OS);
    const inlineTitle = tabHasInlineTitle(tab);
    const testID = `open-workspaces-${tab.toLowerCase()}`;
    return [
        {
            kind: 'custom',
            id: 'open-workspaces',
            signature: `${name}|${form}|${endItems}`,
            bare: true,
            element: () => (
                <WorkspaceBarButton form={form} endItems={endItems} inlineTitle={inlineTitle} testID={testID} />
            ),
        },
    ];
}
