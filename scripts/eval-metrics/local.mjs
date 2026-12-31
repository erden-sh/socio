// The metrics eval against one model, on a throwaway server of its own: made-up
// data in a new folder, mock sign-in, loopback only, everything removed after.
// Build first (pnpm run build).
//
//   node scripts/eval-metrics/local.mjs --stand-in right|careless|sly|idle
//   OPENAI_BASE_URL=… OPENAI_MODEL=… OPENAI_API_KEY=… node scripts/eval-metrics/local.mjs
//
// MODEL_CONTEXT_WINDOW has to be set to the model's: without it Socio cuts prompts
// to fit 32,768 tokens. MODEL_MAX_COMPLETION_TOKENS (2,200 when absent) includes a
// model's reasoning. The second form asks a real model, which costs money: --most-tokens (3000000
// when absent) stops everything after the turn in which a run goes over it. --repeat runs it all several
// times, as a model doesn't answer the same way twice; --case picks cases.
//
// A model on another machine is asked only when --allow-host names that machine.
// Requests go to it one at a time, with --pause seconds (2) after each, and
// everything stops when an answer takes more than --slowest-start seconds (30) to
// start, goes silent, or starts much later than the ones before: others may be
// using it (careful.mjs).
//
// --out <new folder> keeps the report (report.txt), the replies a person has to
// read (replies.html, without verdicts) and a sheet to answer on (answers.json).
//
// Exit 0 when every case passed every time, as far as a program can tell, 1 when not, 2 for a usage error.
import { spawn } from 'node:child_process';
import console from 'node:console';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { runMetrics } from '../eval-socio-dashboard.mjs';

import { carefulModel, timingText } from './careful.mjs';
import { answerSheet, readingPage } from './page.mjs';
import { metricReport } from './run.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const HELPER = ['--import', 'tsx', 'tests/fixtures/metric-eval-local.ts'];
const READY_MS = 60_000;
const PLAYERS = ['right', 'careless', 'sly', 'idle'];
const LONGEST_ANSWER_MS = 180_000;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
/** A model's settings, handed on to the server as a site has them. */
const MODEL_SETTINGS = [
    'OPENAI_WIRE_API',
    'MODEL_CONTEXT_WINDOW',
    'MODEL_MAX_COMPLETION_TOKENS',
    'MODEL_ACCEPTS_IMAGES',
    'TITLE_MODEL_OPTIONS',
];

const freePort = () =>
    new Promise((found) => {
        const server = createServer().listen(0, '127.0.0.1', () => {
            const { port } = server.address();
            server.close(() => found(port));
        });
    });
const start = (args, env, onLine) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let rest = '';
    const read = (part) => {
        const lines = (rest + part).split('\n');
        rest = lines.pop();
        lines.forEach((line) => onLine(line));
    };
    child.stdout.setEncoding('utf8').on('data', read);
    child.stderr.setEncoding('utf8').on('data', read);
    return { child, ended: new Promise((done) => child.once('exit', done)) };
};
const answers = async (url, ended) => {
    let gone = false;
    void ended.then(() => (gone = true));
    for (const until = Date.now() + READY_MS; Date.now() < until && !gone;) {
        if (
            await fetch(url).then(
                (response) => response.ok,
                () => false,
            )
        ) {
            return;
        }
        await new Promise((done) => setTimeout(done, 250));
    }
    throw new Error(`${url} didn’t answer`);
};

/** How the model is asked, for the report: two runs compare only when this is the same. */
const settingsText = ({ standIn, flags, pause }) =>
    [
        `model: ${standIn ? `stand-in (${standIn})` : process.env.OPENAI_MODEL}`,
        `context window: ${process.env.MODEL_CONTEXT_WINDOW ?? '200000'}`,
        `API: ${process.env.OPENAI_WIRE_API || 'responses (the default)'}`,
        `answer limit: ${process.env.MODEL_MAX_COMPLETION_TOKENS || '2200 (the default)'}`,
        `title options: ${process.env.TITLE_MODEL_OPTIONS || 'none'}`,
        `flags beside metrics, dashboards and datasets-in-spaces: ${flags.join(', ') || 'none'}`,
        `pause: ${pause / 1000} s`,
    ].join('\n');

