import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MODULE_IDS } from '@socio/shared/modules';

import { workspaceLayout } from '../../src/data/layout';
import {
    DRAWER_EDGE,
    DRAWER_MAX_WIDTH,
    dragProgress,
    drawerSettle,
    drawerHitSlop,
    drawerPanEnabled,
    drawerWidth,
    progressVelocity,
    settlesOpen,
    shownProgress,
} from '../../src/navigation/drawer';
import { nativeMenuItems } from '../../src/shell/native-menu';
import {
    type DrawerAction,
    DRAWER_FOOTER,
    dragSlot,
    drawerWorkspaces,
    MOVE_DOWN,
    MOVE_UP,
    moveWorkspace,
    REMOVE_SECTION_TITLE,
    REMOVE_WORKSPACE,
    REORDER_WORKSPACES,
    reorderActions,
    reorderHandleLabel,
    reorderRowLabel,
    removeWorkspaceNote,
    removeWorkspaceQuestion,
    WORKSPACE_SETTINGS,
    workspaceLogoPath,
    workspaceMenu,
} from '../../src/shell/workspaces';
import { systemSpring } from '../../src/ui/motion';
import { en, enLabel, says } from '../helpers/words';

/** A drawer menu's actions with their labels in en-US words, as the panel says them for the system's menu. */
const said = (actions: readonly DrawerAction[]) => actions.map((action) => ({ ...action, label: en(action.label) }));

// The workspace drawer (Slack's):
// its workspace rows and footer, how a drag settles and Reduce Motion, when a
// swipe may open it, and that the app is wired to it. No React Native renderer
// under Node, so the .tsx files are read as text. Maestro's flows wait for a
// later harness.

const src = join(import.meta.dirname, '../../src');
const read = (file: string) => readFileSync(join(src, file), 'utf8');

const ROOT = '/data/app';
const id = (c: string) => c.repeat(64);
const row = (c: string, fields: Partial<Parameters<typeof drawerWorkspaces>[0][number]> = {}) => ({
    id: id(c),
    origin: `https://${c}.socio.test`,
    state: 'ready',
    name: `Workspace ${c}`,
    logo: null,
    personName: 'Ana',
    personEmail: 'ana@example.test',
    lastUsed: 1,
    endedAt: null,
    leaseLockedAt: null,
    unread: null,
    waiting: null,
    ...fields,
});

