import { createElement as h } from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

// A card's surface (`useCardSurface`, src/ui/grouped.tsx): the grouped cell on a grouped page; on a
// plain page the secondary background in Dark and, in Light, the white cell with a hairline ring (the
// Factory board's L1–L4).

const scheme: { value: 'light' | 'dark' } = { value: 'light' };
vi.mock('react-native', () => ({
    Platform: { OS: 'ios' },
    PlatformColor: (name: string) => `ios:${name}`,
    StyleSheet: { hairlineWidth: 0.33 },
    View: (props: Record<string, unknown>) => h('view', props),
}));
vi.mock('../../src/theme/scheme', () => ({
    useScheme: () => scheme.value,
    useColors: () => ({}),
}));

const { GroupedPage, useCardSurface } = await import('../../src/ui/grouped');

function surfaceOf(grouped: boolean, value: 'light' | 'dark') {
    scheme.value = value;
    let shown: unknown = null;
    const Probe = () => {
        shown = useCardSurface();
        return null;
    };
    act(() => {
        create(grouped ? h(GroupedPage, null, h(Probe)) : h(Probe));
    });
    return shown;
}

describe("a card's surface", () => {
    it('is the grouped cell, with no ring, on a grouped page in both schemes', () => {
        expect(surfaceOf(true, 'light')).toEqual({ backgroundColor: 'ios:secondarySystemGroupedBackground' });
        expect(surfaceOf(true, 'dark')).toEqual({ backgroundColor: 'ios:secondarySystemGroupedBackground' });
    });

    it('is the white cell with a hairline ring on a plain page in Light', () => {
        expect(surfaceOf(false, 'light')).toEqual({
            backgroundColor: 'ios:secondarySystemGroupedBackground',
            borderWidth: 0.33,
            borderColor: 'ios:separator',
        });
    });

    it('is the secondary background on a plain page in Dark', () => {
        expect(surfaceOf(false, 'dark')).toEqual({ backgroundColor: 'ios:secondarySystemBackground' });
    });
});
