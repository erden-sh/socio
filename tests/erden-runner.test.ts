// `erden check` as the server runs it: no network, no environment, limits, and nothing left behind.
import { spawn } from 'node:child_process';
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    symlinkSync,
    utimesSync,
    writeFileSync,
} from 'node:fs';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { confined, UNCONFINED } from '../src/server/erden/confine.js';
import { metricsProject, writtenProject, type ProjectFiles } from '../src/server/erden/project.js';
import { erdenPackage, ErdenRunner, type RunnerOptions } from '../src/server/erden/runner.js';

const LIMITS = { memory: 1 << 30, cpuSeconds: 30, fileBytes: 1 << 20 };
const good = () => metricsProject([], { prefix: 'acme', metrics: 'https://example.invalid/acme/metrics#' });

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'erden-runner-'));
    mkdirSync(join(dir, 'tmp'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs a confined command to its end. */
function run([command, args]: [string, string[]], passed?: Socket) {
    return new Promise<{ code: number | null; out: string }>((resolve, reject) => {
        const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe', ...(passed ? [passed] : [])] });
        let out = '';
        child.stdout!.on('data', (chunk) => (out += chunk));
        child.stderr!.on('data', (chunk) => (out += chunk));
        child.once('error', reject);
        child.once('close', (code) => resolve({ code, out }));
    });
}

const alive = (pid: string) =>
    existsSync(`/proc/${pid}/stat`) && !/ Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));

it('knows the package of each Linux', () => {
    expect(erdenPackage('linux', 'arm64', true)).toBe('@erden-sh/cli-linux-arm64');
    expect(erdenPackage('linux', 'x64', false)).toBe('@erden-sh/cli-linux-x64-musl');
    expect(erdenPackage('darwin', 'arm64', false)).toBe('@erden-sh/cli-darwin-arm64');
});

// Only Linux has the filter. Elsewhere nothing is run at all.
it.skipIf(process.platform === 'linux')('runs nothing where the network can’t be shut', async () => {
    expect(confined(['true'], LIMITS)).toBeUndefined();
    const runner = new ErdenRunner({ bin: '/bin/echo', tmp: dir });
    expect(await runner.check(good())).toEqual({ status: 'unavailable', reason: 'unconfined' });
});