describe('the drawer’s workspace rows', () => {
    it('lists every ready workspace, the open one first and highlighted, then the most recently used', () => {
        const rows = drawerWorkspaces(
            [
                row('a', { lastUsed: 5 }),
                row('b', { lastUsed: 9 }),
                row('c', { lastUsed: 7 }),
                row('d', { state: 'pending' }),
            ],
            id('c'),
            ROOT,
        );
        expect(rows.map((r) => [r.name, r.active])).toEqual([
            ['Workspace c', true],
            ['Workspace b', false],
            ['Workspace a', false],
        ]);
        expect(rows[0]).toMatchObject({ host: 'c.socio.test', testID: 'drawer-workspace-c.socio.test' });
    });

    it('shows the staged logo from the workspace’s directory, else the mascot', () => {
        const [withLogo, without] = drawerWorkspaces(
            [row('a', { logo: 'logo.png', lastUsed: 2 }), row('b', { logo: null })],
            id('a'),
            ROOT,
        );
        expect(withLogo!.logoPath).toBe(`${workspaceLayout(ROOT, id('a')).directory}/logo.png`);
        expect(without!.logoPath).toBeNull();
        // Never a path the registry didn't write: a damaged name shows the mascot.
        expect(workspaceLogoPath(ROOT, id('a'), '../other/logo.png')).toBeNull();
        expect(workspaceLogoPath(ROOT, id('a'), 'logo.svg')).toBeNull();
        // A logo refreshed after sign-in (CB-574) is named by its bytes.
        expect(workspaceLogoPath(ROOT, id('a'), 'logo-0123456789abcdef.png')).toBe(
            `${workspaceLayout(ROOT, id('a')).directory}/logo-0123456789abcdef.png`,
        );
    });

    it('badges the unread the registry kept, capped as the web caps counts, and says it', () => {
        const [a, b, c] = drawerWorkspaces(
            [row('a', { unread: 3, lastUsed: 3 }), row('b', { unread: 140, lastUsed: 2 }), row('c', { unread: 0 })],
            id('a'),
            ROOT,
        );
        expect([a!.unreadLabel, b!.unreadLabel, c!.unreadLabel]).toEqual(['3', '99+', null]);
        expect(enLabel(a!.label)).toBe('Workspace a, a.socio.test, current workspace, 3 unread');
        expect(enLabel(c!.label)).toBe('Workspace c, c.socio.test');
    });

    it('says a state the person must know under the host: signed out, locked, or didn’t open', () => {
        const rows = drawerWorkspaces(
            [
                row('a', { lastUsed: 3 }),
                row('b', { endedAt: 5, lastUsed: 2 }),
                row('c', { leaseLockedAt: 5, lastUsed: 1 }),
            ],
            id('a'),
            ROOT,
            { failed: true },
        );
        expect(rows.map((r) => en(r.notice))).toEqual(['Didn’t open', 'Signed out', 'Locked']);
        expect(drawerWorkspaces([row('a')], id('a'), ROOT)[0]!.notice).toBeNull();
    });

    it('never shows the person’s email: the account sheet keeps account things', () => {
        for (const r of drawerWorkspaces([row('a'), row('b')], id('a'), ROOT)) {
            expect(JSON.stringify(r)).not.toContain('ana@example.test');
        }
    });

    it('ends with Add a workspace, Settings and Help, Help the web’s help center', () => {
        expect(DRAWER_FOOTER.map((f) => [en(f.label), f.action.kind])).toEqual([
            ['Add a workspace', 'add-workspace'],
            ['Settings', 'settings'],
            ['Help', 'web'],
        ]);
        expect(DRAWER_FOOTER[1]!.action).toEqual({ kind: 'settings', id: MODULE_IDS.settings });
        expect(DRAWER_FOOTER[2]!.action).toEqual({ kind: 'web', href: '/docs' });
        // The web's Help module opens /docs (packages/client's help module).
        expect(readFileSync(join(src, '../../../packages/client/src/modules/help/module.tsx'), 'utf8')).toContain(
            "opens: { path: '/docs' }",
        );
    });

    it('opens Help in the in-app browser of the open workspace, and hides it with none open', () => {
        const panel = read('screens/drawer-panel.tsx');
        expect(panel).not.toContain('Comes in a later release');
        expect(panel).not.toContain("'placeholder'");
        expect(panel).toContain('const openLink = useOpenLink();');
        expect(panel).toContain('onWeb={(href) => openLink(href, { web: true })}');
        expect(panel).toContain('openId={null} onWeb={null}');
        expect(panel).toContain("row.action.kind !== 'web' || onWeb !== null");
    });
});

