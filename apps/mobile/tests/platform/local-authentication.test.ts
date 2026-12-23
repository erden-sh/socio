import { describe, expect, it, vi } from 'vitest';

import { createLocalAuthentication, type LocalAuthenticationModule } from '../../src/platform/local-authentication';

// The app lock's binding on expo-local-authentication, against a fake module:
// what it asks the phone, the prompt's options (the passcode allowed, the
// system's own Cancel and Use Passcode), and every answer read as an outcome,
// a throw included.

function fakeModule(level: number, types: number[], answer: () => Promise<unknown>) {
    const module: LocalAuthenticationModule = {
        getEnrolledLevelAsync: vi.fn(async () => level),
        supportedAuthenticationTypesAsync: vi.fn(async () => types),
        authenticateAsync: vi.fn(answer as LocalAuthenticationModule['authenticateAsync']),
    };
    return module;
}

describe('the local authentication binding', () => {
    it('reads the method from the enrolled level and the hardware', async () => {
        expect(
            await createLocalAuthentication(
                fakeModule(3, [2], async () => ({})),
                'ios',
            ).method(),
        ).toBe('face-id');
        expect(
            await createLocalAuthentication(
                fakeModule(1, [1], async () => ({})),
                'android',
            ).method(),
        ).toBe('passcode');
        expect(
            await createLocalAuthentication(
                fakeModule(0, [], async () => ({})),
                'android',
            ).method(),
        ).toBe('none');
    });

    it('asks with the prompt, the passcode allowed and weak biometrics in, and nothing else', async () => {
        const module = fakeModule(3, [1], async () => ({ success: true }));
        expect(await createLocalAuthentication(module, 'android').authenticate('Unlock Socio')).toBe('unlocked');
        expect(module.authenticateAsync).toHaveBeenCalledWith({
            promptMessage: 'Unlock Socio',
            disableDeviceFallback: false,
            biometricsSecurityLevel: 'weak',
        });
    });

    it('reads a refusal by its error, and a throw as a failure', async () => {
        const answers = [
            { success: false, error: 'user_cancel' },
            { success: false, error: 'passcode_not_set' },
            { success: false, error: 'lockout' },
        ];
        const module = fakeModule(3, [2], async () => answers.shift());
        const auth = createLocalAuthentication(module, 'ios');
        expect(await auth.authenticate('x')).toBe('canceled');
        expect(await auth.authenticate('x')).toBe('unavailable');
        expect(await auth.authenticate('x')).toBe('failed');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const throwing = createLocalAuthentication(
            fakeModule(3, [2], async () => {
                throw new Error('MissingActivity');
            }),
            'android',
        );
        expect(await throwing.authenticate('x')).toBe('failed');
        warn.mockRestore();
    });
});
