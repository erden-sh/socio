import { describe, expect, it, vi } from 'vitest';

// A development client built before setDialogsCovered (socio-179): its SocioDevice module has no
// such method. The cover's subscription must neither throw out of the cover's `set` nor stop the
// subscribers after it, and the missing call is said once.
vi.mock('expo', () => ({ requireNativeModule: () => ({}) }));
// The module's index also exports the protected-data wait, which reads AppState.
vi.mock('react-native', () => ({ AppState: {} }));

const { setDialogsCovered } = await import('../../modules/socio-device');
const { coverDialogsWith } = await import('../../src/platform/cover-dialogs');
const { createCoverState } = await import('../../src/shell/cover-state');

describe('a build without setDialogsCovered', () => {
    it('answers 0 and warns once, never throwing into the cover', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const cover = createCoverState();
        coverDialogsWith(cover);
        const later = vi.fn();
        cover.subscribe(later);

        expect(() => cover.set(true)).not.toThrow();
        expect(later).toHaveBeenCalledTimes(1);
        expect(() => cover.set(false)).not.toThrow();
        expect(later).toHaveBeenCalledTimes(2);
        await expect(setDialogsCovered(true)).resolves.toBe(0);

        await vi.waitFor(() => expect(warn).toHaveBeenCalled());
        const missing = warn.mock.calls.filter(([line]) =>
            String(line).includes('setDialogsCovered is not in this build'),
        );
        expect(missing).toHaveLength(1);
        expect(warn.mock.calls.filter(([line]) => line === '[app-lock] the dialogs were not covered')).toEqual([]);
        warn.mockRestore();
    });
});
