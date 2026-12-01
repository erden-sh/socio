# Releasing Socio

For the agent cutting a release for a developer, and for the developer. The mechanics are in `scripts/release.mjs` (CB-165, CB-178); the deploy that follows is the operator's (a self-hosting guide is coming).

## The rules

- **Never go to 1.0 without the owner.** Socio is 0.x. While it is, `### Breaking` makes a minor release and the script refuses `--major` without `--yes`. Do not pass `--yes` yourself: 1.0 is a product decision.
- **One release per deploy.** Every deploy is a release (a version, a tag, notes). Do not deploy untagged commits, and do not cut a release you will not deploy.
- **Never push without the owner's go.** The script commits and tags locally and never pushes. Show the owner the version, summary and highlights, then wait. Only then `git push origin main <tag>`.
- **Releases are cut on `main`, with a clean tree.** `--dry-run` is safe anywhere it can run; a real run changes package.json and the notes (pnpm-lock.yaml holds no version of the project's own, CB-183).
- Say "socio" and "socios", never "Dot", in the summary, highlights and notes.
- **A breaking server change raises the minimum app version in the same release.** When a server change stops older Socio Mobile builds from working (a request shape, a response field or a protocol they rely on), raise `minimum` in `CLIENT_COMPAT` (`packages/shared/src/client-compat.ts`) for iOS and Android in that release, with `recommended` at least as high, and say it under `### Breaking`. Apps below it then get one clear refusal (426 `client_update_required`) and show Update Socio instead of failing at random (CB-553). Deploy that release only after an app meeting the new minimum is installable: on TestFlight for iOS and as Socio Preview for Android. A change that only works better with a newer app raises `recommended` alone, which shows a banner the person can dismiss.

## Cutting one

```sh
pnpm run -s release:check              # is Unreleased ready? lists every problem with its fix
pnpm run -s release --draft-summary    # the Unreleased bullets, most important first, and a highlights list to rewrite
pnpm run -s release --dry-run --json   # version, why that bump, sections, what is missing
pnpm run -s release --json             # for real: commit "Release vX.Y.Z" and the annotated tag
```

Always pass `-s` (`pnpm run -s`) with `--json`: without it pnpm prints its own banner (`> socio@0.6.1 release ...`) on stdout before the object, and it no longer parses. `node --import tsx scripts/release.mjs --dry-run --json` works too. pnpm needs no `--` before the script's options; the npm habit `pnpm run release -- --dry-run` works as well (the script skips the `--` pnpm passes on).

Before it commits, `pnpm run release` runs `tests/release-notes.test.ts` on the files it just wrote. If that fails it puts package.json and the notes back, commits and tags nothing, and prints the test output. That test keeps v0.1.0 to v0.6.1 as a fixed tail, so a new release needs no edit to it; if it fails for a new release, the notes or the test are wrong, so fix them.

`release:check --notes-only` skips the summary and highlights; use it in CI on every change. Without it the check is for the moment before a release. With `--json`, every command prints one object and exits 1 when `ok` is false; an error (also a wrong option) comes as `{ "ok": false, "error": "...", "missing": [...] }`, and each message says what to change.

## Drafting the summary and highlights

1. Run `pnpm run release --draft-summary`. It lists each Unreleased bullet (its bold lead and issue key) and a suggested list.
2. Write the **summary**: one or two plain sentences for the people who use Socio, not for developers. What can they do now, what no longer goes wrong? No issue keys, no file names.
3. Pick **3 to 5 highlights** (1 to 5 are allowed), the changes people will notice, each as `What people notice (CB-n)`. Rewrite the bold leads in plain words; drop internal-only changes (they stay in the full notes). Fixes of one thing can share a highlight.
4. Put them in docs/RELEASE-NOTES.md under `## Unreleased`:

    ```md
    ### Summary

    One or two plain sentences about the release.

    - What people will notice (CB-157)
    - Another change (CB-160)
    ```

    or pass `--summary "…" --highlight "…"` (repeat the flag) to the release command. Commit the notes before releasing: the tree must be clean.

5. Run `pnpm run release:check` until it passes. Valid issue keys are written `CB-12`.

Each change adds its own bullet under `### New`, `### Changed`, `### Fixed` or `### Upgrading` as it merges; see the comment at the top of docs/RELEASE-NOTES.md.

## Where the images come from

Pushing a release tag runs `.github/workflows/release-images.yml`. It builds the five images (`company-brain`, `company-brain-apps`, `company-brain-coding-git`, `socio-coding`, `company-brain-supervisor`) for linux/amd64 and linux/arm64 and publishes each as one index under the tag on GHCR, `ghcr.io/erden-sh/<image>:vX.Y.Z`. GHCR is the primary and is private: pulling from it needs a GitHub login.

Once the tags are verified, the workflow copies each one to Socio's public registry, `dcr.socio.sh`, byte for byte: same index, same platform images, same attestations, so **the same digest**. Anyone can pull from it with no login, so a server (an AWS host, for example) can pin

```
image: dcr.socio.sh/erden-sh/<image>:vX.Y.Z@sha256:<index digest>
```

with the digest the release's GHCR tag has (the workflow's summary lists both). Both registries serve the same bytes for that digest, so switching between them changes nothing that runs.

