/**
 * The admin a server CLI acts as (`--as`): the plugin secrets command
 * (socio-148), the intake setup command (socio-172) and the plugins command
 * (socio-185) name one by their Better Auth account email, and each refuses
 * an unknown, deactivated or non-admin account the same way.
 */
import { isAdmin } from '@socio/shared/roles';

import type { BetterAuthProvider } from '../auth/better-auth.js';

/** The active workspace admin with this email (lowercased), or why not. */
export type CliAdmin = { userId: string } | { refused: string };

/** Resolves `--as` over the provider's accounts; no provider (another auth provider) knows nobody. */
export function cliAdmin(provider: Pick<BetterAuthProvider, 'accounts'> | undefined) {
    return (email: string): CliAdmin => {
        const account = provider?.accounts().find((entry) => entry.email.toLowerCase() === email);
        if (!account || !account.userId) {
            return { refused: `No account with the email ${email}.` };
        }
        if (account.deactivated) {
            return { refused: `${email} is deactivated.` };
        }
        if (!isAdmin(account)) {
            return { refused: `${email} is not a workspace admin.` };
        }
        return { userId: account.userId };
    };
}
