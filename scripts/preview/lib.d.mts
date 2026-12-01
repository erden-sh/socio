export type UpTarget = { pr: number } | { ref: string } | { local: true };
export type Parsed =
    | { command: 'up'; target: UpTarget; options: Record<string, string | true> }
    | { command: 'update' | 'reset' | 'down' | 'logs'; target: string; options: Record<string, string | true> }
    | { command: 'ls' | 'prune' | 'help'; target: undefined; options: Record<string, string | true> };

export interface PreviewRecord {
    name: string;
    ref: string;
    sha: string;
    port: number;
    url: string;
    created: string;
    pr: number | null;
    /** The PR's GitHub repository (`owner/name`), for PR previews from a GitHub remote. */
    repo?: string;
    [key: string]: unknown;
}

export interface Settings {
    ports: [number, number];
    max: number;
    ttlMs: number;
    maxLoad: number;
    loadWaitMs: number;
    bind: string;
    host: string;
    publicUrl: string | undefined;
    remote: string;
    cpus: string;
    memory: string;
    buildCpus: string;
    buildMemory: string;
    workDir: string | undefined;
    images: string[];
    pids: number;
    buildPids: number;
    buildTimeoutMs: number;
}

export const COMMANDS: string[];
export const USAGE: string;
export const LABEL: string;
export class UsageError extends Error {}
export function parseArgs(argv: string[]): Parsed;
export function targetName(arg: string): string;
export function nameError(name: string, raise?: boolean): string | undefined;
export function slug(text: string): string;
export function previewName(target: UpTarget, options?: { name?: string; branch?: string }): string;
export function parseDuration(text: string): number;
export function parsePortRange(text: string): [number, number];
export function pickPort(
    range: [number, number],
    used: Iterable<number>,
    isFree?: (port: number) => Promise<boolean>,
): Promise<number | undefined>;
export function parseEnvFile(text: string): Record<string, string>;
export function stateDir(env?: Record<string, string | undefined>, home?: string): string;
export function loadSettings(
    env: Record<string, string | undefined>,
    fileValues?: Record<string, string>,
    cpus?: number,
): Settings;
export function publicUrlFor(pattern: string | undefined, name: string): string | undefined;
export function previewOrigins(options: { host: string; port: number; publicUrl?: string }): {
    url: string;
    local: string;
    appOrigin: string;
};
export function secret(bytes?: number): string;
export function isRecord(value: unknown): value is PreviewRecord;
export function makeRecord(fields: Omit<PreviewRecord, 'pr'> & { pr?: number | null }): PreviewRecord;
export function recordsDir(state: string): string;
export function readRecords(state: string, warn?: (line: string) => void): PreviewRecord[];
export function readRecord(state: string, name: string): PreviewRecord | undefined;
export function writeRecord(state: string, record: PreviewRecord): string;
export function removeRecord(state: string, name: string): void;
export function selectPrunable(
    records: PreviewRecord[],
    options: { now: number; ttlMs: number; prStates?: Map<string, string> },
): { record: PreviewRecord; reason: string }[];
export function formatAge(ms: number): string;
export function containerName(name: string): string;
export function volumeName(name: string): string;
export function buildContainerName(name: string): string;
export function buildImageFrom(dockerfile: string): string;
export function modelEnvProblems(values: Record<string, string>): string[];
export const COREPACK_VERSION: string;
export function pnpmSpec(packageJson: string): { spec: string; version: string };
export function toolsKey(image: string, spec: string): string;
export function buildMounts(paths: {
    src: string;
    app: string;
    tmp: string;
    store: string;
    tools: string;
    script: string;
}): string[];
export function removalOutcome(status: number | null, stderr?: string): 'removed' | 'absent' | 'failed';
export function activePreviews(recordNames: string[], labelNames: string[]): string[];
export function dockerEnvFile(values: Record<string, string>): string;
export const BUILD_LABEL: string;
export const NODE_IMAGE: string;
export function ownership(
    status: number | null,
    stderr: string | undefined,
    label: string | undefined,
    name: string,
): 'absent' | 'ours' | 'foreign' | 'failed';
export function chooseImage(
    asked: string | undefined,
    extra?: string[],
): { image: string; asked: string | undefined; allowed: boolean };
export function printable(text: string): string;
export function writeNew(path: string, data: string, mode?: number): void;
export function checkTree(root: string): void;
export function readTreeFile(root: string, name: string, max?: number): string;
export function isExternal(value: unknown): boolean;
export function readExternal(state: string): { name: string; port: number; url: string }[];
export function reservedName(name: string): boolean;
export function chosenNameError(name: string, raise?: boolean): string | undefined;
export function hardening(limits: {
    user: string;
    cpus: string | number;
    memory: string;
    pids: string | number;
}): string[];
export function toolsArgs(options: {
    key: string;
    preview: string;
    user: string;
    image: string;
    staging: string;
    spec: string;
    corepack?: string;
}): string[];
export function buildArgs(options: {
    name: string;
    user: string;
    image: string;
    settings: Settings;
    commit: string;
    mounts: string[];
}): string[];
export function runArgs(options: {
    name: string;
    image: string;
    settings: Settings;
    port: number;
    app: string;
    envFiles: string[];
    env: Record<string, string>;
}): string[];
export function recheckPrunable(
    chosen: PreviewRecord,
    current: unknown,
    options: { now: number; ttlMs: number; prStates?: Map<string, string> },
): { reason: string; skip?: undefined } | { skip: string; reason?: undefined };
export function cappedWriter(write: (chunk: Buffer) => void, max: number, note?: string): (chunk: Buffer) => void;
export function toolsContainerName(key: string): string;
export const TOOLS_LABEL: string;
export function previewStates(text: string): Map<string, string>;
export const PREVIEW_HOME: string;
export function previewEnv(appOrigin: string): Record<string, string>;
export function makeReadable(root: string): void;
export function prKey(record: { repo?: unknown; pr: number | null }): string;
export function githubRepo(url: string): string | undefined;
