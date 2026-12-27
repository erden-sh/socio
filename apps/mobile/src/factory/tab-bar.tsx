import { useHasWorkspaceScope, useWorkspaceScope } from '../live/scope-context';
import { type BarItem, useNativeBar } from '../navigation/native-bar';
import { useActionMenu } from '../screens/action-menu';
import { askThenSignOut } from '../screens/sign-out-ask';
import { useWorkspaceLogoPath, WorkspaceLogo } from '../screens/workspace-logo';
import { workspaceName } from '../shell/account';
import { Squircle, Text } from '../ui';

import { TapAvatar } from './phone-ui';
import {
    FILTER_ON_SYMBOL,
    FILTER_SYMBOL,
    filterButtonLabel,
    filterOn,
    NO_WORKSPACE_NAME,
    SIGN_OUT,
    TAB_AVATAR_PT,
    type TabFilter,
    WORKSPACE_MENU_HINT,
    WORKSPACE_TILE,
    workspaceLetter,
    workspaceMenuLabel,
} from './tab-bar-view';

// A Factory tab root's bar (board I1, S1, P1, C1): the workspace's logo at its start, as Socio's tab roots have,
// and the frame's buttons at its end. The avatar opens the workspace's menu, where Sign out is (Account's own ask,
// sign-out-ask.ts). The Factory app has no workspace drawer: it is one workspace's app, so the menu has only what
// applies to it. A tab's filter is a bar menu of choices, the chosen one checked.

/**
 * The avatar at the bar's start, which opens the workspace's menu: the workspace's own logo in its own squircle, as
 * Socio's tab roots show it (WorkspaceBarButton), with no glass circle behind it (`bare`; the 6053 feedback). A
 * workspace whose logo isn't on the phone shows its letter tile (board I1, S1, P1), never the bundled mascot.
 */
function workspaceItem(signature: string): BarItem {
    return {
        kind: 'custom',
        id: 'factory-workspace',
        signature,
        bare: true,
        element: () => <WorkspaceAvatar />,
    };
}

function WorkspaceAvatar() {
    return useHasWorkspaceScope() ? <ScopedAvatar /> : <WorkspaceTile name={NO_WORKSPACE_NAME} />;
}

/** The board's `.ws-logo`: a teal squircle with the workspace's letter in white, bold. */
function WorkspaceTile({ name }: { readonly name: string }) {
    return (
        <Squircle size={TAB_AVATAR_PT} color={WORKSPACE_TILE}>
            <Text
                variant="subheadline"
                weight="bold"
                maxFontSizeMultiplier={1}
                style={{ color: WORKSPACE_TILE.letter }}
            >
                {workspaceLetter(name)}
            </Text>
        </Squircle>
    );
}

function ScopedAvatar() {
    const scope = useWorkspaceScope();
    const name = workspaceName(null, scope.workspace);
    // The logo staged at sign-in, or the one its branding changed to since (null: none on the phone).
    const logo = useWorkspaceLogoPath(scope);
    const menu = useActionMenu();
    return (
        <TapAvatar
            testID="factory-workspace"
            size={TAB_AVATAR_PT}
            label={workspaceMenuLabel(name)}
            hint={WORKSPACE_MENU_HINT}
            onPress={() =>
                menu.open({
                    title: name,
                    actions: [{ name: 'sign-out', label: SIGN_OUT, destructive: true }],
                    onAction: (action) => {
                        if (action === 'sign-out') {
                            void askThenSignOut(scope.workspace.id);
                        }
                    },
                })
            }
        >
            {logo === null ? <WorkspaceTile name={name} /> : <WorkspaceLogo path={logo} size={TAB_AVATAR_PT} />}
        </TapAvatar>
    );
}

/**
 * A tab's filter as a bar button: a menu of its choices, the chosen one checked. While a choice other than Everything
 * is on, the button's symbol is the filled one and its label names the choice (socio-222: the owner couldn't tell).
 */
function filterItem<T extends string>(filter: TabFilter<T>): BarItem {
    return {
        id: `${filter.id}-filter`,
        label: filterButtonLabel(filter),
        symbol: filterOn(filter) === null ? FILTER_SYMBOL : FILTER_ON_SYMBOL,
        icon: 'list-filter',
        iconOnly: true,
        onPress: () => {},
        menu: {
            title: filter.label,
            actions: filter.choices.map((choice) => ({
                name: choice.value,
                label: choice.label,
                checked: choice.value === filter.value,
            })),
            onAction: (name) => {
                const choice = filter.choices.find((candidate) => candidate.value === name);
                if (choice !== undefined) {
                    filter.onChange(choice.value);
                }
            },
        },
    };
}

/** Sets a tab root's bar: the avatar, then (from the bar's end inward) `add` and the filter, each when given. */
export function useTabRootBar<T extends string>(bar: {
    readonly add?: { readonly id: string; readonly label: string; readonly onPress: () => void };
    readonly filter?: TabFilter<T>;
}): void {
    const right: BarItem[] = [
        ...(bar.add === undefined
            ? []
            : [
                  {
                      id: bar.add.id,
                      label: bar.add.label,
                      symbol: 'plus',
                      icon: 'plus' as const,
                      iconOnly: true,
                      onPress: bar.add.onPress,
                  },
              ]),
        ...(bar.filter === undefined ? [] : [filterItem(bar.filter)]),
    ];
    useNativeBar({ left: [workspaceItem('avatar')], right });
}