The copy is `scripts/publish-public-images.sh`, which the workflow calls for each image. To mirror a tag that already exists, or retry one, run it by hand with regctl installed: `scripts/publish-public-images.sh vX.Y.Z [image ...]` (all five without images). It logs in with `GHCR_USERNAME`/`GHCR_TOKEN` and `SOCIO_REGISTRY_USERNAME`/`SOCIO_REGISTRY_PASSWORD` when they are set, otherwise with regctl's own logins. It fails unless the public digest equals GHCR's and the index fetches by digest without a login. The public registry is a Cloudflare Worker with a body limit of about 100 MB, so never push to it with `docker push`, buildx or crane: regctl uploads layers in 50 MB chunks. A `docker login dcr.socio.sh` that succeeds proves nothing, since the registry's `/v2/` answers anonymously.

## Trying the release workflow

**Never push a test tag.** Any tag starting with `v` and a digit runs the release workflow; a test tag once published a public GitHub Release marked Latest. Only a plain `vX.Y.Z` tag (checked against `^v[0-9]+\.[0-9]+\.[0-9]+$` by the workflow's first job, `plan`) creates the GitHub Release or copies images to dcr.socio.sh. Any other `v` tag still builds the images and tags them on GHCR, but publishes nothing, and the run's summary says so.

To try the workflow, run it by hand as a dry run instead:

```sh
gh workflow run release-images.yml -R erden-sh/socio -f ref=<main or a commit on main>
```

or **Run workflow** on the workflow's Actions page. `ref` defaults to `main`, `dry_run` to true. A dry run resolves `ref` to one commit (shown in the run summary), so every build uses the same one even if the branch moves, and builds all five images for linux/amd64 and linux/arm64 exactly as a release does, pushing each to GHCR by digest only (no tag, and no build cache written). The merge job then assembles each image's index with `docker buildx imagetools create --dry-run`, which pushes nothing, checks it holds one linux/amd64 and one linux/arm64 image, and lists in the run summary the tag, public copy and GitHub Release a release would have made. `verify`, `release` and `publish-public` are skipped. **`ref` must already be on main:** unlike ci.yml, the build runs the ref's Dockerfiles and build scripts on the runner with open network, so `plan` refuses any commit that isn't an ancestor of `main` (an unreviewed branch, a coding session's for example, could otherwise send what it reads anywhere). To try a change to the workflow itself from a branch, run that branch's workflow on main's code: `gh workflow run release-images.yml -R erden-sh/socio --ref <branch> -f ref=main`. A manual run can never publish: with `dry_run` off it fails before building anything.

## When images need rebuilding

Build from the tag (`scripts/build-images.mjs`).

- **Read the release's `### Upgrading` section** (in docs/RELEASE-NOTES.md, under Unreleased before you cut it) before deploying: it lists the migrations, images and settings to apply.
- **One time, for the release that moves to pnpm (CB-183):** rebuild the **app and apps runtime** images from the same tag and deploy them together (both install the same way).
- The **app** image is rebuilt for every release, because it carries the version and the release notes.
- The apps runtime and computer images change only with their own code. A deploy of one of them alone, with no app change, is still a patch release: say so in its summary.
- Never run Docker or Portainer commands for this without the owner's go; deploys go through the Portainer stack API.
