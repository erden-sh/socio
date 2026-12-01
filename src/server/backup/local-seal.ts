/**
 * Local backups sealed under the data key: what `BACKUP_DIR` holds is in
 * the off-site copy's format (`SecretBox(keys, 'backups')`, AAD
 * BACKUP_CONTEXT), so a copy of the volume, or a process that can read
 * it but not the key, sees ciphertext. Readers open sealed and plaintext
 * copies alike: backups taken before sealing still list and restore.
 */
import { createHash } from 'node:crypto';
import {
    chmodSync,
    closeSync,
    copyFileSync,
    createReadStream,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readSync,
    renameSync,
    rmSync,
    statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import { filesUnder, SEALED_SUFFIX, type BackupSealer } from '@socio/data/backup';
import { openFile, sealFile, sealFileSync } from '@socio/foundation/keys/sealed-files';
import { SecretBox, type DataKeyring } from '@socio/foundation/keys/secret-box';

import { BACKUP_CONTEXT } from './backup-offsite.js';

/** BACKUP_LOCAL_KEEP's default: the runs kept on the backup volume (BACKUP_KEEP stays off-site's). */
export const DEFAULT_LOCAL_KEEP = 3;
/** The seal-local command's scratch directory in BACKUP_DIR (a leftover after a crash). */
export const SEAL_SCRATCH = '.seal-local';

const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');
const SEALED_MAGIC = [Buffer.from('CBF1', 'ascii'), Buffer.from('CBF2', 'ascii')];
const DATABASE = /^company-brain-\d{8}-\d{6}(?:-\d+)?\.sqlite$/;
const USERDATA = /^userdata-\d{8}-\d{6}(?:-\d+)?$/;
const DATASET = /^[^/]+\/datasets\/[^/]+\.sqlite$/;

/**
 * BACKUP_LOCAL_KEEP (runs kept on the backup volume, 3 by default) and
 * BACKUP_LOCAL_SEAL (on by default with a data key; `false` keeps writing
 * plaintext, `true` without a data key stops startup).
 */
export function localBackupFromEnv(env: Record<string, string | undefined>, options: { dataKey: boolean }) {
    const localKeep = Number(env.BACKUP_LOCAL_KEEP?.trim() || DEFAULT_LOCAL_KEEP);
    if (!Number.isInteger(localKeep) || localKeep < 1) {
        throw new Error('BACKUP_LOCAL_KEEP must be a positive integer.');
    }
    const seal = env.BACKUP_LOCAL_SEAL?.trim().toLowerCase();
    if (seal && seal !== 'true' && seal !== 'false') {
        throw new Error('BACKUP_LOCAL_SEAL must be true or false.');
    }
    if (seal === 'true' && !options.dataKey) {
        throw new Error('BACKUP_LOCAL_SEAL needs DATA_ENCRYPTION_KEY: local backups are sealed with it.');
    }
    return { localKeep, sealLocal: options.dataKey && seal !== 'false' };
}

/** Seals local backup copies under the current data key, as the off-site copy does. */
export function localSealer(keys: DataKeyring): BackupSealer {
    if (!keys.current) {
        throw new Error('Sealing local backups needs DATA_ENCRYPTION_KEY.');
    }
    const box = new SecretBox(keys, 'backups');
    return {
        seal: async (input, output) => {
            await sealFile(box, input, output, BACKUP_CONTEXT);
        },
        sealSync: (input, output) => {
            sealFileSync(box, input, output, BACKUP_CONTEXT);
        },
    };
}

/** A file's first bytes. */
function headOf(path: string, length = 32) {
    const head = Buffer.alloc(length);
    const fd = openSync(path, 'r');
    try {
        return head.subarray(0, readSync(fd, head, 0, length, 0));
    } finally {
        closeSync(fd);
    }
}

/** What a backup file is, by its first bytes. */
export function backupFileKind(path: string): 'sealed' | 'sqlite' | 'other' {
    const head = headOf(path);
    if (SEALED_MAGIC.some((magic) => head.subarray(0, 4).equals(magic))) {
        return 'sealed';
    }
    return head.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER) ? 'sqlite' : 'other';
}

