// A company dataset, one table and an intake token, made from the server's
// shell (socio-172), run in the container as
// node dist/server/server/dataspace/intake-cli.js …:
//   setup-intake --as ADMIN_EMAIL [--spec FILE] [--dry-run] [--rotate] < spec.json
// The spec is JSON on stdin or in --spec's file. The token's value is the
// one thing written to stdout (pipe it into a secret store); the plan, the
// outcome and any refusal go to stderr. The changes are the ones the data
// API and Settings → Data API make for that admin, audited as theirs
// `with cli` (composition/intake-cli.ts). Exit codes: 0 done, 1 refused,
// 2 usage. Uses the same environment as the server (DATABASE_PATH,
// USER_DATA_DIR, SESSION_SECRET, DATA_ENCRYPTION_KEY, AUTH_PROVIDER, …).
import '@socio/foundation/no-vendor-telemetry';
import '@socio/foundation/keys/load-secret-files';
import { intakeCli } from '../composition/intake-cli.js';

import { INTAKE_SPEC_MAX_BYTES, IntakeCliExit } from './intake-setup.js';

// stdout carries the token alone: anything else the server's code logs goes to stderr.
const stdout = (line: string) => process.stdout.write(`${line}\n`);
console.log = console.error;
console.info = console.error;
console.debug = console.error;

/** Everything on stdin as UTF-8 text; refused from a terminal, or past the size a spec may have. */
async function readStdin(): Promise<string> {
    if (process.stdin.isTTY) {
        throw new IntakeCliExit('Send the spec on stdin (… < spec.json) or name it with --spec.', 1);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of process.stdin) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buffer.length;
        if (size > INTAKE_SPEC_MAX_BYTES) {
            throw new IntakeCliExit(`A spec is at most ${INTAKE_SPEC_MAX_BYTES / 1024} KiB.`, 1);
        }
        chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
}

intakeCli(process.argv.slice(2), process.env, {
    readStdin,
    print: stdout,
    note: (line) => console.error(line),
}).then(
    (code) => {
        process.exitCode = code;
    },
    (error: unknown) => {
        console.error(error instanceof Error ? error.message : 'Failed.');
        process.exitCode = 1;
    },
);