describe.skipIf(process.platform !== 'linux')('the network, from inside', () => {
    /** Tries each way out in Perl, which makes the calls as they are, and says how each ended. */
    const TRY = `for my $f ([2,1],[2,2],[10,1],[10,2],[1,1],[17,3]) {
        print "$f->[0]/$f->[1] ", (socket(my $s, $f->[0], $f->[1], 0) ? 'open' : $!+0), "\\n" }`;
    const shut = ['2/1 13', '2/2 13', '10/1 13', '10/2 13', '1/1 13', '17/3 13', ''].join('\n');

    it('is shut for IPv4, IPv6 and local sockets, and in a child process', async () => {
        const control = await run(['perl', ['-e', TRY]]);
        expect(control.out).toContain('2/1 open\n2/2 open\n');
        expect(await run(confined(['perl', '-e', TRY], LIMITS)!)).toEqual({ code: 0, out: shut });
        const child = ['perl', '-e', 'exit(system(@ARGV) >> 8)', 'perl', '-e', TRY];
        expect(await run(confined(child, LIMITS)!)).toEqual({ code: 0, out: shut });
    });

    it('is shut for Node, which can still start', async () => {
        const script = `const net = require('node:net'), os = require('node:os'); os.networkInterfaces();
            for (const host of ['127.0.0.1', '::1']) net.connect(9, host).on('error', (e) => console.log(e.code));`;
        expect(await run(confined([process.execPath, '-e', script], LIMITS)!)).toEqual({
            code: 0,
            out: 'EACCES\nEACCES\n',
        });
    });

    it('doesn’t come in through a socket that was already open', async () => {
        const got: string[] = [];
        const server = createServer((socket) => socket.on('data', (data) => got.push(String(data))));
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
        await new Promise((resolve) => socket.once('connect', resolve));
        const write = ['perl', '-e', 'my $s; open($s, ">&=", 3) ? print $s "out" : print "closed ", $!+0'];
        try {
            await run(['perl', write.slice(1)], socket);
            await expect.poll(() => got).toEqual(['out']);
            expect(await run(confined(write, LIMITS)!, socket)).toEqual({ code: 0, out: 'closed 9' });
            expect(got).toEqual(['out']);
        } finally {
            socket.destroy();
            await new Promise((resolve) => server.close(resolve));
        }
    });

    // The kernel's limit for a process counts neither of these.
    it.each(['shared', 'file'])('stops one whose memory goes over, a %s mapping too', async (how) => {
        const x64 = process.arch === 'x64';
        // `mmap`, then `getrandom` into each page of it.
        const hold = `use strict; my ($how, $file) = @ARGV; my $n = 16 << 20;
            for my $i (1 .. 4) {
                my ($flags, $fd, $f) = (0x21, -1);
                if ($how eq 'file') { open($f, '+>', "$file$i") or die $!; truncate $f, $n; ($flags, $fd) = (1, fileno $f) }
                my $at = syscall(${x64 ? 9 : 222}, 0, $n, 3, $flags, $fd, 0); $at > 0 or die "map $!";
                for (my $p = 0; $p < $n; $p += 4096) { syscall(${x64 ? 318 : 278}, $at + $p, 1, 0) == 1 or die "fill $!" }
            }
            $| = 1; print "held\\n"; sleep 2; print "still here"`;
        const command = ['perl', '-e', hold, how, join(dir, 'map')];
        const limits = { ...LIMITS, fileBytes: 32 << 20 };
        expect(await run(confined(command, limits)!)).toEqual({ code: 0, out: 'held\nstill here' });
        const { code, out } = await run(confined(command, { ...limits, memory: 32 << 20 })!);
        expect(code).toBeNull();
        expect(out).not.toContain('still here');
    });

    it('stops all it started when the server is killed', async () => {
        const script = join(dir, 'server.mts');
        writeFileSync(
            script,
            `import { spawn } from 'node:child_process';
            import { confined } from ${JSON.stringify(join(process.cwd(), 'src/server/erden/confine.ts'))};
            const [command, args] = confined(['sh', '-c', 'sleep 60 & echo $!; wait'], ${JSON.stringify(LIMITS)})!;
            spawn(command, args, { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
            setInterval(() => undefined, 1000);`,
        );
        const server = spawn(process.execPath, ['--import', 'tsx', script], { stdio: ['ignore', 'pipe', 'inherit'] });
        const pid = String(await new Promise((resolve) => server.stdout.once('data', resolve))).trim();
        expect(alive(pid)).toBe(true);
        server.kill('SIGKILL');
        await expect.poll(() => alive(pid), { timeout: 3_000 }).toBe(false);
    });

    it('runs nothing when the filter is accepted and does nothing', async () => {
        const [command, args] = confined(['/bin/echo', 'ran'], LIMITS)!;
        // In the place of `seccomp`, a call that always says yes: `sched_yield`.
        const yes = { x64: ['317', '24'], arm64: ['277', '124'] }[process.arch as 'x64' | 'arm64'];
        const [seccomp, yields] = yes!;
        expect(args.filter((arg) => arg === seccomp)).toHaveLength(1);
        const { code, out } = await run([command, args.map((arg) => (arg === seccomp ? yields! : arg))]);
        expect({ code, out }).toEqual({ code: UNCONFINED, out: 'confine: family 2 still opens\n' });
    });
});

