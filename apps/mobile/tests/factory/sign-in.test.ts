import { createElement as h, type ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// The gate's web view after the OS ends its renderer (Android's onRenderProcessGone, iOS's
// content process termination): the gate mounts a new instance, never reloads the dead one.

const web = vi.hoisted(() => ({
    mounts: 0,
    unmounts: 0,
    props: [] as Array<Record<string, unknown>>,
}));

vi.mock('react-native', () => ({
    View: (props: Record<string, unknown>): ReactNode => h('View', props),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock('react-native-webview', async () => {
    const react = await import('react');
    return {
        default: (props: Record<string, unknown>): ReactNode => {
            web.props.push(props);
            react.useEffect(() => {
                web.mounts += 1;
                return () => {
                    web.unmounts += 1;
                };
            }, []);
            return null;
        },
    };
});
vi.mock('../../src/ui', () => ({
    Banner: () => null,
    Button: () => null,
    Field: () => null,
    Text: () => null,
}));
vi.mock('../../src/factory/connection', () => ({
    ConnectionProvider: (props: { children: ReactNode }) => props.children,
}));

const { FactoryGate } = await import('../../src/factory/sign-in');

describe('the gate web view', () => {
    it('replaces the web view when its renderer is gone', () => {
        let tree: ReturnType<typeof create>;
        act(() => {
            tree = create(h(FactoryGate, { children: null }));
        });
        expect(web.mounts).toBe(1);
        const latest = () => web.props[web.props.length - 1] as Record<string, () => void>;
        act(() => latest().onRenderProcessGone());
        expect(web.mounts).toBe(2);
        expect(web.unmounts).toBe(1);
        act(() => latest().onContentProcessDidTerminate());
        expect(web.mounts).toBe(3);
        expect(web.unmounts).toBe(2);
        act(() => tree.unmount());
    });
});