/** The data key id a sealed file names, `legacy`, or undefined: safe to show. */
function sealedKeyOf(path: string) {
    const head = headOf(path);
    if (head.subarray(0, 4).equals(SEALED_MAGIC[0]!)) {
        return 'legacy';
    }
    return head.subarray(0, 4).equals(SEALED_MAGIC[1]!) ? head.subarray(4, 12).toString('hex') : undefined;
}

/**
 * Opens a sealed backup file with the data keys, with an error that says
 * what is wrong: no key, a key that isn't this one, or damage.
 */
async function openSealed(keys: DataKeyring | undefined, input: string, output: string) {
    if (!keys?.current) {
        throw new Error('This backup is sealed: set DATA_ENCRYPTION_KEY (or the key it was sealed under) to open it.');
    }
    const box = new SecretBox(keys, 'backups');
    const key = sealedKeyOf(input);
    if (key && box.state(key) === 'unknown') {
        throw new Error(
            `This backup is sealed under data key ${key}, which isn't DATA_ENCRYPTION_KEY or DATA_ENCRYPTION_KEY_PREVIOUS: set that key to open it.`,
        );
    }
    try {
        await openFile(box, input, output, BACKUP_CONTEXT);
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code) {
            throw error;
        }
        throw new Error('This backup couldn’t be opened: it is damaged, or isn’t a backup sealed by Socio.');
    }
}

/**
 * A local backup, ready to restore (`backup-cli open`): a database copy
 * (`company-brain-….sqlite.sealed`, or a plaintext one from before
 * sealing) into the file `output`, or a `userdata-…` directory into the
 * directory `output`, its sealed datasets opened and everything else
 * copied as stored. Also opens a sealed file of the off-site copy.
 * `output` must not exist. Returns what it did.
 */
export async function openLocalBackup(
    keys: DataKeyring | undefined,
    input: string,
    output: string,
): Promise<{ kind: 'file' | 'directory'; opened: number; copied: number }> {
    if (existsSync(output)) {
        throw new Error('The output already exists: name a new file or directory.');
    }
    if (statSync(input).isDirectory()) {
        let opened = 0;
        let copied = 0;
        const partial = `${output}.partial`;
        rmSync(partial, { recursive: true, force: true });
        mkdirSync(partial, { recursive: true, mode: 0o700 });
        try {
            for (const file of filesUnder(input)) {
                const from = join(input, ...file.split('/'));
                // The name says sealed, so it must open: a damaged header fails, never copies as it is.
                const sealedDataset = file.endsWith(`.sqlite${SEALED_SUFFIX}`);
                const to = join(partial, ...(sealedDataset ? file.slice(0, -SEALED_SUFFIX.length) : file).split('/'));
                mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
                if (sealedDataset) {
                    await openSealed(keys, from, to);
                    opened++;
                } else {
                    copyFileSync(from, to);
                    chmodSync(to, 0o600);
                    copied++;
                }
            }
            renameSync(partial, output);
        } catch (error) {
            rmSync(partial, { recursive: true, force: true });
            throw error;
        }
        return { kind: 'directory', opened, copied };
    }
    const kind = backupFileKind(input);
    // A `.sealed` name must open, whatever its first bytes say.
    if (kind === 'sealed' || input.endsWith(SEALED_SUFFIX)) {
        await openSealed(keys, input, output);
        return { kind: 'file', opened: 1, copied: 0 };
    }
    if (kind === 'sqlite') {
        // Taken before local backups were sealed: copied as it is.
        const partial = `${output}.partial`;
        copyFileSync(input, partial);
        chmodSync(partial, 0o600);
        renameSync(partial, output);
        return { kind: 'file', opened: 0, copied: 1 };
    }
    throw new Error('This isn’t a backup: neither a sealed file nor a SQLite database.');
}

