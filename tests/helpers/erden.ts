// The real `erden` on a folder of its own, with nothing of this process's environment.
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ProjectFiles } from '../../src/server/erden/project.js';

/** Erden has no build for Intel Macs: only there may a test go without it. */
export const NO_ERDEN = process.platform === 'darwin' && process.arch === 'x64';

const launcher = () =>
    createRequire(import.meta.url)
        .resolve('@erden-sh/cli/package.json')
        .replace(/package\.json$/, 'bin/erden.cjs');

export interface ErdenRun {
    code: number;
    /** What the report found wrong, one line each. */
    findings: string[];
    /** Properties used and never declared: Erden only notes them. */
    undeclared: string[];
}

/** Writes `files` to a new folder, checks them there without the network, and removes it. */
export async function erdenCheck(files: ProjectFiles): Promise<ErdenRun> {
    // Erden refuses a folder behind a link, and a manifest whose mode isn't exactly this one.
    const dir = mkdtempSync(join(realpathSync(tmpdir()), 'erden-test-'));
    try {
        const [home, project] = [join(dir, 'home'), join(dir, 'project')];
        mkdirSync(home);
        mkdirSync(project);
        for (const [name, text] of Object.entries(files)) {
            writeFileSync(join(project, name), text);
            chmodSync(join(project, name), 0o644);
        }
        const env = { HOME: home, TMPDIR: home, DO_NOT_TRACK: '1', ERDEN_TELEMETRY_DISABLED: '1', CI: '1' };
        const run = (command: 'install' | 'check') =>
            new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
                const args = [launcher(), command, project, '--offline', '--json'];
                execFile(
                    process.execPath,
                    args,
                    { env, timeout: 60_000, maxBuffer: 1 << 24 },
                    (error, stdout, stderr) =>
                        resolve({
                            code: error ? (typeof error.code === 'number' ? error.code : -1) : 0,
                            stdout,
                            stderr,
                        }),
                );
            });
        // It writes the lock a check needs.
        const installed = await run('install');
        const checked = installed.code === 0 ? await run('check') : installed;
        if (checked.code !== 0 && checked.code !== 1) {
            throw new Error(`erden couldn’t check (${checked.code}): ${checked.stderr.slice(0, 2000)}`);
        }
        const report = JSON.parse(checked.stdout);
        return {
            code: checked.code,
            findings: (report.stages?.shacl?.details?.findings ?? []).map(
                (finding: { focus: string; message: string }) =>
                    `${finding.focus.replace(/^.*#/, '')}: ${finding.message}`,
            ),
            undeclared: (report.undeclaredAnnotationProperties ?? []).map((p: { property: string }) => p.property),
        };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
