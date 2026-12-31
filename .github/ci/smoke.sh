#!/usr/bin/env bash
# Runs the model-free UI smoke against a local server in CI's no-network
# box (.github/workflows/ci.yml). Starts the scripted fake model and a
# built server with mock auth on a throwaway database, waits for the
# server to listen, runs the scenarios that need no live model, and tears
# both down. The fake model is loopback only; nothing leaves the box.
#
# The scenarios are the model-free subset of scripts/ui-smoke.mjs (CB-316):
# shell, tabs, routes, issues, notifications, releases, whats-new,
# operations, ops-activity and operations-knowledge. Each creates at most a
# little (a conversation, an issue, a page) and cleans up after itself. Then
# add-block, on a second server with metrics and dashboards on.
# releases checks /releases loads every release as it scrolls (#94) and
# that /releases/<tag> deep links open the release; whats-new checks Home
# shows the five most recent releases (CB-333) while the header's list
# loads them all, and that at 360 px the phone header (the title, one
# status indicator and its ⋯ menu) leaves the chat title its room.
#
# Trusted: under .github/, which coding sessions never push (CB-32). The
# smoke script itself (scripts/ui-smoke.mjs) is branch code and runs in the
# same no-network container; this wrapper only orchestrates processes.
set -euo pipefail

# Free loopback ports (smoke-ready.sh), so two smoke runs on one host never
# share a server; readiness then checks that this run's processes hold them.
# shellcheck source=.github/ci/smoke-ready.sh
. "$(dirname "$0")/smoke-ready.sh"
port="$(free_port)"
model_port="$(free_port)"
while [ "$model_port" = "$port" ]; do model_port="$(free_port)"; done
base="http://127.0.0.1:${port}"
model_base="http://127.0.0.1:${model_port}/v1"
db="$(mktemp -d)/brain.sqlite"

# The scripted fake model (tests/fixtures/serve-fake-model.ts): loopback,
# no key checked. Started from source with tsx (a dev dependency).
node --import tsx tests/fixtures/serve-fake-model.ts "$model_port" &
model_pid=$!

# The built server: mock auth (alice and bob), the fake model as its
# backend, a throwaway database, Telegram off, no APP_ORIGIN (loopback
# only). SESSION_SECRET is fixed so sign-ins survive across the run.
# start_server <port> <database> [NAME=value...]: extra settings go last.
# Sets server_pid.
start_server() {
    local server_port="$1" database="$2"
    shift 2
    env HOST=127.0.0.1 \
        PORT="$server_port" \
        DATABASE_PATH="$database" \
        AUTH_PROVIDER=mock \
        APP_ORIGIN='' \
        SESSION_SECRET='ci-ui-smoke-session-secret-0123456789' \
        OPENAI_BASE_URL="$model_base" \
        OPENAI_MODEL=fake-model \
        OPENAI_API_KEY=unused \
        TELEGRAM_BOT_TOKEN='' \
        PUSH_ENDPOINT_HOSTS=push.invalid \
        "$@" \
        node dist/server/server/index.js &
    server_pid=$!
}

stop_server() {
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
}

start_server "$port" "$db"

cleanup() {
    stop_server
    kill "$model_pid" 2>/dev/null || true
    wait "$model_pid" 2>/dev/null || true
    rm -f "$db" "${db}-wal" "${db}-shm" 2>/dev/null || true
}
trap cleanup EXIT

# Wait until this run's server and fake model hold their ports and the
# server answers. Stops at once if either exits first.
wait_ready 30 "$base/api/auth/session" "$server_pid:$port" "$model_pid:$model_port"

# The model-free scenarios. Each is a separate invocation so a failure in
# one is reported on its own and the rest still run; the loop fails at the
# end if any did.
scenarios=(shell tabs routes issues notifications releases whats-new operations ops-activity operations-knowledge)
failed=0
for s in "${scenarios[@]}"; do
    echo "::group::ui-smoke: $s"
    if ! node scripts/ui-smoke.mjs --base "$base" --scenario "$s"; then
        echo "::error::ui-smoke scenario $s failed"
        failed=1
    fi
    echo "::endgroup::"
done

# add-block needs metrics on (an internal deployment): a second server, on a
# fresh database and port, so the scenarios above keep testing what customers
# run (metrics off by default; dashboards is on either way). The same fake
# model serves it.
stop_server
rm -f "$db" "${db}-wal" "${db}-shm"
port="$(free_port)"
while [ "$port" = "$model_port" ]; do port="$(free_port)"; done
base="http://127.0.0.1:${port}"
start_server "$port" "$db" SOCIO_DEPLOYMENT_KIND=internal FEATURE_FLAGS=dashboards=on,metrics=on
wait_ready 30 "$base/api/auth/session" "$server_pid:$port" "$model_pid:$model_port"
# With metrics off, add-block checks that its routes answer 404 and passes
# without adding a block, so a server that didn't turn the flag on would pass
# here unseen. Its output must not take that path.
flag_scenarios=(add-block)
flag_out="$(mktemp)"
for s in "${flag_scenarios[@]}"; do
    echo "::group::ui-smoke: $s (metrics and dashboards on)"
    if ! node scripts/ui-smoke.mjs --base "$base" --scenario "$s" >"$flag_out" 2>&1; then
        echo "::error::ui-smoke scenario $s failed"
        failed=1
    elif grep -q 'metrics is off here' "$flag_out"; then
        echo "::error::ui-smoke scenario $s ran with metrics off"
        failed=1
    fi
    cat "$flag_out"
    echo "::endgroup::"
done
rm -f "$flag_out"

exit "$failed"
