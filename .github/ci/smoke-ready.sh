#!/usr/bin/env bash
# Helpers for smoke.sh: free loopback ports, and readiness that proves the
# server answering is this run's own. Sourced, not run. Linux only (reads
# /proc); the CI image has no ps or ss.

# A free loopback port, asked of the kernel. It is released before the
# caller binds it, so another process can still take it: wait_ready below
# checks that the expected process holds it.
free_port() {
    node -e "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})"
}

# True while the process runs. Not `kill -0`: an exited child stays a
# zombie (Z) until it is waited for, and kill -0 still succeeds on it.
proc_alive() {
    local state
    state="$(cat "/proc/$1/stat" 2>/dev/null || true)"
    state="${state##*) }"
    state="${state%% *}"
    [ -n "$state" ] && [ "$state" != Z ]
}

# True when process $1 holds the listening TCP socket on loopback port $2.
owns_port() {
    local pid="$1" hex inodes inode fd
    hex="$(printf '%04X' "$2")"
    # /proc/net/tcp: local address is field 2 (0100007F:PORT), state field 4
    # (0A = listen), inode field 10.
    inodes="$(awk -v p=":$hex" '$4 == "0A" && substr($2, length($2) - 4) == p { print $10 }' /proc/net/tcp /proc/net/tcp6 2>/dev/null)"
    [ -n "$inodes" ] || return 1
    for fd in /proc/"$pid"/fd/*; do
        for inode in $inodes; do
            [ "$(readlink "$fd" 2>/dev/null)" = "socket:[$inode]" ] && return 0
        done
    done
    return 1
}

# wait_ready <seconds> <url> <pid>:<port>...
# Waits until every pid holds its port and <url> answers 2xx. Fails at once
# if any of the processes exits first (its port was taken, or it failed to
# start), and after <seconds> otherwise. A server that answers on the port
# but isn't one of these processes never counts as ready.
wait_ready() {
    local seconds="$1" url="$2" deadline pair pid port held
    shift 2
    deadline=$((SECONDS + seconds))
    while :; do
        held=1
        for pair in "$@"; do
            pid="${pair%%:*}"
            port="${pair##*:}"
            if ! proc_alive "$pid"; then
                echo "A smoke process exited before the server was ready (process $pid, port $port); see its output above." >&2
                return 1
            fi
            owns_port "$pid" "$port" || held=0
        done
        if [ "$held" = 1 ] && curl -sf --max-time 2 "$url" >/dev/null 2>&1; then
            return 0
        fi
        if [ $SECONDS -ge $deadline ]; then
            echo "The server did not start in time (ports: $*)." >&2
            return 1
        fi
        sleep 0.2
    done
}
