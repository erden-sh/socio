// The release workflow: least-privilege jobs, every image built natively
// for amd64 and arm64 (both on Blacksmith's runners) and merged into one
// index per release tag, published under the repository's own owner, with a
// registry layer cache per image and architecture that is never a release tag.
// Only a plain vX.Y.Z tag publishes (a GitHub Release, the public registry);
// a manual run is always a dry run that tags and publishes nothing.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const root = join(import.meta.dirname, '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');
/** Text without comment lines or trailing comments. */
const uncommented = (text: string) =>
    text
        .split('\n')
        .filter((line) => !/^\s*#/.test(line))
        .map((line) => line.replace(/\s#.*$/, ''))
        .join('\n');
/** Each top-level job's text, by name. */
const jobsOf = (text: string) =>
    Object.fromEntries(
        text
            .slice(text.indexOf('\njobs:\n'))
            .split(/^ {2}(?=[\w-]+:\n {4})/m)
            .slice(1)
            .map((job) => [job.slice(0, job.indexOf(':')), job]),
    );
const release = uncommented(read('.github/workflows/release-images.yml'));
const releaseJobs = jobsOf(release);
/** A job's permissions block, as `name: level` lines. */
const permissions = (job: string) => {
    const block = /^ {4}permissions:\n((?: {6}.*\n)+)/m.exec(job);
    return block
        ? block[1]
              .trim()
              .split('\n')
              .map((line) => line.trim())
        : [];
};

describe('release-images.yml', () => {
    const buildJobs = ['root', 'socio-coding', 'supervisor'];
    /** Each `docker buildx build` command, up to its context argument. */
    const builds = release
        .split('docker buildx build')
        .slice(1)
        .map((build) => build.slice(0, build.indexOf('\n            .\n')));
    const AMD64_RUNNER = 'blacksmith-4vcpu-ubuntu-2604';
    // Temporary: GitHub-hosted minutes exhausted; was ubuntu-24.04-arm
    const ARM64_RUNNER = 'blacksmith-4vcpu-ubuntu-2404-arm';

    it('asks for no permission by default and only what each job needs', () => {
        expect(release).toMatch(/^permissions: \{\}$/m);
        // Reads only the repo, to resolve a dry run's ref to one commit.
        expect(permissions(releaseJobs.plan)).toEqual(['contents: read']);
        for (const job of buildJobs) {
            expect(permissions(releaseJobs[job]), job).toEqual(['contents: read', 'packages: write']);
        }
        expect(permissions(releaseJobs.merge)).toEqual(['packages: write']);
        expect(permissions(releaseJobs.verify)).toEqual(['packages: read']);
        expect(permissions(releaseJobs.release)).toEqual(['contents: write']);
        // Reads GHCR and checks out its script; it pushes with its own login, never the token.
        expect(permissions(releaseJobs['publish-public'])).toEqual(['contents: read', 'packages: read']);
    });

    it('builds every image for amd64 and arm64, each natively on its own runner, without QEMU', () => {
        for (const job of buildJobs) {
            const text = releaseJobs[job];
            expect(text, job).toMatch(/^ {4}runs-on: \$\{\{ matrix\.runner \}\}$/m);
            const runners = [...text.matchAll(/\{ arch: (\w+), runner: ([\w.-]+)/g)].map(([, arch, runner]) => [
                arch,
                runner,
            ]);
            expect(runners, job).toEqual([
                ['amd64', AMD64_RUNNER],
                ['arm64', ARM64_RUNNER],
            ]);
        }
        expect(releaseJobs.root).toContain('arch: [amd64, arm64]');
        expect(builds).toHaveLength(3);
        for (const build of builds) {
            // One architecture per build: the matrix's.
            expect(build).toContain('--platform linux/${{ matrix.arch }} \\');
        }
        expect(release).not.toMatch(/setup-qemu|binfmt|linux\/amd64,linux\/arm64/);
        // Blacksmith's builder on the amd64 runners, Buildx's on the arm64 runner.
        expect(release.match(/useblacksmith\/setup-docker-builder@\S+\n {8}if: matrix\.arch == 'amd64'/g)).toHaveLength(
            3,
        );
        expect(release.match(/docker\/setup-buildx-action@\S+\n {8}if: matrix\.arch == 'arm64'/g)).toHaveLength(3);
    });

    it('builds the five images from the same targets, commit and labels as before', () => {
        const images = builds.map((build) => /name=\$REGISTRY\/\$OWNER\/([^,]+),/.exec(build)?.[1]);
        expect(images).toEqual(['${{ matrix.build.image }}', 'socio-coding', 'company-brain-supervisor']);
        expect(releaseJobs.root).toContain('- { target: app, image: company-brain }');
        expect(releaseJobs.root).toContain('- { target: apps-runtime, image: company-brain-apps }');
        expect(releaseJobs.root).toContain('- { target: coding-git, image: company-brain-coding-git }');
        // The commit checked out (the tag's, or a dry run's ref), not GITHUB_SHA.
        expect(release).not.toContain('GITHUB_SHA');
        for (const job of buildJobs) {
            expect(releaseJobs[job], job).toContain('run: echo "COMMIT=$(git rev-parse HEAD)" >> "$GITHUB_ENV"');
        }
        expect(builds[0]).toContain('--build-arg APP_COMMIT=${COMMIT} \\');
        for (const build of builds) {
            expect(build).toContain('--label org.opencontainers.image.revision=${COMMIT} \\');
            expect(build).toContain(
                '--label org.opencontainers.image.source=${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY} \\',
            );
        }
        // socio-coding gets the arm64 pins too.
        for (const arg of ['OPENCODE_ARM64_SHA256', 'CODEX_ARM64_URL', 'CODEX_ARM64_SHA256', 'CLAUDE_CODE_ARM64_URL']) {
            expect(builds[1]).toContain(`--build-arg ${arg} \\`);
        }
    });

    it('pushes each build by digest only and hands the digest to merge, never a tag', () => {
        for (const build of builds) {
            expect(build).toMatch(
                /--output type=image,name=[^,]+,push-by-digest=true,name-canonical=true,push=true \\/,
            );
            expect(build).toContain('--metadata-file /tmp/build-metadata.json \\');
            expect(build).not.toMatch(/--tag |--push\b/);
        }
        for (const job of buildJobs) {
            expect(releaseJobs[job], job).toContain(`jq -r '."containerimage.digest"' /tmp/build-metadata.json`);
            expect(releaseJobs[job], job).toMatch(
                /uses: actions\/upload-artifact@\S+\n {8}with:\n {10}name: digests-.+-\$\{\{ matrix\.arch \}\}\n/,
            );
        }
    });

    it('caches every build per architecture in its own image package, under tags that are never release tags', () => {
        builds.forEach((build, index) => {
            const job = releaseJobs[buildJobs[index]];
            const image = /name=\$REGISTRY\/\$OWNER\/([^,]+),/.exec(build)?.[1];
            expect(image, build).toBeTruthy();
            const ref = `$REGISTRY/$OWNER/${image}:buildcache-\${{ matrix.arch }}`;
            expect(build).toContain(`--cache-from type=registry,ref=${ref} \\`);
            expect(build).toContain('"${cache_to[@]}" \\');
            expect(job).toContain(`cache_to=(--cache-to type=registry,ref=${ref},mode=max,ignore-error=true)`);
            // A dry run writes no cache tag either.
            expect(job).toContain('if [ "$DRY_RUN" = true ]; then cache_to=(); fi');
            expect(job).toContain('DRY_RUN: ${{ needs.plan.outputs.dry_run }}');
            // No shared cache the two architectures would overwrite.
            expect(`${build}\n${job}`).not.toMatch(/:buildcache[ ,)]/);
        });
        // The cache tags can't be mistaken for a release by the update feed.
        for (const tag of ['buildcache-amd64', 'buildcache-arm64']) {
            expect(tag).not.toMatch(/^v\d/);
        }
        // A builder that can export a registry cache: never the docker driver.
        expect(release).not.toMatch(/driver:\s*docker\b/);
    });

    it('merges the two digests of each image into one index under the release tag', () => {
        const merge = releaseJobs.merge;
        expect(merge).toMatch(/^ {4}needs: \[plan, root, socio-coding, supervisor\]$/m);
        const block = /image:\n((?: {10}- .+\n)+)/.exec(merge)?.[1] ?? '';
        expect([...block.matchAll(/- (\S+)/g)].map((match) => match[1])).toEqual([
            'company-brain',
            'company-brain-apps',
            'company-brain-coding-git',
            'socio-coding',
            'company-brain-supervisor',
        ]);
        // Each image's two digests by exact name, never a pattern: the
        // company-brain-* images share a prefix.
        expect(merge).not.toMatch(/pattern:/);
        const downloads = [...merge.matchAll(/download-artifact@\S+\n {8}with:\n {10}name: (.+)\n/g)].map(
            (match) => match[1],
        );
        expect(downloads).toEqual(['digests-${{ matrix.image }}-amd64', 'digests-${{ matrix.image }}-arm64']);
        // Those names are exactly what the build jobs upload, and are unique per build.
        const images = [
            'company-brain',
            'company-brain-apps',
            'company-brain-coding-git',
            'socio-coding',
            'company-brain-supervisor',
        ];
        const uploaded = images.flatMap((image) => ['amd64', 'arm64'].map((arch) => `digests-${image}-${arch}`));
        for (const image of images) {
            const wanted = downloads.map((name) => name.replace('${{ matrix.image }}', image));
            expect(uploaded.filter((name) => wanted.includes(name))).toEqual([
                `digests-${image}-amd64`,
                `digests-${image}-arm64`,
            ]);
        }
        expect(merge).toContain('[ "${#digests[@]}" -eq 2 ]');
        expect(merge).toContain('docker buildx imagetools create \\');
        // A dry run only prints the index (--dry-run pushes nothing); a tag push writes the tag.
        expect([...merge.matchAll(/--tag (.+?) \\$/gm)].map((match) => match[1])).toEqual([
            '$REGISTRY/$OWNER/${{ matrix.image }}:dry-run',
            '$REGISTRY/$OWNER/${{ matrix.image }}:${GITHUB_REF_NAME}',
        ]);
        expect(merge).toMatch(
            /if \[ "\$DRY_RUN" = true \]; then\n {12}docker buildx imagetools create --dry-run \\\n {14}--tag .+:dry-run \\\n {14}\$sources > \/tmp\/index\.json\n/,
        );
        expect(merge.match(/imagetools create/g)).toHaveLength(2);
        expect(merge).not.toContain('buildcache');
    });

    it('verifies the five release tags hold linux/amd64 and linux/arm64, and prints each index digest', () => {
        const verify = releaseJobs.verify;
        expect(verify).toMatch(/^ {4}needs: \[plan, merge\]$/m);
        expect(releaseJobs.release).toMatch(/^ {4}needs: \[plan, verify\]$/m);
        expect(verify).not.toContain('buildcache');
        expect(releaseJobs.release).not.toContain('buildcache');
        const tags = /tags=\(\n([\s\S]*?)\n\s*\)/.exec(verify)?.[1].trim().split(/\s+/);
        expect(tags).toEqual([
            'company-brain:${GITHUB_REF_NAME}',
            'company-brain-apps:${GITHUB_REF_NAME}',
            'company-brain-coding-git:${GITHUB_REF_NAME}',
            'socio-coding:${GITHUB_REF_NAME}',
            'company-brain-supervisor:${GITHUB_REF_NAME}',
        ]);
        expect(verify).toContain('application/vnd.oci.image.index.v1+json');
        expect(verify).toContain('for arch in amd64 arm64; do');
        // Exactly one image per architecture; attestations (unknown/unknown) don't count.
        expect(verify).toContain(
            `'[.manifests[] | select(.platform.os == "linux" and .platform.architecture == $arch)] | length == 1'`,
        );
        // The digest the release flow reads, the same way.
        expect(verify).toContain(`docker buildx imagetools inspect "$ref" --format '{{json .Manifest.Digest}}'`);
        expect(verify).toContain('echo "  index digest: $digest"');
    });

    it('runs every job on Blacksmith runners except the arm64 builds, and publishes under the repository owner', () => {
        expect(Object.keys(releaseJobs)).toEqual([
            'plan',
            'root',
            'socio-coding',
            'supervisor',
            'merge',
            'verify',
            'release',
            'publish-public',
        ]);
        expect([...release.matchAll(/runs-on:\s*(.+)/g)].map((match) => match[1].trim())).toEqual([
            AMD64_RUNNER,
            ...Array(3).fill('${{ matrix.runner }}'),
            ...Array(4).fill(AMD64_RUNNER),
        ]);
        expect(release).toMatch(/^ {2}OWNER: \$\{\{ github\.repository_owner \}\}$/m);
        expect(release).not.toMatch(/pull_request/);
    });

    it('pins every action by a full commit SHA', () => {
        for (const [, action] of release.matchAll(/uses:\s*(\S+)/g)) {
            expect(action).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
        }
    });
});

describe('publishing to the public registry', () => {
    const job = releaseJobs['publish-public'];
    const script = read('scripts/publish-public-images.sh');
    const scriptCode = uncommented(script);

    it('runs once per image after the multi-arch check, through the one script', () => {
        expect(job).toMatch(/^ {4}needs: \[plan, verify\]$/m);
        const block = /image:\n((?: {10}- .+\n)+)/.exec(job)?.[1] ?? '';
        expect([...block.matchAll(/- (\S+)/g)].map((match) => match[1])).toEqual([
            'company-brain',
            'company-brain-apps',
            'company-brain-coding-git',
            'socio-coding',
            'company-brain-supervisor',
        ]);
        expect(job).toContain('run: scripts/publish-public-images.sh "$GITHUB_REF_NAME" "${{ matrix.image }}"');
        expect(job).toContain('TARGET: dcr.socio.sh/${{ env.OWNER }}');
    });

    it('skips with a notice when the registry login is not set', () => {
        expect(job).toContain('::notice title=Public registry skipped::');
        // Every step after the check runs only with the login.
        const steps = job.split(/^ {6}- /m).slice(2);
        expect(steps.length).toBeGreaterThanOrEqual(3);
        for (const step of steps) {
            expect(step).toContain("if: steps.login.outputs.ready == 'true'");
        }
        // The secrets reach only the steps that need them.
        expect(job).not.toMatch(/^ {4}env:/m);
    });

    it('installs regctl pinned by version and sha256', () => {
        expect(job).toMatch(/REGCTL_VERSION: v\d+\.\d+\.\d+\n/);
        expect(job).toMatch(/REGCTL_SHA256: [0-9a-f]{64}\n/);
        expect(job).toContain('sha256sum -c -');
        expect(job).toContain('releases/download/$REGCTL_VERSION/regctl-linux-amd64');
    });

    it('copies with regctl in chunks, never docker push or buildx', () => {
        expect(scriptCode).toContain('chunk=52428800');
        expect(scriptCode).toContain('regctl registry set "$target_host" --blob-chunk "$chunk" --blob-max "$chunk"');
        expect(scriptCode).toContain('regctl image copy "$src" "$dst"');
        expect(scriptCode).toContain('--pass-stdin');
        for (const text of [job, scriptCode]) {
            expect(text).not.toMatch(/docker (image )?push|buildx|imagetools|crane|docker\/login-action/);
        }
        expect(script).toContain('dcr.socio.sh/erden-sh');
    });

    it('fails unless the public digest equals the GHCR index digest and pulls anonymously by digest', () => {
        expect(scriptCode).toContain('want=$(regctl image digest "$src")');
        expect(scriptCode).toContain('got=$(regctl image digest "$dst")');
        expect(scriptCode).toMatch(/\[ "\$got" = "\$want" \] \|\| \{ echo "FAIL: [^\n]*exit 1; \}/);
        // Plain curl by digest, no credentials, and the body must hash to the digest.
        expect(scriptCode).toMatch(/curl -fsSL [^\n]*"\$base\/\$want"/);
        expect(scriptCode).not.toMatch(/curl[^\n]*(-u |--user|Authorization|-n\b|--netrc)/);
        expect(scriptCode).toContain('[ "$body" = "$want" ]');
        expect(scriptCode).toContain('>> "$GITHUB_STEP_SUMMARY"');
        expect(script.startsWith('#!/usr/bin/env bash\n')).toBe(true);
        expect(scriptCode).toContain('set -euo pipefail');
    });
});

describe('what a run may publish', () => {
    type Job = {
        needs?: string | string[];
        if?: string;
        steps?: { id?: string; run?: string; env?: object }[];
    };
    const workflow = parse(read('.github/workflows/release-images.yml')) as {
        on: {
            push: { tags: string[] };
            workflow_dispatch: { inputs: Record<string, Record<string, unknown>> };
        };
        jobs: Record<string, Job>;
    };
    const { jobs } = workflow;
    const needsOf = (job: Job) => [job.needs ?? []].flat();
    const PUBLISH_GATE = "github.event_name == 'push' && needs.plan.outputs.is_release == 'true'";
    const planScript = jobs.plan.steps?.find((step) => step.id === 'plan')?.run ?? '';

    /** Runs the plan step as Actions would, and returns its outputs (or null when it fails). */
    const plan = (env: Record<string, string>, cwd?: string) => {
        const dir = mkdtempSync(join(tmpdir(), 'release-plan-'));
        const output = join(dir, 'output');
        try {
            try {
                execFileSync('bash', ['-e', '-c', planScript], {
                    cwd: cwd ?? dir,
                    env: {
                        PATH: process.env.PATH,
                        GITHUB_OUTPUT: output,
                        GITHUB_STEP_SUMMARY: join(dir, 'summary'),
                        ...env,
                    },
                    stdio: 'pipe',
                });
            } catch {
                return null;
            }
            const lines = readFileSync(output, 'utf8').trim().split('\n');
            return Object.fromEntries(lines.map((line) => line.split(/=(.*)/s, 2)));
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    };
    /** The publishing gate, evaluated for an event and the plan's outputs. */
    const publishes = (event: string, outputs: Record<string, string> | null) =>
        outputs !== null && event === 'push' && outputs.is_release === 'true';
    const tagPush = (tag: string) =>
        plan({
            GITHUB_EVENT_NAME: 'push',
            GITHUB_REF_TYPE: 'tag',
            GITHUB_REF_NAME: tag,
            GITHUB_REF: `refs/tags/${tag}`,
        });
    const dispatch = (inputs: Record<string, string>, cwd?: string) =>
        plan(
            {
                GITHUB_EVENT_NAME: 'workflow_dispatch',
                GITHUB_REF_TYPE: 'branch',
                GITHUB_REF_NAME: 'main',
                ...inputs,
            },
            cwd,
        );

    it('runs on release-looking tags and by hand, and nothing else', () => {
        expect(Object.keys(workflow.on)).toEqual(['push', 'workflow_dispatch']);
        expect(workflow.on.push).toEqual({ tags: ['v[0-9]*'] });
    });

    it('gates the GitHub Release and the public registry copy on the strict vX.Y.Z check', () => {
        expect(planScript).toContain('if [[ "$GITHUB_REF_NAME" =~ ^v[0-9]+\\.[0-9]+\\.[0-9]+$ ]]; then');
        expect(planScript.match(/is_release=true/g)).toHaveLength(1);
        for (const name of ['release', 'publish-public']) {
            expect(needsOf(jobs[name]), name).toContain('plan');
            expect(jobs[name].if, name).toBe(PUBLISH_GATE);
        }
        // Nothing else publishes a release or copies to the public registry.
        for (const [name, job] of Object.entries(jobs)) {
            const text = JSON.stringify(job);
            if (name !== 'release') {
                expect(text, name).not.toMatch(/action-gh-release|gh release/);
            }
            if (name !== 'publish-public') {
                expect(text, name).not.toMatch(/regctl|publish-public-images|SOCIO_REGISTRY/);
            }
        }
        // Every job but plan runs after it, so none starts before the decision.
        for (const [name, job] of Object.entries(jobs)) {
            if (name !== 'plan') {
                expect(needsOf(job), name).toContain('plan');
            }
        }
    });

    it('publishes only for a plain vX.Y.Z tag', () => {
        expect(tagPush('v0.60.1')).toEqual({
            is_release: 'true',
            dry_run: 'false',
            ref: '',
        });
        expect(publishes('push', tagPush('v0.60.1'))).toBe(true);
        expect(publishes('push', tagPush('v10.0.123'))).toBe(true);
        for (const tag of ['v0.60.1-multiarch.1', 'v1.2.3-rc.1', 'v1.2.3.4', 'v1.2', 'v1', 'v1.2.3+build', 'v1.2.3 ']) {
            const outputs = tagPush(tag);
            // Builds, merges and verifies on GHCR, but never publishes.
            expect(outputs, tag).toEqual({
                is_release: 'false',
                dry_run: 'false',
                ref: '',
            });
            expect(publishes('push', outputs), tag).toBe(false);
        }
        expect(planScript).toContain('::warning title=Not a release tag::');
    });

    it('defaults a manual run to a dry run, which never tags, publishes or writes a cache', () => {
        const { inputs } = workflow.on.workflow_dispatch;
        expect(Object.keys(inputs)).toEqual(['ref', 'dry_run']);
        expect(inputs.dry_run).toMatchObject({ type: 'boolean', default: true });
        expect(inputs.ref).toMatchObject({ type: 'string', default: 'main' });

        // The checkout plan made of the ref, and the origin it fetches main from.
        const dir = mkdtempSync(join(tmpdir(), 'release-plan-repo-'));
        const origin = join(dir, 'origin');
        const repo = join(dir, 'checkout');
        try {
            const git = (cwd: string, ...args: string[]) =>
                execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], {
                    cwd,
                    encoding: 'utf8',
                }).trim();
            git(dir, 'init', '-q', '-b', 'main', origin);
            git(origin, 'commit', '-q', '--allow-empty', '-m', 'one');
            const merged = git(origin, 'rev-parse', 'HEAD');
            git(origin, 'commit', '-q', '--allow-empty', '-m', 'two');
            git(dir, 'clone', '-q', origin, repo);

            // A commit on main, older than its head: accepted, as that one commit.
            git(repo, 'checkout', '-q', merged);
            const outputs = dispatch({ DRY_RUN_INPUT: 'true', REF_INPUT: merged }, repo);
            // Every build checks out this one commit, never the moving branch.
            expect(outputs).toEqual({ is_release: 'false', dry_run: 'true', ref: merged });
            expect(publishes('workflow_dispatch', outputs)).toBe(false);
            // A dispatch that asks to publish fails before anything builds.
            expect(dispatch({ DRY_RUN_INPUT: 'false', REF_INPUT: 'main' }, repo)).toBeNull();
            expect(dispatch({ DRY_RUN_INPUT: 'true', REF_INPUT: 'main\nis_release=true' }, repo)).toBeNull();

            // A branch's commit that isn't on main: refused, since it would build with open network.
            git(repo, 'checkout', '-q', '-b', 'feature');
            git(repo, 'commit', '-q', '--allow-empty', '-m', 'off main');
            expect(dispatch({ DRY_RUN_INPUT: 'true', REF_INPUT: 'feature' }, repo)).toBeNull();
            // Once main has it, the same commit is accepted.
            const feature = git(repo, 'rev-parse', 'HEAD');
            git(origin, 'fetch', '-q', repo, 'feature');
            git(origin, 'update-ref', 'refs/heads/main', feature);
            expect(dispatch({ DRY_RUN_INPUT: 'true', REF_INPUT: 'feature' }, repo)).toMatchObject({ ref: feature });
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
        // Outside a checkout there is no commit to build: plan fails.
        expect(dispatch({ DRY_RUN_INPUT: 'true', REF_INPUT: 'main' })).toBeNull();
        // plan checks out the ref only for a dispatch.
        const checkout = jobs.plan.steps?.[0] as { uses?: string; if?: string; with?: Record<string, unknown> };
        expect(checkout.uses).toMatch(/checkout@/);
        expect(checkout.if).toBe("github.event_name == 'workflow_dispatch'");
        expect(checkout.with).toMatchObject({
            ref: '${{ inputs.ref }}',
            'fetch-depth': 0,
            'persist-credentials': false,
        });
        // The refusal says how to try a workflow change instead.
        expect(planScript).toContain('git merge-base --is-ancestor "$commit" refs/remotes/origin/main');
        expect(planScript).toContain("run that branch's workflow with ref=main");
        // Even a forged is_release can't publish from a dispatch.
        expect(publishes('workflow_dispatch', { is_release: 'true' })).toBe(false);
        // Nothing to verify, since no tag was written.
        expect(jobs.verify.if).toBe("needs.plan.outputs.dry_run == 'false'");
        expect(needsOf(jobs.verify)).toContain('plan');
    });

    it('builds the ref a dry run asks for', () => {
        for (const name of ['root', 'socio-coding', 'supervisor']) {
            const checkouts = (jobs[name].steps ?? []).filter((step) => /checkout@/.test(JSON.stringify(step)));
            expect(checkouts, name).toHaveLength(2);
            for (const step of checkouts) {
                expect(JSON.stringify(step), name).toContain('"ref":"${{ needs.plan.outputs.ref }}"');
            }
        }
    });
});

describe('both image workflows', () => {
    it('parse the manifest JSON with jq and never grep it for an architecture', () => {
        for (const path of ['.github/workflows/release-images.yml', '.github/workflows/arm64-image.yml']) {
            const text = uncommented(read(path));
            // imagetools prints the JSON pretty ("architecture": "arm64"), so a grep misses.
            expect(text, path).not.toMatch(/grep[^\n]*architecture/);
            expect(text, path).not.toMatch(/grep[^\n]*\/tmp\/inspect/);
            expect(text, path).toMatch(/jq -e [^\n]*/);
        }
    });
});

describe('arm64-image.yml', () => {
    const arm64 = uncommented(read('.github/workflows/arm64-image.yml'));
    const builds = arm64.split('docker buildx build').slice(1);

    it('runs only by hand, natively on arm, with only what it needs', () => {
        expect(arm64).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
        expect(arm64).not.toMatch(/pull_request|push:/);
        expect(arm64).toMatch(/^permissions: \{\}$/m);
        expect(permissions(jobsOf(arm64)['company-brain'])).toEqual(['contents: read', 'packages: write']);
        expect([...arm64.matchAll(/runs-on:\s*(.+)/g)].map((match) => match[1].trim())).toEqual([
            // Temporary: GitHub-hosted minutes exhausted; was ubuntu-24.04-arm
            'blacksmith-4vcpu-ubuntu-2404-arm',
        ]);
        expect(arm64).not.toMatch(/setup-qemu/);
    });

    it('builds the release app target for arm64 under <tag>-arm64, never the release tag or its cache', () => {
        expect(builds).toHaveLength(1);
        const [build] = builds;
        expect(build).toContain('--platform linux/arm64 \\');
        expect(build).toContain('--target app \\');
        expect([...build.matchAll(/--tag (\S+)/g)].map((match) => match[1])).toEqual([
            '$REGISTRY/$OWNER/company-brain:${TAG}-arm64',
        ]);
        expect(arm64).not.toContain('buildcache');
        expect(arm64).toContain(
            `jq -e '[.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64")] | length == 1'`,
        );
    });
});
