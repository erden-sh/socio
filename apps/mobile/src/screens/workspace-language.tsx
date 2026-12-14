import { useEffect } from 'react';

import { useCollections, useHasWorkspaceScope, useLiveQuery } from '../live';
import { appLocale } from '../platform/locale';
import { shellQuery, shellRows } from '../shell/queries';

// The open workspace's saved language (`preferences.locale` in its shell
// row, the web's Settings › Language) handed to the app's language
// (src/i18n/app-locale.ts): it wins over the device's. With no workspace open
// (Add workspace, the lock) there is none: the language a preference last
// chose on this device shows, else the device's. Draws nothing.

export function WorkspaceLanguage() {
    return useHasWorkspaceScope() ? <Preference /> : <NoPreference />;
}

function Preference() {
    const { data: shell } = useLiveQuery({ query: shellQuery(useCollections()) });
    const { workspace } = shellRows(shell);
    // Unknown until the workspace row is in: the language kept from the last launch stands meanwhile.
    const known = workspace !== null;
    const locale = workspace?.preferences?.locale ?? null;
    useEffect(() => {
        if (known) {
            appLocale.setPreference(typeof locale === 'string' ? locale : null);
        }
    }, [known, locale]);
    return null;
}

function NoPreference() {
    useEffect(() => {
        appLocale.setNoWorkspace();
    }, []);
    return null;
}
