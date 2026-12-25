import { createElement as h, type ReactNode } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// Deny and Approve with their reason: the reason typed for one decision never goes with the other
// (Sol r1 on #458: Deny, a reason, Back, Approve sent allow with the denial's reason).

vi.mock('react-native', () => ({ View: ({ children }: { children: ReactNode }) => h('view', null, children) }));
vi.mock('../../src/factory/phone-ui', () => ({
    FactoryButton: (props: { label: string; disabled?: boolean; onPress: () => void; testID?: string }) =>
        h('button', props),
    FactoryField: (props: { value: string; onChangeText: (text: string) => void; testID?: string }) =>
        h('field', props),
}));

const { DecideButtons } = await import('../../src/factory/decide-buttons');

function render(busy = false, start: 'allow' | null = null, canApprove = true) {
    const onDecide = vi.fn();
    let tree!: ReactTestRenderer;
    act(() => {
        tree = create(h(DecideButtons, { busy, canApprove, onDecide, start, testID: 'd' }));
    });
    const button = (label: string) => tree.root.findByProps({ label });
    const press = (label: string) => act(() => button(label).props.onPress());
    const type = (text: string) => act(() => tree.root.findByProps({ testID: 'd-reason' }).props.onChangeText(text));
    return { tree, onDecide, button, press, type };
}

describe('Deny and Approve', () => {
    it('asks why, then sends the decision with the trimmed reason', () => {
        const view = render();
        view.press('Deny');
        expect(view.button('Deny').props.disabled).toBe(true);
        view.type('  This command is unsafe ');
        view.press('Deny');
        expect(view.onDecide).toHaveBeenCalledWith('deny', 'This command is unsafe');
    });

    it('drops the reason on Back, so the other decision starts empty', () => {
        const view = render();
        view.press('Deny');
        view.type('This command is unsafe');
        view.press('Back');
        view.press('Approve');
        expect(view.tree.root.findByProps({ testID: 'd-reason' }).props.value).toBe('');
        // Confirm stays off until a reason for this decision is typed.
        expect(view.button('Approve').props.disabled).toBe(true);
    });

    it('keeps the reason after a send, so a refused decision is tried again without retyping', () => {
        const view = render();
        view.press('Approve');
        view.type('Checked the diff');
        view.press('Approve');
        expect(view.onDecide).toHaveBeenCalledWith('allow', 'Checked the diff');
        expect(view.tree.root.findByProps({ testID: 'd-reason' }).props.value).toBe('Checked the diff');
    });

    it("starts at Approve's reason when opened from a card's Approve, and Back returns to both (board I1)", () => {
        const view = render(false, 'allow');
        expect(view.button('Approve').props.disabled).toBe(true);
        view.press('Back');
        expect(view.button('Deny').props.disabled).toBe(false);
        expect(view.onDecide).not.toHaveBeenCalled();
    });

    it('keeps Approve off at its reason until the whole request has loaded', () => {
        const view = render(false, 'allow', false);
        view.type('Checked the diff');
        expect(view.button('Approve').props.disabled).toBe(true);
    });
});
