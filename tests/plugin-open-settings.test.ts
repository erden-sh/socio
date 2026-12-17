import { expect, it } from 'vitest';

import { PLUGIN_SETTINGS_PATHS, parsePluginToHost } from '@socio/shared/plugins/plugins';

// `open-settings`: a plugin page asks the workspace to show one of its own
// settings pages in the same tab. Only a fixed list of workspace-relative
// paths; the host still checks the person may open the page.

const ask = (path: unknown, extra: Record<string, unknown> = {}) =>
    parsePluginToHost({ v: 1, source: 'socio-plugin', type: 'open-settings', path, ...extra });

it('takes exactly the listed settings pages', () => {
    expect(PLUGIN_SETTINGS_PATHS).toEqual(['/settings/coding', '/settings/inference', '/settings/operator']);
    for (const path of PLUGIN_SETTINGS_PATHS) {
        expect(ask(path)).toEqual({ v: 1, source: 'socio-plugin', type: 'open-settings', path });
    }
});

it('refuses any other path: another page, a variant of a listed one, another host, or not a string', () => {
    for (const path of [
        '/settings/access',
        '/settings/people',
        '/settings',
        '/settings/coding/',
        '/settings/coding?tab=models',
        '/settings/coding#models',
        '/settings/CODING',
        '/settings/./coding',
        '/settings/x/../coding',
        '/settings/%63oding',
        'settings/coding',
        '//evil.example/settings/coding',
        'https://evil.example/settings/coding',
        'javascript:alert(1)',
        ' /settings/coding',
        '',
        42,
        null,
        undefined,
        ['/settings/coding'],
    ]) {
        expect(ask(path), String(path)).toBeUndefined();
    }
});

it('refuses a message with extra fields, another version or another source', () => {
    expect(ask('/settings/coding', { replace: true })).toBeUndefined();
    expect(
        parsePluginToHost({ v: 2, source: 'socio-plugin', type: 'open-settings', path: '/settings/coding' }),
    ).toBeUndefined();
    expect(
        parsePluginToHost({ v: 1, source: 'socio-host', type: 'open-settings', path: '/settings/coding' }),
    ).toBeUndefined();
});
