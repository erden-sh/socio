import { createElement as h, type ReactNode } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// A squircle's fill: one color as the path's fill, or a gradient (the Factory bar's workspace tile, board
// `.ws-logo`) drawn from the top left toward the bottom right.

vi.mock('react-native', () => ({ View: (props: Record<string, unknown>): ReactNode => h('View', props) }));
vi.mock('react-native-svg', () => {
    const host =
        (name: string) =>
        (props: Record<string, unknown>): ReactNode =>
            h(name, props);
    return {
        default: host('Svg'),
        ClipPath: host('ClipPath'),
        Defs: host('Defs'),
        Image: host('SvgImage'),
        LinearGradient: host('LinearGradient'),
        Path: host('Path'),
        Stop: host('Stop'),
    };
});

const { Squircle } = await import('../../src/ui/squircle');

function render(color: Parameters<typeof Squircle>[0]['color']) {
    let tree!: ReturnType<typeof create>;
    act(() => {
        tree = create(h(Squircle, { size: 28, color }));
    });
    return tree.root;
}

describe("a squircle's fill", () => {
    it('fills the path with one color and draws no gradient', () => {
        const root = render('#123456');
        expect(root.findByType('Path' as never).props.fill).toBe('#123456');
        expect(root.findAllByType('LinearGradient' as never)).toEqual([]);
    });

    it('fills the path with a gradient from the top left, its two stops in order', () => {
        const root = render({ from: '#4f9d90', to: '#2b6b62' });
        const gradient = root.findByType('LinearGradient' as never);
        expect(root.findByType('Path' as never).props.fill).toBe(`url(#${gradient.props.id as string})`);
        expect(Number(gradient.props.x1)).toBeLessThan(Number(gradient.props.x2));
        expect(Number(gradient.props.y1)).toBeLessThan(Number(gradient.props.y2));
        expect(root.findAllByType('Stop' as never).map((stop) => stop.props.stopColor)).toEqual(['#4f9d90', '#2b6b62']);
    });
});