/** A file's SHA-256, streamed. */
async function sha256(path: string) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) {
        hash.update(chunk as Buffer);
    }
    return hash.digest('hex');
}

export interface SealLocalResult {
    /** Plaintext copies found: database copies and datasets in `userdata-…` runs. */
    found: string[];
    /** Sealed, checked and their plaintext removed (with `apply`). */
    sealed: string[];
    /** Not sealed: the check failed, so the plaintext stays. With reasons that name no path. */
    failed: Array<{ file: string; reason: string }>;
}

/**
 * The one-time step that seals the plaintext local backups taken before
 * sealing (`backup-cli seal-local --apply`): every `company-brain-….sqlite`
 * in BACKUP_DIR and every dataset copy in its `userdata-…` runs. Each is
 * sealed beside itself, opened again into scratch and compared byte for
 * byte (SHA-256) with the plaintext; only then does the sealed file take
 * its name and the plaintext go. A file that fails the check keeps its
 * plaintext and is reported. Without `apply`, it only lists what it would
 * seal. Run it under the backup lock (`lock`), so no backup runs meanwhile.
 */
export async function sealLocalBackups(options: {
    directory: string;
    keys: DataKeyring;
    apply: boolean;
    /** Opens a sealed file into `output` for the check: `openFile` by default. Tests replace it. */
    openForCheck?: (input: string, output: string) => Promise<void>;
    log?: (line: string) => void;
}): Promise<SealLocalResult> {
    const { directory, apply } = options;
    const result: SealLocalResult = { found: [], sealed: [], failed: [] };
    if (!existsSync(directory)) {
        return result;
    }
    for (const name of readdirSync(directory).sort()) {
        const path = join(directory, name);
        if (DATABASE.test(name) && statSync(path).isFile()) {
            result.found.push(name);
        } else if (USERDATA.test(name) && statSync(path).isDirectory()) {
            for (const file of filesUnder(path).filter((f) => DATASET.test(f))) {
                result.found.push(`${name}/${file}`);
            }
        }
    }
    if (!apply || !result.found.length) {
        return result;
    }
    const sealer = localSealer(options.keys);
    const box = new SecretBox(options.keys, 'backups');
    const openForCheck =
        options.openForCheck ?? ((input: string, output: string) => openFile(box, input, output, BACKUP_CONTEXT));
    const scratch = join(directory, SEAL_SCRATCH);
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { mode: 0o700 });
    try {
        for (const file of result.found) {
            const plain = join(directory, ...file.split('/'));
            const sealed = `${plain}${SEALED_SUFFIX}`;
            const sealing = `${sealed}.partial`;
            const check = join(scratch, 'check');
            try {
                if (backupFileKind(plain) !== 'sqlite') {
                    throw new Error('It isn’t a SQLite database.');
                }
                if (existsSync(sealed)) {
                    throw new Error('A sealed copy of it already exists.');
                }
                rmSync(sealing, { force: true });
                await sealer.seal(plain, sealing);
                rmSync(check, { force: true });
                await openForCheck(sealing, check);
                if ((await sha256(check)) !== (await sha256(plain))) {
                    throw new Error('The sealed copy didn’t open to the same bytes.');
                }
                renameSync(sealing, sealed);
                rmSync(plain);
                result.sealed.push(file);
                options.log?.(`Sealed ${file}.`);
            } catch (error) {
                rmSync(sealing, { force: true });
                const reason =
                    error instanceof Error
                        ? error.message.replace(/(\/[^\s'"]+)+/g, '…').slice(0, 200)
                        : 'unknown error';
                result.failed.push({ file, reason });
                options.log?.(`Kept ${file} as it is: ${reason}`);
            } finally {
                rmSync(check, { force: true });
            }
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
    return result;
}
