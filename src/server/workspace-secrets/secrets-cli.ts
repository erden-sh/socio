// A plugin's own Socio Secrets, set from the server's shell (socio-148), run
// in the container as node dist/server/server/workspace-secrets/secrets-cli.js …:
//   set-plugin-secret --plugin ID --name NAME --as ADMIN_EMAIL < value-file
//   list-plugin-secrets --plugin ID
// The value comes only from stdin, less one trailing newline; it is never
// printed. The change is the one Settings → Secrets makes for that admin,
// audited as theirs `with cli` (composition/secrets-cli.ts). Exit codes:
// 0 done, 1 refused, 2 usage. Uses the same environment as the server
// (DATABASE_PATH, SESSION_SECRET, DATA_ENCRYPTION_KEY, AUTH_PROVIDER, …).
import '@socio/foundation/no-vendor-telemetry';
import '@socio/foundation/keys/load-secret-files';
import { SECRET_VALUE_MAX_BYTES } from '@socio/shared/workspace-secrets';

import { secretsCli } from '../composition/secrets-cli.js';

import { SecretsCliExit } from './cli.js';

/** Everything on stdin as UTF-8 text; refused from a terminal, or past the size a value may have. */
async function readStdin(): Promise<string> {
    if (process.stdin.isTTY) {
        throw new SecretsCliExit('Send the value on stdin (… < value-file), not from the terminal.', 1);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buffer.length;
        // The largest value, and a trailing CRLF.
        if (size > SECRET_VALUE_MAX_BYTES + 2) {
            throw new SecretsCliExit(`A value is at most ${SECRET_VALUE_MAX_BYTES / 1024} KiB.`, 1);
        }
        chunks.push(buffer);
    }
    try {
        // Byte for byte: a leading U+FEFF is part of the value, not a mark to drop.
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    } catch {
        throw new SecretsCliExit('The value is not UTF-8 text.', 1);
    }
}

secretsCli(process.argv.slice(2), process.env, {
    readStdin,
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
