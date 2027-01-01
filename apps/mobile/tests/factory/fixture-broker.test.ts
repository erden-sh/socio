import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { parkedLine, windowLine } from '../../src/factory/accounts-view';
import { createFixtureBroker, fixtureAnswers } from '../../src/factory/dev/fixture-broker';
import { groupLine, transcriptRows } from '../../src/factory/transcript-view';
import { readAccounts } from '../../src/net/factory/accounts';
import { loadChat, readChat, sendMessage } from '../../src/net/factory/chat';
import { readMachines } from '../../src/net/factory/machines';
import { showsRawId } from '../../src/net/factory/names';
import { readProjects } from '../../src/net/factory/projects';
import { loadSessions, loadSessionText, readSessions } from '../../src/net/factory/sessions';
import {
    createTranscriptReader,
    loadTranscriptImage,
    loadTranscriptPage,
    readTranscript,
} from '../../src/net/factory/transcript';
import {
    acknowledgeResult,
    answerQuestion,
    BrokerError,
    decideApproval,
    loadApprovalDetail,
    loadWaiting,
    readApprovalDetail,
    readWaiting,
    type WaitingApproval,
    type WaitingQuestion,
    type WaitingResult,
} from '../../src/net/factory/waiting';
import { cancelTask, loadWork, readWork, startTask } from '../../src/net/factory/work';

// The fixture broker the simulator screenshots use: its data is what the real parsers accept, and only a
// development build can reach it.

const NOW = Date.UTC(2026, 11, 11, 9, 41);
const SRC = join(import.meta.dirname, '../../src');

describe('the fixtures', () => {
    const answers = fixtureAnswers(NOW);

    it('are what the app reads from a broker, every list with something in it', () => {
        expect(readWaiting(answers.waiting).items.map((item) => item.type)).toEqual([
            'question',
            'approval',
            'question',
            'question',
            'result',
            'result',
            'result',
        ]);
        expect(readWork(answers.work).tasks.length).toBeGreaterThan(3);
        expect(readAccounts(answers.accounts).accounts.map((account) => account.status)).toContain('limited');
        expect(readSessions(answers.sessions).sessions.map((session) => session.state)).toEqual([
            'needs-you',
            'working',
            'needs-you',
            // s-5: Claude Code's own prompt is open on the computer (socio-231).
            'needs-you',
            'idle',
        ]);
        const machines = readMachines(answers.live);
        expect(machines.shown && machines.machines.map((machine) => machine.state)).toEqual([
            'ok',
            'ok',
            'unreachable',
        ]);
        const projects = readProjects(answers.projects);
        expect(projects.available && projects.projects.length).toBe(4);
        expect(readApprovalDetail(answers.approvals[41]).id).toBe(41);
        const approval = readWaiting(answers.waiting).items.find((item) => item.type === 'approval');
        // Seconds, as the broker sends them: 12 minutes waited, not 12,000.
        expect(approval?.type === 'approval' && approval.waited).toBe(720);
        // An interactive session's permission request, question and form, each naming its session.
        const asked = readWaiting(answers.waiting).sessionApprovals;
        expect(asked.map((item) => [item.session, item.questions === null, item.form === null])).toEqual([
            ['s-1', true, true],
            ['s-3', false, true],
            ['s-4', true, false],
        ]);
        for (const item of asked) {
            expect(readApprovalDetail(answers.approvals[item.id as 42 | 43 | 44])).toMatchObject({
                task: null,
                session: item.session,
            });
        }
        for (const chat of Object.values(answers.chats)) {
            expect(readChat(chat).items.length).toBeGreaterThan(0);
        }
    });

    it('name things in words: no label, goal or name is an id', () => {
        const words = [
            ...readWaiting(answers.waiting).items.flatMap((item) => [item.label, item.goal, item.text]),
            ...readSessions(answers.sessions).sessions.flatMap((session) => [session.name, session.label]),
        ];
        for (const word of words) {
            expect(showsRawId(word), word).toBe(false);
        }
    });

    it('read in the units each route uses: resets and resumes come out in minutes and hours, not years', () => {
        const { accounts, now } = readAccounts(answers.accounts);
        const lines = accounts.flatMap((account) => [
            windowLine('5-hour', account.pct5h, account.resets5h, now),
            windowLine('Weekly', account.pct7d, account.resets7d, now),
            ...account.parked.map((parked) => parkedLine('Draft', parked.reason, parked.until, now)),
        ]);
        expect(lines).toContain('5-hour: 100% · resets in 47 min');
        for (const line of lines) {
            const hours = /in (\d+) h/.exec(line);
            expect(hours === null || Number(hours[1]) <= 7 * 24, line).toBe(true);
        }
    });

    it('count back from the moment asked', () => {
        const later = readWaiting(fixtureAnswers(NOW + 60_000).waiting);
        expect(later.now - later.items[0]!.at).toBe(4 * 60_000);
    });
});

