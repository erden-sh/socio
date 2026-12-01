// The one lock `pnpm preview` takes before changing anything: a kernel
// advisory lock (flock), held by a small helper process for as long as the
// command runs. The kernel drops it when the helper's file descriptor
// closes, which happens when the helper exits, and the helper exits when
// its stdin closes, which happens when the command exits, however it
// exits (kill -9 included). So there is no stale lock to detect, no pid to
// check and nothing to rename.
//
// The helper is Perl, which macOS and Debian-based Linux ship (flock(1)
// isn't on macOS); Python 3's fcntl.flock is the fallback.
import { spawn } from 'node:child_process';

const PERL = `
use strict;
use Fcntl qw(:flock);
$| = 1;
open(my $fh, '>>', $ARGV[0]) or die "open $ARGV[0]: $!\\n";
if (!flock($fh, LOCK_EX | LOCK_NB)) {
    print "busy\\n";
    flock($fh, LOCK_EX) or die "flock: $!\\n";
}
print "locked\\n";
1 while <STDIN>;
`;

const PYTHON = `
import fcntl, os, sys
fd = os.open(sys.argv[1], os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print("busy", flush=True)
    fcntl.flock(fd, fcntl.LOCK_EX)
print("locked", flush=True)
sys.stdin.read()
`;

export const LOCK_HELPERS = [
    ['perl', ['-e', PERL]],
    ['python3', ['-I', '-c', PYTHON]],
];

/**
 * Takes the lock on `file`, waiting at most `timeoutMs` (onWait is called
 * once if it is busy). Resolves with `{ release, lost }`: `release()` gives
 * it back and resolves once the helper is gone; `lost` resolves if the
 * helper dies while the lock is held (the lock is gone then too).
 */
export async function acquireLock(file, { onWait = () => {}, timeoutMs = 60 * 60_000, helpers = LOCK_HELPERS } = {}) {
    let lastError;
    for (const [command, args] of helpers) {
        try {
            return await tryHelper(command, [...args, file], onWait, timeoutMs);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
            lastError = error;
        }
    }
    throw new Error(`Taking the lock needs perl or python3 (${lastError?.message ?? 'neither found'}).`);
}

function tryHelper(command, args, onWait, timeoutMs) {
    return new Promise((resolve, reject) => {
        // Its own process group: a Ctrl-C at the terminal reaches the command,
        // which cleans up while still holding the lock, not the helper.
        const helper = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
        let out = '';
        let err = '';
        let held = false;
        let waited = false;
        const exited = new Promise((done) => helper.once('exit', done));
        const timer = setTimeout(() => {
            helper.kill('SIGKILL');
            reject(
                new Error(
                    `Another preview command held the lock (${args.at(-1)}) for ${Math.round(timeoutMs / 60_000)} minutes.`,
                ),
            );
        }, timeoutMs);
        helper.once('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        helper.stderr.on('data', (chunk) => (err += chunk));
        helper.stdout.on('data', (chunk) => {
            out += chunk;
            if (!waited && /^busy$/m.test(out)) {
                waited = true;
                onWait();
            }
            if (!held && /^locked$/m.test(out)) {
                held = true;
                clearTimeout(timer);
                resolve({
                    release: async () => {
                        helper.stdin.end();
                        await exited;
                    },
                    lost: exited,
                });
            }
        });
        void exited.then((code) => {
            if (!held) {
                clearTimeout(timer);
                reject(new Error(`The lock helper (${command}) exited (${code}) without the lock: ${err.trim()}`));
            }
        });
    });
}
