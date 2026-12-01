#!/bin/sh
# Runs inside the throwaway Node container that `pnpm preview` starts for a
# build (scripts/preview/preview.mjs). It mirrors the Dockerfile's build
# stage: install from the root manifest alone first (so the native app and
# the other workspace apps aren't installed), then copy the whole tree over
# it and run the production build. The mounts:
#
#   /work/src     the ref's files (git archive, or the local working tree), read-only
#   /work/app     the tree being built; it becomes the read-only /app of the run
#   /work/tools   pnpm, prepared before the build by a step that runs none of
#                 the ref's code, read-only: a build can't change the tools a
#                 later build runs
#   /work/store   this preview's own pnpm store: never shared with another preview
#   /work/tmp     HOME, npm's cache and temporary files, deleted after the build
#
# Install-time analytics stay off, as in the Dockerfile.
set -eu
export HOME=/work/tmp/home TMPDIR=/work/tmp/tmp npm_config_cache=/work/tmp/npm-cache
export DO_NOT_TRACK=1 SCARF_ANALYTICS=false npm_config_update_notifier=false
export COREPACK_ENABLE_STRICT=0 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
export PATH="/work/tools/bin:$PATH"
mkdir -p "$HOME" "$TMPDIR" "$npm_config_cache"

# The manifest first, as the Dockerfile's `COPY package.json ... vendor patches`.
cd /work/src
for path in package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc vendor patches; do
    if [ -e "$path" ]; then
        cp -a "$path" /work/app/
    fi
done

cd /work/app
nice -n 19 pnpm install --frozen-lockfile --store-dir /work/store
echo "preview: install done"

cp -a /work/src/. /work/app/
APP_COMMIT="${APP_COMMIT:-}" nice -n 19 pnpm run build
echo "preview: build done"