describe('the fixture broker', () => {
    it("answers the app's own loads, and a route it lacks with 404", async () => {
        const broker = createFixtureBroker(() => NOW);
        expect((await loadWaiting(broker)).items).toHaveLength(7);
        expect((await loadSessions(broker)).sessions).toHaveLength(5);
        expect(await loadSessionText(broker, { id: 's-1' })).toContain('TestFlight build');
        const missing = await broker.fetch('https://factory.example/api/nothing', {});
        expect(missing.status).toBe(404);
    });

    it("takes every write through the app's own calls, and changes nothing", async () => {
        const broker = createFixtureBroker(() => NOW);
        const items = (await loadWaiting(broker)).items;
        const question = items.find((item): item is WaitingQuestion => item.type === 'question')!;
        const approval = items.find((item): item is WaitingApproval => item.type === 'approval')!;
        const result = items.find((item): item is WaitingResult => item.type === 'result')!;
        await answerQuestion(broker, question, 'Stack');
        await decideApproval(broker, approval, 'allow', 'checked the diff');
        await acknowledgeResult(broker, result);
        await sendMessage(broker, 't-ada-1', 'Go on.');
        const work = await loadWork(broker);
        await cancelTask(broker, work.tasks[0]!);
        expect(await startTask(broker, { profile: 'Ada', cwd: '/home/ada/code/web', goal: 'Try it' })).toBe('t-new-1');
        expect((await loadWaiting(broker)).items).toHaveLength(7);
    });

    it('answers each detail for the identity asked, and 404 for one it lacks', async () => {
        const broker = createFixtureBroker(() => NOW);
        const goals = await Promise.all(
            (await loadWork(broker)).tasks.map(async (task) => [task.goal, (await loadChat(broker, task.id)).goal]),
        );
        for (const [listed, chatted] of goals) {
            expect(chatted).toBe(listed);
        }
        const texts = await Promise.all(['s-1', 's-2', 's-3', 's-4'].map((id) => loadSessionText(broker, { id })));
        expect(new Set(texts).size).toBe(4);
        expect((await loadApprovalDetail(broker, 41)).input).toContain(
            '"command": "git push origin gates/arm64-images"',
        );
        await expect(loadApprovalDetail(broker, 99)).rejects.toBeInstanceOf(BrokerError);
        await expect(loadSessionText(broker, { id: 's-9' })).rejects.toBeInstanceOf(BrokerError);
        await expect(loadChat(broker, 't-none')).rejects.toBeInstanceOf(BrokerError);
    });

    it('pages a chat from its cursor', async () => {
        const broker = createFixtureBroker(() => NOW);
        expect((await loadChat(broker, 't-ada-1')).items.map((item) => item.id)).toEqual([1, 2, 3]);
        expect((await loadChat(broker, 't-ada-1', 2)).items.map((item) => item.id)).toEqual([3]);
    });
});