describe('a workspace row’s long-press menu (CB-573)', () => {
    it('offers the open workspace’s Settings, and Remove from this device on every row, in red', () => {
        expect(workspaceMenu({ active: true })).toEqual([WORKSPACE_SETTINGS, REMOVE_WORKSPACE]);
        expect(workspaceMenu({ active: false })).toEqual([REMOVE_WORKSPACE]);
        // Reorder workspaces only with two or more (CB-590), before the destructive item.
        expect(workspaceMenu({ active: true }, 3)).toEqual([WORKSPACE_SETTINGS, REORDER_WORKSPACES, REMOVE_WORKSPACE]);
        expect(workspaceMenu({ active: false }, 2)).toEqual([REORDER_WORKSPACES, REMOVE_WORKSPACE]);
        expect(en(REMOVE_WORKSPACE.label)).toBe('Remove from this device');
        const [settings, remove] = nativeMenuItems(said(workspaceMenu({ active: true })), 'ios');
        expect(settings).toMatchObject({ id: 'workspace-settings', title: 'Settings', image: 'gearshape' });
        expect(remove).toMatchObject({ id: 'remove-workspace', attributes: { destructive: true } });
        expect(nativeMenuItems(said([REMOVE_WORKSPACE]), 'android')[0]!.image).toBeUndefined();
    });

    it('always asks first, saying what goes, what stays and the unsent items it loses', () => {
        const none = removeWorkspaceQuestion('Acme', 0);
        expect(none).toMatchObject({ title: says('Remove Acme?'), confirm: says('Remove'), cancel: says('Cancel') });
        expect(en(none.message)).toBe(
            'You’ll be signed out of Acme on this device, and its chats, files and drafts here will be deleted. ' +
                'Your account and the workspace stay as they are; you can add it again anytime.',
        );
        expect(en(removeWorkspaceQuestion('Acme', 1).message)).toMatch(/ 1 unsent item will be deleted too\.$/);
        expect(en(removeWorkspaceQuestion('Acme', 4).message)).toMatch(/ 4 unsent items will be deleted too\.$/);
        // A count that failed is never taken as none.
        expect(en(removeWorkspaceQuestion('Acme', null).message)).toMatch(
            /Anything you haven’t sent yet will be deleted too\.$/,
        );
    });

    it('wraps each row in the system’s long-press menu, its actions the row’s accessibility actions too', () => {
        const panel = read('screens/drawer-panel.tsx');
        expect(panel).toContain('const actions = saidActions(workspaceMenu(row, count), say);');
        expect(panel).toContain('<ActionMenu request={{ title: row.name, actions, onAction }} trigger="longPress">');
        expect(panel).toContain('onLongPress={LONG_PRESS_TO_MENU}');
        expect(panel).toContain('accessibilityActions={accessibilityActionsOf(actions)}');
        expect(panel).toContain('onAccessibilityAction={(event) => onAction(event.nativeEvent.actionName)}');
    });

    it('removes through the sign-out, after a destructive confirm whose default is Cancel', () => {
        expect(read('screens/drawer-panel.tsx')).toContain('void askThenRemoveWorkspace(row.id, row.name, say);');
        const ask = read('screens/remove-workspace.ts');
        expect(ask).toContain('removeWorkspaceQuestion(name, await unsentItems(id))');
        expect(ask).toContain("{ text: say(question.cancel), style: 'cancel', onPress: () => resolve(false) }");
        expect(ask).toContain("{ text: say(question.confirm), style: 'destructive', onPress: () => resolve(true) }");
        expect(ask).toContain('await signOut(id);');
        // Removing another workspace keeps the open one; removing the open one opens the most recent left.
        const signOut = read('platform/sign-out.ts');
        expect(signOut).toContain('const wasActive = (await store().registry.active()) === id;');
        expect(signOut).toContain('if (wasActive || (await store().registry.active()) === null) {');
    });
});