describe.skipIf(process.platform !== 'linux')('a check', () => {
    /** A stand-in for `erden`: `$1` is the command, `$2` the project's folder. */
    const program = (check: string) => {
        const bin = join(dir, 'erden');
        writeFileSync(bin, `#!/bin/sh\n[ "$1" = install ] && exit 0\n${check}\n`);
        chmodSync(bin, 0o755);
        return bin;
    };
    const UNFINISHED = {
        status: 'failed',
        unfinished: true,
        problems: [{ message: 'Erden couldn’t finish checking this project.' }],
    };
    const PASS = `echo '{"schema":"erden.check-report/v1","outcome":"passed"}'`;
    const runner = (options: RunnerOptions = {}) => new ErdenRunner({ tmp: join(dir, 'tmp'), ...options });
    const marked = (): ProjectFiles => ({ ...good(), 'mark.ttl': '' });
    const left = () => readdirSync(join(dir, 'tmp'));

    it(`passes and fails by the real erden on ${process.platform} ${process.arch}, and leaves no file`, async () => {
        const real = runner();
        expect(await real.check(good())).toEqual({ status: 'passed' });
        const files = good();
        files['metrics.ttl'] += 'acme:x a an:Flow ; rdfs:label "X" ; an:meaning "X." ; an:definition "{}" .\n';
        expect(await real.check(files)).toEqual({
            status: 'failed',
            problems: [
                {
                    kind: 'rule_broken',
                    about: 'https://example.invalid/acme/metrics#x',
                    path: 'https://socio.sh/ontology/analytics#unit',
                    rule: 'https://socio.sh/ontology/analytics#MetricShape',
                    message: 'Declare the metric’s unit: money, count, percent or number.',
                },
            ],
        });
        // Erden can't read this one, and says so with the status it has for its own troubles.
        files['metrics.ttl'] += 'acme:y a';
        expect(await real.check(files)).toEqual({
            status: 'failed',
            problems: [expect.objectContaining({ kind: 'not_turtle', file: 'metrics.ttl', line: expect.any(Number) })],
        });
        expect(left()).toEqual([]);
    });

    describe('of a project people wrote', () => {
        const NS = 'https://example.com/words#';
        const PREFIXES = `@prefix : <${NS}> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix sh: <http://www.w3.org/ns/shacl#> .
`;
        const words = `${PREFIXES}:Product a owl:Class .
:Service a owl:Class ; owl:disjointWith :Product .
:price a owl:DatatypeProperty ; rdfs:domain :Product ; rdfs:range <http://www.w3.org/2001/XMLSchema#decimal> .
:pen a :Product ; rdfs:label "Pen" .
`;
        const rule = (more: string) => `${words}:Rule a sh:NodeShape ; sh:targetClass :Product ; ${more} .\n`;
        const check = (files: Record<string, string>, namespace = NS) =>
            runner().check(writtenProject(files, namespace), { notes: true });

        it.each([
            ['nothing', {}],
            ['words alone', { 'words.ttl': words }],
            [
                'words and a rule',
                { 'w.ttl': words, 'w.shapes.ttl': rule('sh:property [ sh:path rdfs:label ; sh:minCount 1 ]') },
            ],
        ])('passes %s', async (_, files) => {
            expect(await check(files)).toEqual({ status: 'passed' });
        });

        it.each(['https://example.com/', 'https://example.com//', 'https://example.com:8080/~a/b#'])(
            'takes %s for its words',
            async (namespace) => {
                expect(await check({ 'w.ttl': words.replaceAll(NS, namespace) }, namespace)).toEqual({
                    status: 'passed',
                });
            },
        );

        it.each<[string, string, string, object]>([
            [
                'a rule broken without words of its own',
                '',
                'sh:property [ sh:path :price ; sh:minCount 1 ]',
                {
                    kind: 'rule_broken',
                    about: `${NS}pen`,
                    rule: `${NS}Rule`,
                    message: expect.not.stringContaining('without a message'),
                },
            ],
            ['a rule nothing shows to work', '', 'sh:node :Rule', { kind: 'rule_untested', rule: `${NS}Rule` }],
            [
                'a rule that isn’t one',
                '',
                'sh:property [ sh:path rdfs:label ; sh:minCount "x" ]',
                {
                    kind: 'rule_invalid',
                    why: expect.stringMatching(/^(?!A rule).*minCount/),
                    message: expect.stringMatching(/^A rule can’t be read: .*minCount/),
                },
            ],
            [
                'a property that says neither what it is said of nor what it holds',
                ':color a owl:DatatypeProperty .',
                '',
                { kind: 'property_incomplete', about: `${NS}color` },
            ],
            [
                'a property that doesn’t say what it is said of',
                ':color a owl:DatatypeProperty ; rdfs:range <http://www.w3.org/2001/XMLSchema#string> .',
                '',
                {
                    kind: 'property_no_domain',
                    about: `${NS}color`,
                    message: 'This property doesn’t say what it’s said of (rdfs:domain).',
                },
            ],
            [
                'a property that doesn’t say what it holds',
                ':color a owl:DatatypeProperty ; rdfs:domain :Product .',
                '',
                {
                    kind: 'property_no_range',
                    about: `${NS}color`,
                    message: 'This property doesn’t say what it holds (rdfs:range).',
                },
            ],
            [
                'somebody else’s word',
                ':pen a <https://other.example/x#T> .',
                '',
                { kind: 'term_unknown', about: 'https://other.example/x#T' },
            ],
            ['a contradiction', ':pen a :Service .', '', { kind: 'contradiction' }],
            [
                'a value of another kind',
                ':pen :price "x"^^<http://www.w3.org/2001/XMLSchema#decimal> .',
                '',
                { kind: 'unresolved' },
            ],
            ['Turtle Erden can’t read', `<${NS}a b> a :Product .`, '', { kind: 'not_turtle', file: 'w.ttl', line: 9 }],
        ])('says %s', async (_, more, shape, problem) => {
            const files = { 'w.ttl': words + more, ...(shape ? { 'w.shapes.ttl': rule(shape) } : {}) };
            expect(await check(files)).toEqual({ status: 'failed', problems: [expect.objectContaining(problem)] });
        });

        it('passes a property nothing declares with a note of where it is, and notes no problem twice', async () => {
            const note = { kind: 'property_undeclared', about: `${NS}prise`, file: 'w.ttl', line: 9 };
            expect(await check({ 'w.ttl': `${words}:pen :prise 2 .` })).toEqual({
                status: 'passed',
                notes: [{ ...note, message: expect.stringContaining('misspelled') }],
            });
            expect(await check({ 'w.ttl': `${words}:pen :prise 2 ; <https://other.example/x#p> 3 .` })).toEqual({
                status: 'failed',
                problems: [expect.objectContaining({ kind: 'term_unknown', about: 'https://other.example/x#p' })],
                notes: [expect.objectContaining(note)],
            });
        });

        it('notes a rule about a class nothing declares, and all the others with nothing to check in one line', async () => {
            const about = (...targets: string[]) =>
                targets
                    .map(
                        (target, i) =>
                            `:R${i} a sh:NodeShape ; ${target} ; sh:property [ sh:path rdfs:label ; sh:minCount 1 ] .\n`,
                    )
                    .join('');
            const notes = async (words: string, ...targets: string[]) => {
                const answer = await check({ 'w.ttl': words, 'w.shapes.ttl': `${PREFIXES}${about(...targets)}` });
                expect(answer).toMatchObject({ status: 'passed' });
                return ((answer as { notes?: object[] }).notes ?? []) as Array<{ kind: string; about?: string }>;
            };
            expect(await notes(words, 'sh:targetClass :Produkt', 'sh:targetClass :Product')).toEqual([
                {
                    kind: 'class_undeclared',
                    about: `${NS}Produkt`,
                    rule: `${NS}R0`,
                    message: 'This rule is about “Produkt”, which nothing here declares.',
                },
            ]);
            // However the rule is laid out, its target isn't a declaration. The program starts for each check, which
            // takes most of a second, so the ways to write something share one, each with a class of its own.
            const spaces = ['  ', '\n        ', ' # which one?\n    ', '\n# a note: it\n'];
            const spaced = await notes(words, ...spaces.map((space, i) => `sh:targetClass :Produkt${i}${space}`));
            expect(spaced.map(({ kind, about }) => [kind, about]).sort()).toEqual(
                spaces.map((_, i) => ['class_undeclared', `${NS}Produkt${i}`]),
            );
            // Declared one way or another, or not a class: nothing says that it is a mistake.
            const more = ':Old a rdfs:Class .\n:Pen rdfs:subClassOf :Product .\n';
            const idle = ['Service', 'Old', 'Pen'].map((name) => `sh:targetClass :${name}`);
            idle.push('sh:targetSubjectsOf :colr', 'sh:targetClass owl:Restriction');
            expect(await notes(words + more, ...idle)).toEqual([
                { kind: 'rule_idle', message: expect.stringContaining('none of yet') },
            ]);
            // Declared among the rules, in any way Turtle has to begin a statement.
            const RDFS = 'http://www.w3.org/2000/01/rdf-schema#';
            const ways = [
                ':Here0 # a class\n  a owl:Class .',
                ':Here1 a<http://www.w3.org/2002/07/owl#Class> .',
                `:Here2 <${RDFS}subClassOf> :Product .`,
                `:Here3<${RDFS}subClassOf>:Product .`,
                `<${NS}Here4> rdfs:subClassOf :Product .`,
                `@prefix rdfs.vocab: <${RDFS}> .\n:Here5 rdfs.vocab:subClassOf :Product .`,
                `@prefix a: <${RDFS}> .\n:Here6 a:subClassOf :Product .`,
                `@prefix : <${RDFS}> .\n<${NS}Here7> :subClassOf <${NS}Product> .`,
            ];
            // Each in a file with its own rule, which names the class before.
            const among = Object.fromEntries(
                ways.map((way, i) => {
                    const own = about(`sh:targetClass :Here${i}`).replace(':R0', `:Own${i}`);
                    return [`way${i}.shapes.ttl`, `${PREFIXES}${own}${way}\n`];
                }),
            );
            expect(await check({ 'w.ttl': words, ...among })).toEqual({
                status: 'passed',
                notes: [expect.objectContaining({ kind: 'rule_idle' })],
            });
            // A rule about one node is checked, whether anything else names that node or not.
            const node = { 'w.shapes.ttl': `${PREFIXES}${about('sh:targetNode :nobody')}` };
            expect(await check({ 'w.ttl': words, ...node })).toEqual({
                status: 'failed',
                problems: [
                    expect.objectContaining({ kind: 'rule_broken', about: `${NS}nobody` }),
                    expect.objectContaining({ kind: 'rule_untested', rule: `${NS}R0` }),
                ],
            });
        }, 30_000);

        it('doesn’t call one wrong that is only too much to check', async () => {
            const chain = Array.from({ length: 1000 }, (_, i) => `:C${i + 1} a owl:Class ; rdfs:subClassOf :C${i} .\n`);
            expect(await check({ 'w.ttl': `${words}:C0 a owl:Class .\n${chain.join('')}:deep a :C1000 .` })).toEqual(
                UNFINISHED,
            );
        }, 40_000);
    });

    it('passes under any umask, and through a linked temporary folder', async () => {
        symlinkSync(join(dir, 'tmp'), join(dir, 'link'));
        const before = process.umask(0o077);
        try {
            expect(await runner({ tmp: join(dir, 'link') }).check(good())).toEqual({ status: 'passed' });
        } finally {
            process.umask(before);
        }
    });

    it.each([
        ['runs too long', 'sleep 60'],
        ['prints too much', `head -c 3000000 /dev/zero | tr '\\0' ' '; echo '{"outcome":"passed"}'; exit 0`],
        ['crashes', 'kill -9 $$'],
        ['answers nothing that can be read', 'echo hello'],
    ])('fails a project that %s, when another one passes', async (_, trouble) => {
        const bin = program(`[ -e "$2/mark.ttl" ] && { ${trouble}; exit 3; }\n${PASS}`);
        const one = runner({ bin, timeoutMs: 1_500, maxOutput: 1 << 20 });
        // Not as a fault in it: nobody knows of one.
        expect(await one.check(marked())).toEqual(UNFINISHED);
        expect(left()).toEqual([]);
    });

    it.each([
        ['passed', 0, { schema: 'erden.check-report/v2', outcome: 'passed' }],
        ['failed', 1, { schema: 'erden.check-report/v2', outcome: 'failed', stages: {} }],
        ['failed', 1, { outcome: 'failed', stages: {} }],
    ])(
        'takes a report of a form it doesn’t know for no answer, and never for a fault: %s, exit %i',
        async (_, code, report) => {
            const lines: string[] = [];
            const bin = program(`echo '${JSON.stringify(report)}'; exit ${code}`);
            const one = runner({ bin, log: (line) => void lines.push(line) });
            expect(await one.check(good())).toEqual({ status: 'unavailable', reason: 'unknown' });
            expect(lines).toEqual([
                "Erden checks can't run: erden’s report isn’t erden.check-report/v1, the one this server reads.",
            ]);
        },
    );

    it('calls no name a mistake that nobody could look for in time, and lets the next check go meanwhile', async () => {
        const shape = { targetCount: 0, targetKind: 'targetClass', targetTerm: 'https://example.com/w#Produkt' };
        const report = {
            schema: 'erden.check-report/v1',
            outcome: 'passed',
            stages: { shacl: { details: { shapes: [shape] } } },
        };
        const asked: (readonly string[])[] = [];
        const answers: ((known?: ReadonlySet<string>) => void)[] = [];
        const one = runner({
            bin: program(`echo '${JSON.stringify(report)}'`),
            names: (files, names) => {
                expect(Object.keys(files)).not.toContain('erden.config.json');
                asked.push(names);
                return new Promise((resolve) => answers.push(resolve));
            },
        });
        const kinds = async (check: ReturnType<typeof one.check>) => {
            const answer = await check;
            return answer.status === 'passed' && answer.notes?.map(({ kind }) => kind);
        };
        const first = kinds(one.check(good(), { notes: true }));
        await expect.poll(() => answers.length).toBe(1);
        // Its notes wait for the names, and nobody for them.
        expect(await one.check(good(), { urgent: true })).toEqual({ status: 'passed' });
        const second = kinds(one.check(good(), { notes: true }));
        await expect.poll(() => answers.length).toBe(2);
        answers[0]!();
        answers[1]!(new Set());
        expect(await first).toEqual(['rule_idle']);
        expect(await second).toEqual(['class_undeclared']);
        expect(asked).toEqual([['Produkt'], ['Produkt']]);
    });

    it('is unavailable where erden is missing or never works, and says why once', async () => {
        const lines: string[] = [];
        const log = (line: string) => void lines.push(line);
        const missing = runner({ bin: join(dir, 'nothing'), log });
        expect(await missing.check(good())).toEqual({ status: 'unavailable', reason: 'missing' });
        expect(await missing.check(good())).toEqual({ status: 'unavailable', reason: 'missing' });
        const broken = runner({ bin: program('exit 3'), log });
        expect(await broken.check(good())).toEqual({ status: 'unavailable', reason: 'broken' });
        expect(lines).toEqual([
            "Erden checks can't run: the erden program isn’t installed on this server.",
            "Erden checks can't run: erden doesn’t work on this server.",
        ]);
        expect(left()).toEqual([]);
    });

    it('ends a turn in time for both projects, and starts no other in it', async () => {
        const at = join(dir, 'at');
        const bin = program(`echo run >> ${at}; sleep 60`);
        const one = runner({ bin, timeoutMs: 600, goodTimeoutMs: 900, log: () => undefined });
        const start = performance.now();
        const answers = await Promise.all([one.check(marked()), one.check(marked())]);
        const broken = { status: 'unavailable', reason: 'broken' };
        expect(answers).toEqual([broken, broken]);
        expect(readFileSync(at, 'utf8')).toBe('run\n'.repeat(4));
        const took = performance.now() - start;
        expect(took).toBeGreaterThanOrEqual(2_900);
        expect(took).toBeLessThan(6_000);
    });

    it('gives the known good project its whole time after one that used all of its own', async () => {
        const bin = program(`[ -e "$2/mark.ttl" ] && sleep 60\nsleep 0.5\n${PASS}`);
        const one = runner({ bin, timeoutMs: 400, goodTimeoutMs: 10_000 });
        expect((await one.check(marked())).status).toBe('failed');
    });

    it('gives erden nothing of the server’s environment', async () => {
        const seen = join(dir, 'env');
        process.env.ERDEN_TEST_SECRET = 'made-up';
        try {
            await runner({ bin: program(`env > ${seen}; ${PASS}`) }).check(good());
        } finally {
            delete process.env.ERDEN_TEST_SECRET;
        }
        const env = readFileSync(seen, 'utf8');
        expect(env).not.toContain('made-up');
        expect(env).toContain('ERDEN_TELEMETRY_DISABLED=1');
    });

    it('stops what a check left running', async () => {
        const pid = join(dir, 'pid');
        const bin = program(`sleep 60 >/dev/null & echo $! > ${pid}; ${PASS}`);
        expect(await runner({ bin }).check(good())).toEqual({ status: 'passed' });
        await expect.poll(() => alive(readFileSync(pid, 'utf8').trim())).toBe(false);
    });

    it('runs one at a time, lets a few wait, and refuses the rest', async () => {
        const at = join(dir, 'at');
        const one = runner({
            bin: program(`echo start >> ${at}; sleep 0.3; echo end >> ${at}; ${PASS}`),
            maxWaiting: 1,
            keptForUrgent: 0,
        });
        const answers = await Promise.all([1, 2, 3].map(() => one.check(good())));
        expect(answers.map((answer) => answer.status)).toEqual(['passed', 'passed', 'busy']);
        expect(readFileSync(at, 'utf8')).toBe('start\nend\nstart\nend\n');
        const slow = runner({ bin: program(`sleep 1; ${PASS}`), waitMs: 100 });
        const [first, second] = await Promise.all([slow.check(good()), slow.check(good())]);
        expect([first!.status, second!.status]).toEqual(['passed', 'busy']);
    });

    it('lets urgent ones go first, and always finds them room', async () => {
        const order: string[] = [];
        const bin = program(`sleep 0.1; ${PASS}`);
        const one = runner({ bin, maxWaiting: 4, keptForUrgent: 2 });
        const ask = (name: string, urgent: boolean) =>
            one.check(good(), { urgent }).then(({ status }) => void order.push(`${name} ${status}`));
        const all = [ask('running', false), ask('check 1', false), ask('check 2', false), ask('check 3', false)];
        all.push(ask('publish 1', true), ask('publish 2', true));
        // All four places are taken: the last check gives up its own, then the other one.
        all.push(ask('publish 3', true), ask('publish 4', true), ask('publish 5', true));
        await Promise.all(all);
        expect(order).toEqual([
            'check 3 busy',
            'check 2 busy',
            'check 1 busy',
            'publish 5 busy',
            'running passed',
            'publish 1 passed',
            'publish 2 passed',
            'publish 3 passed',
            'publish 4 passed',
        ]);
        // With nobody urgent, a check has its turn.
        await Promise.all([ask('running', false), ask('check', false), ask('publish', true)]);
        expect(order.slice(-3)).toEqual(['running passed', 'publish passed', 'check passed']);
    });

    it('stops with the server', async () => {
        const one = runner({ bin: program('sleep 60') });
        const answers = Promise.all([one.check(good()), one.check(good())]);
        setTimeout(() => one.close(), 300);
        const closed = { status: 'busy' };
        expect(await answers).toEqual([closed, closed]);
        expect(await one.check(good())).toEqual(closed);
        expect(left()).toEqual([]);
    });

    it('takes plain names in one folder, and only so much', async () => {
        const one = runner({ bin: program(PASS) });
        await expect(one.check({ '../up.ttl': '' })).rejects.toThrow('plain names');
        const big = await one.check({ 'a.ttl': 'x'.repeat(5 << 20) });
        expect(big).toEqual(UNFINISHED);
    });

    it('removes what a server that died left, not what another one uses', async () => {
        for (const name of ['socio-erden-old', 'socio-erden-new', 'other']) {
            mkdirSync(join(dir, 'tmp', name));
        }
        const before = new Date(Date.now() - 2 * 3_600_000);
        utimesSync(join(dir, 'tmp', 'socio-erden-old'), before, before);
        utimesSync(join(dir, 'tmp', 'other'), before, before);
        await runner({ bin: program(PASS) }).check(good());
        expect(left().sort()).toEqual(['other', 'socio-erden-new']);
    });
});