describe("the fixture sessions' transcripts", () => {
    it('are a transcript for every session, each item one the app reads', () => {
        const answers = fixtureAnswers(NOW);
        for (const session of readSessions(answers.sessions).sessions) {
            const page = readTranscript(answers.transcripts[session.id]);
            expect(page.unreadable, session.id).toBe(0);
            expect(page.items.length, session.id).toBeGreaterThan(0);
            expect(page.name).toBe(session.name);
        }
    });

    it("show the board's rows: commands, a read, edits with their counts, a failed command, a running one", () => {
        const answers = fixtureAnswers(NOW);
        const rows = (session: string) =>
            transcriptRows(readTranscript(answers.transcripts[session]).items).flatMap((row) =>
                row.kind === 'tools' ? [`${row.group.title} | ${groupLine(row.group)}`] : [],
            );
        expect(rows('s-1')).toEqual([
            'Ran 3 commands | pnpm icon:render --pose rest · 1 min',
            'Read a file | app.config.ts',
            'Edited 2 files | app.config.ts, README.md',
            'Read a file | icon.png',
            'Ran a command | pnpm gate · 4 s · 1 failed',
        ]);
        expect(rows('s-2')).toEqual(['Ran a command | gate --runner arm · running']);
        const edits = transcriptRows(readTranscript(answers.transcripts['s-1']).items).flatMap((row) =>
            row.kind === 'tools' && row.group.kind === 'edit' ? [row.group] : [],
        );
        expect(edits.map((group) => [group.added, group.removed])).toEqual([[7, 1]]);
    });

    it("show pictures as the broker sends them (socio-plugins#284): a tool's under its call, the person's on their side", async () => {
        const answers = fixtureAnswers(NOW);
        const images = (session: string) =>
            transcriptRows(readTranscript(answers.transcripts[session]).items).flatMap((row, index, all) =>
                row.kind === 'image'
                    ? [{ who: row.who, image: row.image, tooLarge: row.tooLarge, after: all[index - 1]?.kind }]
                    : [],
            );
        expect(images('s-1')).toEqual([
            { who: 'tool', image: '120.900.0123456789abcdef.0', tooLarge: false, after: 'tools' },
        ]);
        expect(images('s-4')).toEqual([
            { who: 'user', image: '480.2000000.0123456789abcdef.0', tooLarge: true, after: 'message' },
            { who: 'user', image: null, tooLarge: false, after: 'image' },
        ]);
        const broker = createFixtureBroker(() => NOW);
        await expect(loadTranscriptImage(broker, 's-1', '120.900.0123456789abcdef.0')).resolves.toMatch(
            /^data:image\/png;base64,iVBORw0KGgo/,
        );
        await expect(loadTranscriptImage(broker, 's-4', '480.2000000.0123456789abcdef.0')).rejects.toMatchObject({
            status: 413,
            message: 'image too large to show',
        });
        await expect(loadTranscriptImage(broker, 's-1', 'nope')).rejects.toMatchObject({ status: 404 });
        // Only a session's own pictures: s-1's under s-4, or s-4's under s-1, are no such image (Sol r1 on #483).
        await expect(loadTranscriptImage(broker, 's-4', '120.900.0123456789abcdef.0')).rejects.toMatchObject({
            status: 404,
        });
        await expect(loadTranscriptImage(broker, 's-1', '480.2000000.0123456789abcdef.0')).rejects.toMatchObject({
            status: 404,
        });
        await expect(loadTranscriptImage(broker, 's-9', '120.900.0123456789abcdef.0')).rejects.toMatchObject({
            status: 400,
        });
    });

    it('answer the newest page, nothing after it, and refuse a session they lack as the broker does', async () => {
        const broker = createFixtureBroker(() => NOW);
        const reader = createTranscriptReader(broker, 's-4');
        await reader.refresh();
        await reader.refresh();
        expect(reader.get().items.at(-1)).toMatchObject({ kind: 'assistant', text: expect.stringContaining('40 s') });
        expect(reader.get().items.filter((item) => item.kind === 'assistant')).toHaveLength(1);
        await expect(loadTranscriptPage(broker, 's-9')).rejects.toMatchObject({ status: 400 });
    });
});

describe('reaching it', () => {
    function sources(dir: string): string[] {
        return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory()
                ? sources(join(dir, entry.name))
                : /\.(ts|tsx)$/.test(entry.name)
                  ? [join(dir, entry.name)]
                  : [],
        );
    }

    it('only app.tsx loads it, by a require behind __DEV__ and the fixture switch', () => {
        const users = sources(SRC).filter(
            (file) => !file.includes('/dev/') && readFileSync(file, 'utf8').includes('fixture-broker'),
        );
        expect(users.map((file) => file.slice(SRC.length + 1))).toEqual(['factory/app.tsx']);
        const app = readFileSync(join(SRC, 'factory/app.tsx'), 'utf8');
        expect(app).not.toMatch(/^import[^;]*fixture-broker/m);
        expect(app).toMatch(
            /__DEV__ && process\.env\.EXPO_PUBLIC_FACTORY_FIXTURE === '1'\s*\?[^:]*require\('\.\/dev\/fixture-broker'\)/,
        );
    });

    it("keeps the Workspaces sheet's fixtures to the same switch (board U1)", () => {
        const users = sources(SRC).filter(
            (file) => !file.includes('/dev/') && readFileSync(file, 'utf8').includes('fixture-workspaces'),
        );
        expect(users.map((file) => file.slice(SRC.length + 1))).toEqual(['factory/workspaces-sheet.tsx']);
        const sheet = readFileSync(join(SRC, 'factory/workspaces-sheet.tsx'), 'utf8');
        expect(sheet).not.toMatch(/^import[^;]*fixture-workspaces/m);
        expect(sheet).toMatch(
            /__DEV__ && process\.env\.EXPO_PUBLIC_FACTORY_FIXTURE === '1'\s*\?[^:]*require\('\.\/dev\/fixture-workspaces'\)/,
        );
    });
});