describe('reordering the workspaces (CB-590)', () => {
    it('lists them in the person’s order, the open one where it was put, rows an older build added after', () => {
        const rows = drawerWorkspaces(
            [
                row('a', { lastUsed: 9, position: 2 }),
                row('b', { lastUsed: 1, position: 0 }),
                row('c', { lastUsed: 5, position: 1 }),
                // An older build's rows: after, the open one first, then the most recent.
                row('d', { lastUsed: 3, position: null }),
                row('e', { lastUsed: 2 }),
            ],
            id('e'),
            ROOT,
        );
        expect(rows.map((r) => [r.name, r.active])).toEqual([
            ['Workspace b', false],
            ['Workspace c', false],
            ['Workspace a', false],
            ['Workspace e', true],
            ['Workspace d', false],
        ]);
        // The open one keeps its place.
        const open = drawerWorkspaces(
            [row('a', { position: 0 }), row('b', { position: 1, lastUsed: 99 })],
            id('b'),
            ROOT,
        );
        expect(open.map((r) => r.name)).toEqual(['Workspace a', 'Workspace b']);
    });

    it('moves one row, the others in their order, never past either end', () => {
        const ids = ['a', 'b', 'c', 'd'];
        expect(moveWorkspace(ids, 0, 2)).toEqual(['b', 'c', 'a', 'd']);
        expect(moveWorkspace(ids, 3, 0)).toEqual(['d', 'a', 'b', 'c']);
        expect(moveWorkspace(ids, 1, 1)).toEqual(ids);
        expect(moveWorkspace(ids, 1, 9)).toEqual(['a', 'c', 'd', 'b']);
        expect(moveWorkspace(ids, 2, -3)).toEqual(['c', 'a', 'b', 'd']);
        expect(moveWorkspace([], 0, 1)).toEqual([]);
        expect(ids).toEqual(['a', 'b', 'c', 'd']);
    });

    it('lands a drag on the slot its middle is over, within the list', () => {
        expect(dragSlot(0, 0, 72, 4)).toBe(0);
        expect(dragSlot(0, 35, 72, 4)).toBe(0);
        expect(dragSlot(0, 37, 72, 4)).toBe(1);
        expect(dragSlot(1, 150, 72, 4)).toBe(3);
        expect(dragSlot(1, 900, 72, 4)).toBe(3);
        expect(dragSlot(2, -900, 72, 4)).toBe(0);
        expect(dragSlot(2, 50, 0, 4)).toBe(2);
        expect(dragSlot(0, 50, 72, 0)).toBe(0);
    });

    it('gives a screen reader Move up and Move down, and says each row’s place', () => {
        expect(reorderActions(0, 3)).toEqual([MOVE_DOWN]);
        expect(reorderActions(1, 3)).toEqual([MOVE_UP, MOVE_DOWN]);
        expect(reorderActions(2, 3)).toEqual([MOVE_UP]);
        expect(reorderActions(0, 1)).toEqual([]);
        expect(en(reorderHandleLabel({ name: 'Acme' }))).toBe('Reorder Acme');
        expect(en(reorderRowLabel({ name: 'Acme', host: 'acme.example.test' }, 1, 3))).toBe(
            'Acme, acme.example.test, 2 of 3',
        );
        expect(nativeMenuItems(said([REORDER_WORKSPACES]), 'ios')[0]).toMatchObject({
            id: 'reorder-workspaces',
            title: 'Reorder workspaces',
            image: 'arrow.up.arrow.down',
        });
    });

    it('enters an edit mode from the menu, with Done and handles, and keeps each landing in the registry', () => {
        const panel = read('screens/drawer-panel.tsx');
        expect(panel).toContain('} else if (name === REORDER_WORKSPACES.name) {\n            setReordering(true);');
        expect(panel).toContain('label={say(REORDER_DONE)}');
        expect(panel).toContain('testID="reorder-done"');
        expect(panel).toContain('testID={`reorder-handle-${row.host}`}');
        expect(panel).toContain('reorderWorkspaces(ids)');
        // The list holds still while a row is lifted; closing the drawer ends the edit mode.
        expect(panel).toContain('scrollEnabled={!lifted}');
        expect(panel).toMatch(/if \(!props\.open\) \{\n\s+setReordering\(false\);/);
        expect(read('platform/active-scope.ts')).toContain('return store().registry.setOrder(ids);');
    });

    it('runs the drag on the UI thread: worklets made outside the React Compiler’s reach', () => {
        const panel = read('screens/drawer-panel.tsx');
        expect(panel).not.toContain('runOnJS');
        expect(panel).toContain('onUpdate: callbacks.onUpdate,');
        expect(panel).toContain('useAnimatedReaction(reaction.prepare, reaction.react);');
        const gesture = read('screens/workspace-reorder-gesture.ts');
        expect(gesture).toContain('export function reorderPanCallbacks(input: {');
        for (const callback of ['onActivate', 'onUpdate', 'onDeactivate', 'prepare', 'react']) {
            expect(gesture).toMatch(new RegExp(`${callback}: \\([^)]*\\)[^=]*=> \\{\\n\\s+'worklet';`));
        }
        // Only the order a release lands on goes back to React.
        expect(gesture).toContain('scheduleOnRN(onDrop, order.slice());');
        const rows = read('shell/workspaces.ts');
        for (const name of ['moveWorkspace', 'dragSlot']) {
            expect(rows).toMatch(new RegExp(`export function ${name}\\([^]*?\\{\\n {4}'worklet';`));
        }
    });
});

describe('Remove from this device without the gesture (CB-573)', () => {
    it('is a red row of its own in Settings while a workspace is open, with what it does under it', () => {
        const settings = read('screens/settings.tsx');
        expect(settings).toContain('{open ? <RemoveWorkspaceSection /> : null}');
        expect(settings).toContain('onPress={() => void askThenRemoveWorkspace(scope.workspace.id, name, say)}');
        expect(en(REMOVE_SECTION_TITLE)).toBe('On this device');
        expect(en(removeWorkspaceNote('Acme'))).toBe(
            'Signs you out of Acme on this device and deletes its copy here. Your account and the workspace stay as they are.',
        );
    });
});

describe('the open workspace’s logo kept current (CB-574)', () => {
    it('takes the branding in force from the synced settings as the scope opens and when it changes', () => {
        const summary = read('screens/workspace-summary.tsx');
        expect(summary).toContain('state.settings.branding?.logo');
        expect(summary).toContain('void refreshWorkspaceLogo(scope, logo);');
        expect(summary).toContain('}, [scope, logo]);');
        const binding = read('platform/workspace-logo.ts');
        expect(binding).toContain('registry: store.registry,');
        expect(binding).toContain('hash: sha256BytesHex,');
    });

    it('draws Home’s workspace button from the refreshed logo, not the scope’s snapshot alone', () => {
        const home = read('screens/home-parts.tsx');
        expect(home).not.toContain('workspaceLogoPath(storeRoot(), scope.workspace.id, scope.workspace.logo)');
        expect(home.match(/useWorkspaceLogoPath\(scope\)/g)).toHaveLength(2);
    });
});

describe('the drawer’s motion', () => {
    it('is 85 % of the window, at most 320 points, opened from a 24-point edge', () => {
        expect(drawerWidth(393)).toBe(DRAWER_MAX_WIDTH);
        expect(drawerWidth(320)).toBe(272);
        expect(DRAWER_EDGE).toBe(24);
        expect(drawerHitSlop(false)).toEqual({ left: 0, width: DRAWER_EDGE });
        expect(drawerHitSlop(true)).toBeUndefined();
    });

    it('opens by a swipe only on iOS and only on Home; open, a swipe closes it on both', () => {
        expect(drawerPanEnabled(false, true, 'ios')).toBe(true);
        expect(drawerPanEnabled(false, false, 'ios')).toBe(false);
        // Android's gesture navigation takes the edge as back: the workspace button opens it there.
        expect(drawerPanEnabled(false, true, 'android')).toBe(false);
        expect(drawerPanEnabled(true, false, 'android')).toBe(true);
        expect(drawerPanEnabled(true, false, 'ios')).toBe(true);
    });

    it('follows a drag between closed and open, never past either', () => {
        expect(dragProgress(0, 150, 300)).toBe(0.5);
        expect(dragProgress(1, -75, 300)).toBe(0.75);
        expect(dragProgress(0, -40, 300)).toBe(0);
        expect(dragProgress(1, 90, 300)).toBe(1);
        expect(dragProgress(0.4, 10, 0)).toBe(0);
    });

    it('settles open past halfway, or with a fling the way it moves', () => {
        expect(settlesOpen(0.6, 0, 300)).toBe(true);
        expect(settlesOpen(0.4, 0, 300)).toBe(false);
        expect(settlesOpen(0.2, 2000, 300)).toBe(true);
        expect(settlesOpen(0.8, -2000, 300)).toBe(false);
    });

    it('settles with the platform’s spring from the finger’s speed, at once with Reduce Motion on', () => {
        expect(progressVelocity(600, 300)).toBe(2);
        expect(progressVelocity(600, 0)).toBe(0);
        expect(drawerSettle('ios', false, 2)).toEqual({ ...systemSpring('ios', 'spatial'), velocity: 2 });
        expect(drawerSettle('android', false, -1)).toEqual({ ...systemSpring('android', 'spatial'), velocity: -1 });
        // Reduce Motion: no spring, so no overshoot; it jumps.
        expect(drawerSettle('ios', true, 2)).toBeNull();
        expect(drawerSettle('android', true, 2)).toBeNull();
        const gesture = read('navigation/drawer-gesture.ts');
        expect(gesture).toContain(
            'progress.set(spring === null ? target : withSpring(target, { ...spring, reduceMotion: ReduceMotion.System }));',
        );
        const drawer = read('navigation/shell-drawer.tsx');
        expect(drawer).toContain('useReducedMotion()');
        expect(drawer).toContain('settleDrawer(progress, toOpen, 0, Platform.OS, reduceMotion);');
    });

    it('never draws the panel past open or closed, whatever the spring does', () => {
        expect(shownProgress(1.04)).toBe(1);
        expect(shownProgress(-0.02)).toBe(0);
        expect(shownProgress(0.3)).toBe(0.3);
        const drawer = read('navigation/shell-drawer.tsx');
        expect(drawer).toContain('translateX: (shownProgress(progress.get()) - 1) * width');
        expect(drawer).toContain('opacity: shownProgress(progress.get())');
    });

    it('runs the pan on the UI thread: worklets made outside the React Compiler’s reach', () => {
        const drawer = read('navigation/shell-drawer.tsx');
        expect(drawer).not.toContain('runOnJS');
        expect(drawer).toContain('const callbacks = drawerPanCallbacks({');
        expect(drawer).toContain('onUpdate: callbacks.onUpdate,');
        const gesture = read('navigation/drawer-gesture.ts');
        // A plain function, not a component or a hook, so the compiler never rewrites it.
        expect(gesture).toContain('export function drawerPanCallbacks(pan: DrawerPan) {');
        for (const callback of ['onActivate', 'onUpdate', 'onDeactivate']) {
            expect(gesture).toMatch(new RegExp(`${callback}: \\([^)]*\\) => \\{\\n\\s+'worklet';`));
        }
        // Only the side it settles on goes back to React.
        expect(gesture).toContain('scheduleOnRN(onSettled, toOpen);');
        const math = read('navigation/drawer.ts');
        for (const name of ['dragProgress', 'settlesOpen', 'progressVelocity', 'drawerSettle', 'shownProgress']) {
            expect(math).toMatch(new RegExp(`export function ${name}\\([^]*?\\{\\n {4}'worklet';`));
        }
    });
});

describe('the app wired to the drawer', () => {
    it('holds everything in gesture-handler’s root view', () => {
        const root = read('app.tsx');
        expect(root).toContain("import { GestureHandlerRootView } from 'react-native-gesture-handler';");
        expect(root.indexOf('<GestureHandlerRootView')).toBeLessThan(root.indexOf('<SafeAreaProvider>'));
    });

    it('wraps the native tab navigator, tab bar included, knowing whether Home shows', () => {
        expect(read('navigation/shell-tabs.tsx')).toContain(
            "<ShellDrawer onHome={state.routes[state.index]?.name === 'Home'} navigation={navigation}>",
        );
    });

    it('opens by an edge swipe and by Home’s workspace button, with gesture-handler and reanimated', () => {
        const drawer = read('navigation/shell-drawer.tsx');
        expect(drawer).toContain('usePanGesture({');
        expect(drawer).toContain('enabled: drawerPanEnabled(open, onHome, Platform.OS),');
        expect(drawer).toContain('hitSlop: drawerHitSlop(open),');
        // Closed, only a rightward pan opens it, and a vertical one (a scroll) never does.
        expect(drawer).toContain('activeOffsetX: open ? -10 : 10,');
        expect(drawer).toContain('failOffsetY: [-15, 15],');
        expect(drawer).toContain('<DrawerContext value={controls}>');
        expect(drawer).toContain("from 'react-native-reanimated'");
        const home = read('screens/home-parts.tsx');
        expect(home).toContain('const drawer = useDrawer();');
        expect(home).toContain('onPress={drawer?.open}');
        expect(home).toContain('testID="open-workspaces"');
    });

    it('can be closed from inside its modal view, by its Close button and VoiceOver’s escape', () => {
        const drawer = read('navigation/shell-drawer.tsx');
        expect(drawer).toContain('accessibilityViewIsModal={open}');
        expect(drawer).toContain('onAccessibilityEscape={controls.close}');
        expect(drawer).toContain('onClose={controls.close}');
        const panel = read('screens/drawer-panel.tsx');
        expect(panel).toContain('label={say(CLOSE_DRAWER)}');
        expect(panel).toContain('onPress={props.onClose}');
        expect(panel).toContain('testID="close-drawer"');
    });

    it('switches through the active scope, and the account sheet has no workspace list any more', () => {
        expect(read('screens/drawer-panel.tsx')).toContain('switchTo(row.id)');
        expect(read('screens/drawer-panel.tsx')).toContain('startAdding()');
        const account = read('screens/account.tsx');
        expect(account).not.toMatch(/<Switcher openId=\{scope/);
        // A workspace that didn't open still offers the switcher.
        expect(read('screens/workspace-failed.tsx')).toContain(
            '<Switcher openId={workspaceId} onOpen={retry} failed />',
        );
    });
});
