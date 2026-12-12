import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { factoryWayOut } from '../../src/factory/tabs';

// The error boundary the Factory app gives every screen (Sol on #241): Socio's way out leads to Add
// workspace, a route the Factory app doesn't have, so a factory screen offers Go back only when its stack
// can go back. Rendered with React Native's views and the app's primitives stood in for by host elements.

const gate = vi.hoisted(() => ({ reads: 0 }));

vi.mock('../../src/ui', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props, props.children as ReactNode);
    return { Screen: host('Screen'), Text: host('Text'), Button: host('Button') };
});
vi.mock('../../src/navigation/root-gate', () => ({
    useRootGate: () => {
        gate.reads += 1;
        return { kind: 'add-workspace' };
    },
}));
vi.mock('../../src/navigation/routes', () => ({ wayOut: () => 'AddWorkspace' }));
vi.mock('@react-navigation/native', () => ({
    StackActions: { replace: (name: string) => ({ type: 'REPLACE', payload: { name } }) },
}));

const { ScreenBoundary } = await import('../../src/navigation/screen-boundary');

function Broken(): ReactNode {
    throw new Error('drawing failed');
}

function render(route: string, canGoBack: boolean, factory: boolean) {
    const navigation = { canGoBack: () => canGoBack, goBack: vi.fn(), dispatch: vi.fn() };
    let tree: ReactTestRenderer | undefined;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => {
        tree = create(
            h(
                ScreenBoundary as unknown as (props: Record<string, unknown>) => ReactNode,
                {
                    route: { name: route },
                    navigation,
                    ...(factory ? { findWayOut: factoryWayOut, appName: 'Factory' } : {}),
                },
                h(Broken),
            ),
        );
    });
    quiet.mockRestore();
    const buttons = tree!.root.findAll((node) => (node.type as unknown) === 'Button');
    const texts = tree!.root
        .findAll((node) => (node.type as unknown) === 'Text')
        .map((node) => String(node.props.children));
    return { navigation, buttons, texts };
}

describe('a factory screen that fails to draw', () => {
    it('on the first tab, with no way back, offers Try again and no Go back', () => {
        const { buttons, texts } = render('WaitingRoot', false, true);
        expect(buttons.map((button) => button.props.testID)).toEqual(['screen-error-retry']);
        expect(texts.join(' ')).toContain('restart Factory');
        expect(texts.join(' ')).not.toContain('Socio');
    });

    it('in a pushed screen goes back, never to a route the Factory app lacks', () => {
        const { buttons, navigation } = render('Chat', true, true);
        const back = buttons.find((button) => button.props.testID === 'screen-error-back');
        expect(back).toBeDefined();
        act(() => (back!.props.onPress as () => void)());
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
        expect(navigation.dispatch).not.toHaveBeenCalled();
    });

    it("keeps Socio's own way out when no rule is given", () => {
        const { buttons, navigation } = render('Home', false, false);
        const back = buttons.find((button) => button.props.testID === 'screen-error-back');
        expect(back).toBeDefined();
        act(() => (back!.props.onPress as () => void)());
        expect(navigation.dispatch).toHaveBeenCalledWith({ type: 'REPLACE', payload: { name: 'AddWorkspace' } });
    });

    it('every factory navigator gives its boundary the factory rule', () => {
        const dir = join(import.meta.dirname, '../../src/factory');
        for (const file of ['app.tsx', 'tabs-navigator.tsx']) {
            const source = readFileSync(join(dir, file), 'utf8');
            const uses = source.match(/<ScreenBoundary\b[^>]*\/>/g) ?? [];
            expect(uses.length, file).toBeGreaterThan(0);
            for (const use of uses) {
                expect(use, file).toContain('findWayOut={factoryWayOut}');
            }
        }
    });
});
