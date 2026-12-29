/**
 * What `erden` is started through: a small Perl program that shuts the network
 * for itself, checks that it is shut, starts `erden` and stays to watch it.
 *
 * The app's container can't make a network namespace, so this is a seccomp
 * filter: it needs no privilege, every process started later inherits it, and
 * nothing can take it off. Perl is in the app's base image, as part of Debian.
 *
 * - No socket of any kind but netlink, which Node lists the network cards with.
 *   Not `io_uring` either, which could make one unseen.
 * - No reaching into another process: Erden runs as the server's own user, and
 *   could otherwise take one of its sockets.
 * - No open file or socket passed along but the standard three.
 *
 * Then it tries to open a socket, IPv4, IPv6 and local. If one opens, or any
 * step before failed, it stops there and `erden` never runs.
 *
 * While `erden` runs, ten times a second, it looks at two things, and stops
 * itself and all it started when one is wrong:
 * - The server is still there. A server that is killed can't stop anything.
 * - Their memory together. The kernel's own limit for a process leaves out
 *   memory it shares or maps from a file, and a container can't make a group with a limit.
 */

/** The program's exit status when it couldn't shut the network. */
export const UNCONFINED = 97;
/** And when the network was shut but there was no program to become. */
export const NO_PROGRAM = 98;

/** And when what it started was killed. */
const KILLED = 99;

/** Per processor: the kernel's number for it, and its numbers for the calls. */
const CALLS: Partial<Record<NodeJS.Architecture, Record<string, number>>> = {
    x64: { arch: 0xc000003e, socket: 41, ptrace: 101, prctl: 157, readv: 310, writev: 311, seccomp: 317 },
    arm64: { arch: 0xc00000b7, socket: 198, ptrace: 117, prctl: 167, readv: 270, writev: 271, seccomp: 277 },
};

const PROGRAM = String.raw`
use strict; use warnings;
my ($arch, $socket, $ptrace, $prctl, $readv, $writev, $seccomp, $server, $memory) = splice @ARGV, 0, 9;
sub stop { print STDERR "confine: $_[0]\n"; exit ${UNCONFINED} }
eval { require POSIX; 1 } or stop('no POSIX');
# A group of its own, which is what is measured and stopped.
setpgrp(0, 0) if getpgrp() != $$;
getpgrp() == $$ or stop('no group');
opendir(my $open, '/proc/self/fd') or stop('no /proc');
my @fds = grep { /^\d+$/ && $_ > 2 } readdir $open;
closedir $open;
POSIX::close($_) for @fds;
my ($ALLOW, $REFUSE, $KILL) = (0x7fff0000, 0x0005000d, 0x80000000);
my @denied = ($ptrace, $readv, $writev, 425, 438); # ..., io_uring_setup, pidfd_getfd
my @f = ([0x20, 0, 0, 4], [0x15, 1, 0, $arch], [0x06, 0, 0, $KILL], [0x20, 0, 0, 0]);
push @f, [0x35, 0, 1, 0x40000000], [0x06, 0, 0, $KILL]; # x32's calls
push @f, [0x15, 0, 1, $_], [0x06, 0, 0, $REFUSE] for @denied;
push @f, [0x15, 0, 3, $socket], [0x20, 0, 0, 16], [0x15, 1, 0, 16], [0x06, 0, 0, $REFUSE], [0x06, 0, 0, $ALLOW];
my $code = join '', map { pack 'SCCL', @$_ } @f;
my $filter = pack 'S x6 P', scalar(@f), $code;
syscall($prctl + 0, 38, 1, 0, 0, 0) == 0 or stop('no no-new-privileges');
syscall($seccomp + 0, 1, 0, $filter) == 0 or stop('no filter');
for my $family (2, 10, 1) {
    socket(my $made, $family, 1, 0) and stop("family $family still opens");
    $! == 13 or stop("family $family: $!");
}

sub held {
    my $kb = 0;
    opendir(my $all, '/proc') or return;
    for my $pid (grep { /^\d+$/ } readdir $all) {
        open(my $stat, '<', "/proc/$pid/stat") or next;
        my $line = <$stat> // next;
        $line =~ /^.*\) \S \d+ (\d+) /s && $1 == $$ or next;
        open(my $status, '<', "/proc/$pid/status") or next;
        /^(?:VmRSS|VmSwap):\s+(\d+)/ and $kb += $1 while <$status>;
    }
    return $kb * 1024;
}
$SIG{CHLD} = sub { }; # Ends the wait below at once.
my $erden = fork // stop('no process');
if (!$erden) {
    syscall($prctl + 0, 1, 9, 0, 0, 0); # Ends with this program, however that ends.
    { no warnings 'exec'; exec { $ARGV[0] } @ARGV; }
    POSIX::_exit(${NO_PROGRAM});
}
while (waitpid($erden, POSIX::WNOHANG()) == 0) {
    my $held = held();
    kill 'KILL', 0 if getppid() != $server || !defined $held || $held > $memory;
    select undef, undef, undef, 0.1;
}
exit($? & 127 ? ${KILLED} : $? >> 8);
`;

export interface Limits {
    /** Bytes of memory all its processes may hold together. */
    memory: number;
    /** Seconds of processor time each may use. */
    cpuSeconds: number;
    /** Bytes of any file it writes. */
    fileBytes: number;
}

/** `command` with the network shut and these limits, as the program to start and its arguments; undefined where that can't be done. */
export function confined(command: readonly string[], limits: Limits): [string, string[]] | undefined {
    const calls = process.platform === 'linux' ? CALLS[process.arch] : undefined;
    return (
        calls && [
            'prlimit',
            [
                `--data=${limits.memory}`,
                `--cpu=${limits.cpuSeconds}`,
                `--fsize=${limits.fileBytes}`,
                '--nofile=256',
                '--core=0',
                '--',
                'perl',
                '-e',
                PROGRAM,
                '--',
                ...[calls.arch, calls.socket, calls.ptrace, calls.prctl, calls.readv, calls.writev, calls.seccomp].map(
                    String,
                ),
                String(process.pid),
                String(limits.memory),
                ...command,
            ],
        ]
    );
}
