// A plugin's identity rotated from the server's shell (socio-185), run in the
// container as node dist/server/server/plugins/plugins-cli.js …:
//   rotate-identity --as ADMIN_EMAIL (--plugin ID | --all) [--dry-run]
// Each rotation is the one the plugin page's Rotate identity makes for that
// admin, audited as theirs `with cli` (composition/plugins-cli.ts): the
// plugin's service is provisioned again with a new identity, so it gets keys
// derived from the apps runtime's current token. Run it right after rotating
// APPS_RUNTIME_TOKEN. It prints plugin ids and identity versions only, never
// a token, proof or key. Exit codes: 0 done, 1 refused or a rotation failed,
// 2 usage. Uses the same environment as the server (DATABASE_PATH,
// APPS_RUNTIME_URL, APPS_RUNTIME_TOKEN, APPS_HOST, APP_ORIGIN,
// PLUGIN_CATALOGS, SESSION_SECRET, DATA_ENCRYPTION_KEY, AUTH_PROVIDER, …).
import '@socio/foundation/no-vendor-telemetry';
import '@socio/foundation/keys/load-secret-files';
import { pluginsCli } from '../composition/plugins-cli.js';

pluginsCli(process.argv.slice(2), process.env, {
    print: (line) => console.log(line),
    fail: (line) => console.error(line),
}).then(
    (code) => {
        process.exitCode = code;
    },
    (error: unknown) => {
        console.error(error instanceof Error ? error.message : 'Failed.');
        process.exitCode = 1;
    },
);
