// The release workflow: least-privilege jobs, every image built natively
// for amd64 (Blacksmith) and arm64 (GitHub's arm runner) and merged into one
// index per release tag, published under the repository's own owner, with a
// registry layer cache per image and architecture that is never a release tag.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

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
    const ARM64_RUNNER = 'ubuntu-24.04-arm';

    it('asks for no permission by default and only what each job needs', () => {
        expect(release).toMatch(/^permissions: \{\}$/m);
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
        // Blacksmith's builder on its own runners, Buildx's on GitHub's arm runner.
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
        expect(builds[0]).toContain('--build-arg APP_COMMIT=${GITHUB_SHA} \\');
        for (const build of builds) {
            expect(build).toContain('--label org.opencontainers.image.revision=${GITHUB_SHA} \\');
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
        for (const build of builds) {
            const image = /name=\$REGISTRY\/\$OWNER\/([^,]+),/.exec(build)?.[1];
            expect(image, build).toBeTruthy();
            const ref = `$REGISTRY/$OWNER/${image}:buildcache-\${{ matrix.arch }}`;
            expect(build).toContain(`--cache-from type=registry,ref=${ref} \\`);
            expect(build).toContain(`--cache-to type=registry,ref=${ref},mode=max,ignore-error=true \\`);
            // No shared cache the two architectures would overwrite.
            expect(build).not.toMatch(/:buildcache[ ,]/);
        }
        // The cache tags can't be mistaken for a release by the update feed.
        for (const tag of ['buildcache-amd64', 'buildcache-arm64']) {
            expect(tag).not.toMatch(/^v\d/);
        }
        // A builder that can export a registry cache: never the docker driver.
        expect(release).not.toMatch(/driver:\s*docker\b/);
    });

    it('merges the two digests of each image into one index under the release tag', () => {
        const merge = releaseJobs.merge;
        expect(merge).toMatch(/^ {4}needs: \[root, socio-coding, supervisor\]$/m);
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
        expect([...merge.matchAll(/--tag (.+?) \\$/gm)].map((match) => match[1])).toEqual([
            '$REGISTRY/$OWNER/${{ matrix.image }}:${GITHUB_REF_NAME}',
        ]);
        expect(merge).not.toContain('buildcache');
    });

    it('verifies the five release tags hold linux/amd64 and linux/arm64, and prints each index digest', () => {
        const verify = releaseJobs.verify;
        expect(verify).toMatch(/^ {4}needs: merge$/m);
        expect(releaseJobs.release).toMatch(/^ {4}needs: verify$/m);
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
            'root',
            'socio-coding',
            'supervisor',
            'merge',
            'verify',
            'release',
            'publish-public',
        ]);
        expect([...release.matchAll(/runs-on:\s*(.+)/g)].map((match) => match[1].trim())).toEqual([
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
        expect(job).toMatch(/^ {4}needs: verify$/m);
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
        expect([...arm64.matchAll(/runs-on:\s*(.+)/g)].map((match) => match[1].trim())).toEqual(['ubuntu-24.04-arm']);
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
