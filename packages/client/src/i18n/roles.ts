import { useTranslation } from '@socio/i18n/react';
import { normalizeRole } from '@socio/shared/roles';
import type { Role } from '@socio/shared/types';

const ROLE_KEYS = {
    admin: 'roles:admin',
    member: 'roles:member',
} as const satisfies Record<Role, string>;

/**
 * A role as people read it ("Admin", "Member"), from the `roles`
 * namespace: inlined by the pages that show roles on the server (Settings ›
 * Account and People, the sign-in screen), loaded on demand by the
 * sidebar's account menu. A retired `operator` reads as an admin.
 */
export function useRoleLabel() {
    const { t } = useTranslation(['roles']);
    return (role: Role) => t(ROLE_KEYS[normalizeRole(role)]);
}
