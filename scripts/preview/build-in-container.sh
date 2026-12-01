#!/bin/sh
# Runs inside the throwaway Node container that `pnpm preview` starts for a
# build (scripts/preview/preview.mjs). It mirrors the Dockerfile's build
# stage: install from the root manifest alone first (so the native app and
# the other workspace apps aren't installed), then copy the whole tree over
# it and run the production build. Everything it writes is under /work:
#
#   /work/app      the tree being built (the container mounts the preview's
#                  app folder here; it becomes the read-only /app of the run)
#   /work/src      the ref's files (git archive, or the local working tree)
#   /work/cache    the shared pnpm store, corepack and npm's global folder
#
# Install-time analytics stay off, as in the Dockerfile.
set -eu
export HOME=/work/cache/home NPM_CONFIG_PREFIX=/work/cache/npm-global COREPACK_HOME=/work/cache/corepack
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0 DO_NOT_TRACK=1 SCARF_ANALYTICS=false TMPDIR=/work/tmp
export npm_config_update_notifier=false
export PATH="$NPM_CONFIG_PREFIX/bin:$PATH"
mkdir -p "$HOME" "$NPM_CONFIG_PREFIX" "$COREPACK_HOME" "$TMPDIR"

# The manifest first, as the Dockerfile's `COPY package.json ... vendor patches`.
cd /work/src
for path in package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc vendor patches; do
    if [ -e "$path" ]; then
        cp -a "$path" /work/app/
    fi
done

# corepack is no longer in the Node image; it's installed once into the
# shared cache and reused by later builds.
if ! command -v corepack >/dev/null 2>&1 || [ "$(command -v corepack)" != "$NPM_CONFIG_PREFIX/bin/corepack" ]; then
    nice -n 19 npm install -g --no-fund --no-audit corepack >/dev/null
fi
corepack enable --install-directory "$NPM_CONFIG_PREFIX/bin" pnpm

cd /work/app
nice -n 19 pnpm install --frozen-lockfile --store-dir /work/cache/pnpm-store
echo "preview: install done"

cp -a /work/src/. /work/app/
APP_COMMIT="${APP_COMMIT:-}" nice -n 19 pnpm run build
echo "preview: build done"