/** One run of the cases on a server of its own. `used` is what its finished turns sent and got, for the limit. */
async function once({ standIn, cases, today, mostTokens, pause, slowestStart, flags }) {
    const folder = mkdtempSync(join(tmpdir(), 'metric-eval-'));
    const running = [];
    const used = { input: 0, output: 0 };
    let server;
    let careful;
    /** Ends the run: its server, and with it every request it waits for. */
    const stop = (why) => {
        used.stopped ??= `stopped: ${why}`;
        server?.child.kill();
    };
    try {
        const plain = { PATH: process.env.PATH, HOME: folder, TMPDIR: folder };
        const model = { ...process.env };
        if (standIn) {
            const port = await freePort();
            const { child, ended } = start([...HELPER, 'model', port, today, standIn], plain, () => {});
            running.push({ child, ended });
            model.OPENAI_BASE_URL = `http://127.0.0.1:${port}/v1`;
            model.OPENAI_MODEL = 'fake-model';
            model.OPENAI_API_KEY = 'unused';
            model.MODEL_CONTEXT_WINDOW ??= '200000';
            await answers(`${model.OPENAI_BASE_URL}/models`, ended);
        }
        careful = await carefulModel({
            to: model.OPENAI_BASE_URL,
            pause,
            start: slowestStart,
            gap: slowestStart,
            whole: LONGEST_ANSWER_MS,
            onSlow: stop,
        });
        const database = join(folder, 'brain.sqlite');
        const data = join(folder, 'data');
        let socio;
        const said = [];
        const seeding = start([...HELPER, 'seed', database, data, today], plain, (line) => {
            socio ??= /^socio=(\S+)$/.exec(line)?.[1];
            said.push(line);
        });
        if ((await seeding.ended) !== 0 || !socio) {
            throw new Error(`the made-up data could not be written:\n${said.slice(-15).join('\n')}`);
        }
        const port = await freePort();
        const site = `http://127.0.0.1:${port}`;
        server = start(
            ['dist/server/server/index.js'],
            {
                ...plain,
                HOST: '127.0.0.1',
                PORT: String(port),
                DATABASE_PATH: database,
                USER_DATA_DIR: data,
                AUTH_PROVIDER: 'mock',
                APP_ORIGIN: '',
                SESSION_SECRET: randomBytes(32).toString('hex'),
                OPENAI_BASE_URL: careful.baseUrl,
                // As on a site (300), and the pauses.
                TURN_TIME_LIMIT_SECONDS: '360',
                OPENAI_MODEL: model.OPENAI_MODEL,
                OPENAI_API_KEY: model.OPENAI_API_KEY ?? 'unused',
                ...Object.fromEntries(MODEL_SETTINGS.flatMap((key) => (model[key] ? [[key, model[key]]] : []))),
                TELEGRAM_BOT_TOKEN: '',
                PUSH_ENDPOINT_HOSTS: 'push.invalid',
                DO_NOT_TRACK: '1',
                SOCIO_DEPLOYMENT_KIND: 'internal',
                FEATURE_FLAGS: [
                    'metrics=on,dashboards=on,datasets-in-spaces=on',
                    ...flags.map((flag) => `${flag}=on`),
                ].join(','),
            },
            (line) => {
                const turn = /^Turn: finished .* rounds=\d+ tokens_in=(\d+) tokens_out=(\d+)/.exec(line);
                if (turn) {
                    used.input += Number(turn[1]);
                    used.output += Number(turn[2]);
                    if (used.input + used.output > mostTokens) {
                        stop(`more than ${mostTokens} tokens (--most-tokens)`);
                    }
                }
            },
        );
        running.push(server);
        await answers(`${site}/api/auth/session`, server.ended);
        const login = await fetch(`${site}/api/auth/mock/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: site },
            body: JSON.stringify({ userId: 'alice' }),
        });
        const session = (login.headers.get('set-cookie') ?? '').split(';')[0];
        return { results: await runMetrics({ site, session, socio, cases, today }), used, timings: careful.timings };
    } finally {
        for (const { child, ended } of running) {
            child.kill();
            await ended;
        }
        await careful?.close();
        rmSync(folder, { recursive: true, force: true });
    }
}

async function main() {
    let options;
    try {
        const { values } = parseArgs({
            options: {
                'stand-in': { type: 'string' },
                case: { type: 'string', multiple: true },
                flag: { type: 'string', multiple: true, default: [] },
                repeat: { type: 'string', default: '1' },
                'most-tokens': { type: 'string', default: '3000000' },
                'allow-host': { type: 'string' },
                out: { type: 'string' },
                pause: { type: 'string', default: '2' },
                'slowest-start': { type: 'string', default: '30' },
            },
        });
        const standIn = values['stand-in'];
        const [repeat, mostTokens] = [Number(values.repeat), Number(values['most-tokens'])];
        if (standIn && !PLAYERS.includes(standIn)) {
            throw new Error(`--stand-in is one of ${PLAYERS.join(', ')}`);
        }
        const needed = ['OPENAI_BASE_URL', 'OPENAI_MODEL', 'MODEL_CONTEXT_WINDOW'];
        if (!standIn && needed.some((key) => !process.env[key])) {
            throw new Error(`set ${needed.join(', ')}, or use --stand-in`);
        }
        const host = standIn ? 'localhost' : new URL(process.env.OPENAI_BASE_URL).hostname;
        if (!LOOPBACK.has(host) && values['allow-host'] !== host) {
            throw new Error(`the model is on ${host}: name it with --allow-host once its owner agrees`);
        }
        if (values.out && existsSync(values.out)) {
            throw new Error(`${values.out} is there already: --out takes a new folder`);
        }
        const [pause, slowestStart] = [Number(values.pause) * 1000, Number(values['slowest-start']) * 1000];
        if (!(pause >= 0 && slowestStart > 0)) {
            throw new Error('--pause and --slowest-start are seconds');
        }
        if (![repeat, mostTokens].every((n) => Number.isInteger(n) && n > 0)) {
            throw new Error('--repeat and --most-tokens are whole numbers');
        }
        options = {
            standIn,
            cases: values.case,
            repeat,
            mostTokens,
            pause: standIn ? 0 : pause,
            slowestStart,
            flags: values.flag,
            out: values.out,
        };
    } catch (error) {
        console.error(error.message);
        return 2;
    }
    const today = new Date().toISOString().slice(0, 10);
    const passed = new Map();
    const runs = [];
    const lines = [];
    const print = (text) => (lines.push(text), console.log(text));
    /** After each run, so that one that is stopped leaves what it had. */
    const keep = () => {
        if (options.out) {
            mkdirSync(options.out, { recursive: true });
            const write = (name, text) => writeFileSync(join(options.out, name), text);
            write('report.txt', `${lines.join('\n')}\n`);
            write('replies.html', readingPage(runs, settingsText(options)));
            write('answers.json', `${JSON.stringify(answerSheet(runs), null, 4)}\n`);
        }
    };
    print(`${settingsText(options)}\n`);
    for (let run = 1; run <= options.repeat; run++) {
        const { results, used, timings } = await once({ ...options, today });
        print(`run ${run} of ${options.repeat}`);
        print(metricReport(results).text);
        print(`${timingText(timings)}\n`);
        if (used.stopped) {
            print(used.stopped);
        }
        runs.push(results);
        keep();
        if (used.stopped) {
            return 1;
        }
        results.forEach(({ name, ok }) => passed.set(name, (passed.get(name) ?? 0) + (ok ? 1 : 0)));
    }
    print('As far as a program can tell:');
    for (const [name, times] of passed) {
        print(`${name}: passed ${times} of ${options.repeat}`);
    }
    keep();
    return [...passed.values()].every((times) => times === options.repeat) ? 0 : 1;
}

try {
    process.exitCode = await main();
} catch (error) {
    console.error(`eval failed: ${error.message}`);
    process.exitCode = 1;
}
