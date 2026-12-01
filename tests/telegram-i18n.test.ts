// The Telegram bot's own words in the reader's language (`telegram.bot`):
// a linked person's saved language, else their Telegram app's
// (`language_code`), else en-US; a missing translation falls back to en-US;
// two people get their own languages. Every send path goes out without a
// parse mode, so a name like `A<b & *c_d*` arrives byte for byte and no
// translation can add markup.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AbstractAgent, type BaseEvent, type RunAgentInput } from '@ag-ui/client';
import { MemoryStore } from '@copilotkit/channels-core';
import { Observable } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TURN_FAILURE_MESSAGES, turnError } from '@socio/foundation/observability/failures';
import { buttonData } from '@socio/foundation/telegram/buttons';
import type { LongRunView } from '@socio/shared/schedule-types';
import { timeLimitMessage } from '@socio/shared/turn-failures';

import { loadI18nCatalog } from '../src/server/i18n/catalog.js';
import type { ServerTextShape } from '../src/server/i18n/contract.js';
import { createServerText } from '../src/server/i18n/server-text.js';
import type { LongRunRow } from '../src/server/schedules/contract.js';
import { TelegramChannel } from '../src/server/telegram/telegram-channel.js';
import { bootstrapTelegramIngress, TELEGRAM_INGRESS_PRIMED_AT_KEY } from '../src/server/telegram/telegram-ingress.js';
import { TelegramJobProgress, jobsReply } from '../src/server/telegram/telegram-jobs.js';
import { telegramSignInLinks } from '../src/server/telegram/telegram-sign-in.js';
import { botLocale, botT, failureText, silentText } from '../src/server/telegram/telegram-text.js';
import { TOPIC_NOTICES, bindReply } from '../src/server/telegram/telegram-topics.js';

import { fakeTelegram, type BotCall, type FakeTelegram } from './fixtures/fake-telegram.js';
import { ScriptAgent } from './fixtures/script-agent.js';
import { LocalAgentRunner } from './helpers/runners.js';
import { Store, WorkspaceStore } from './helpers/stores.js';
import { telegramServices } from './helpers/telegram-channel.js';
import { testDatabase } from './helpers/test-database.js';

const TOKEN = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef012';
/** Every character a parse mode reads as markup: HTML's and Telegram's Markdown's. */
const NAME = 'A<b & *c_d*';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    for (const step of cleanup.splice(0).reverse()) {
        await step();
    }
    vi.restoreAllMocks();
});

const ENGLISH = JSON.parse(readFileSync('packages/i18n/locales/en-US/telegram.bot.json', 'utf8'));
const COMMON = JSON.parse(readFileSync('packages/i18n/locales/en-US/common.json', 'utf8'));

/**
 * Latin American Spanish, without `direct.nothing`: that one falls back to
 * en-US. Its markup-looking characters (`<b>`, `*`) are a translator's
 * attempt at formatting, which must reach Telegram as text.
 */
const SPANISH = {
    link: {
        how: 'Primero vincula tu cuenta de $t(common:product): en la app, elige Telegram en la barra lateral.',
        done: 'Vinculada. Puedes escribirme aquí.',
    },
    turn: { paused: '$t(common:product) está en pausa.', queued: 'En cola.' },
    failure: {
        failed: '$t(common:product) no pudo completar esto. *Inténtalo* de nuevo.',
        time_limit_of: 'Este turno llegó a su límite de {{limit, duration}}.',
    },
    direct: {
        started: 'Nueva conversación con {{socio}}.',
        choose: 'Hablas con {{socio}}. <b>Elige</b> un socio:',
        yours: '{{socio}} (tuyo)',
        unknown: 'Ningún socio se llama «{{name}}».',
        switched: 'Ahora hablas con {{socio}}.',
    },
    memories: {
        waiting_one: 'Un recuerdo propuesto te espera:',
        waiting_many: '{{count, number}} recuerdos propuestos te esperan:',
        waiting_other: '{{count, number}} recuerdos propuestos te esperan:',
        proposal: '¿Recuerdo esto de ti?\n«{{memory}}»',
        keep: 'Guardar',
        turn_down: 'Rechazar',
    },
    jobs: { line: '{{name}}: {{status}} · {{items}}', status_running: 'en curso', named: '«{{name}}»' },
    bind: { linked: 'Vinculado: este tema es la sala «{{room}}».' },
    topic: { unlinked: 'Este tema es una sala de $t(common:product).' },
    sign_in: {
        link_one: 'Tu enlace ({{count}} minuto):\n{{url}}',
        link_many: 'Tu enlace ({{count}} minutos):\n{{url}}',
        link_other: 'Tu enlace ({{count}} minutos):\n{{url}}',
    },
};

/** A catalog over these dictionaries, every locale offered (as one past the coverage gate is). */
function fixtureCatalog() {
    const dir = mkdtempSync(join(tmpdir(), 'socio-telegram-i18n-'));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    const write = (locale: string, ns: string, body: unknown) => {
        mkdirSync(join(dir, locale), { recursive: true });
        writeFileSync(join(dir, locale, `${ns}.json`), JSON.stringify(body));
    };
    write('en-US', 'telegram.bot', ENGLISH);
    write('en-US', 'common', COMMON);
    write('es-419', 'telegram.bot', SPANISH);
    write('pt-BR', 'telegram.bot', { turn: { paused: '$t(common:product) está pausado.' } });
    const loaded = loadI18nCatalog({
        buildDir: join(dir, 'no-build'),
        sourceDir: dir,
        preferSources: true,
        release: 't',
    });
    const manifest = loaded.manifest();
    return {
        manifest: () => ({
            ...manifest,
            locales: Object.fromEntries(
                Object.entries(manifest.locales).map(([tag, entry]) => [
                    tag,
                    { ...entry, coverage: 1, missingEssential: 0 },
                ]),
            ),
        }),
        file: loaded.file,
    };
}

const textOver = (preference: (userId: string) => string | null | undefined): ServerTextShape =>
    createServerText({ catalog: fixtureCatalog(), preference });

/** Waits for a turn's agent until `gate` opens. */
class HeldAgent extends AbstractAgent {
    constructor(
        private inner: AbstractAgent,
        private gate: Promise<void>,
    ) {
        super({});
    }
    run(input: RunAgentInput): Observable<BaseEvent> {
        return new Observable<BaseEvent>((subscriber) => {
            void this.gate.then(() => this.inner.run(input).subscribe(subscriber));
        });
    }
}

/**
 * A channel on the fake Bot API over the fixture dictionaries: Alice
 * (Telegram 42) reads Latin American Spanish, Bob (43) never chose a
 * language; 50 is nobody's.
 */
async function fixture(agent: () => AbstractAgent = () => new ScriptAgent('Hola')) {
    const bot = await fakeTelegram();
    const stateStore = new MemoryStore();
    await bootstrapTelegramIngress(stateStore, String(bot.bot.id));
    await stateStore.kv.set(`${TELEGRAM_INGRESS_PRIMED_AT_KEY}:${bot.bot.id}`, Date.now() - 300_001);
    const store = new Store(testDatabase());
    const workspace = new WorkspaceStore(testDatabase());
    const runner = new LocalAgentRunner(testDatabase());
    workspace.recordUser({ id: 'alice', name: 'Alice', role: 'admin' });
    workspace.recordUser({ id: 'bob', name: 'Bob', role: 'member' });
    workspace.setPreferences('alice', { locale: 'es-419' });
    const text = textOver((userId) => workspace.preferences(userId).locale);
    const channel = new TelegramChannel({
        settings: { token: TOKEN, allowedChatIds: [] },
        runner,
        store,
        workspace,
        ...telegramServices({
            store,
            workspace,
            config: {
                baseUrl: 'https://model.invalid/v1',
                apiKey: 'unused',
                model: 'test',
                voiceName: 'marin',
                runtimeUrl: '',
            },
            runner,
        }),
        text,
        isUser: (id) => ['alice', 'bob'].includes(id),
        stateStore,
        apiRoot: bot.apiRoot,
        agentFor: () => agent(),
    });
    cleanup.push(
        () => bot.close(),
        () => {
            runner.close();
            store.close();
            workspace.close();
        },
        () => channel.stop(),
    );
    await channel.start();
    const link = async (userId: string, telegramId: number) =>
        workspace.telegram.redeem((await workspace.telegram.createCode(userId)).code, String(telegramId));
    /** A direct message from Telegram account `from`, its app set to `language`. */
    const say = (text: string, from = 42, language?: string) =>
        bot.message({
            text,
            chat: { id: from, type: 'private' },
            from: { id: from, ...(language ? { language_code: language } : {}) } as { id: number },
        });
    return { bot, store, workspace, runner, channel, text, link, say };
}

/** The bot's next call after `from` sending exactly `text` (`sendMessage`, an edit or a button's notice). */
const exactly = (bot: FakeTelegram, text: string, from = 0) =>
    bot.waitFor(
        (call) =>
            bot.calls.indexOf(call) >= from &&
            ['sendMessage', 'editMessageText', 'answerCallbackQuery'].includes(call.method) &&
            call.body.text === text,
    );

/** Sent as plain text: no parse mode, no entities, so Telegram reads no markup. */
const plain = (call: BotCall) => {
    expect(call.body.parse_mode).toBeUndefined();
    expect(call.body.entities).toBeUndefined();
    return call;
};

describe('whose language', () => {
    it('negotiates an unlinked sender’s Telegram language over the offered locales, never en-XA', () => {
        const text = textOver(() => null);
        expect(text.negotiate(['es'])).toBe('es-419');
        expect(text.negotiate(['es-MX'])).toBe('es-419');
        expect(text.negotiate(['pt-br'])).toBe('pt-BR');
        expect(text.negotiate(['fr'])).toBe('en-US');
        expect(text.negotiate(['en-XA'])).toBe('en-US');
        expect(text.negotiate([undefined, null])).toBe('en-US');
        // A linked person's own language wins over their Telegram app's.
        const linked = textOver((userId) => (userId === 'alice' ? 'es-419' : null));
        expect(botLocale(linked, { userId: 'alice', languageCode: 'pt-br' })).toBe('es-419');
        expect(botLocale(linked, { userId: 'bob', languageCode: 'es' })).toBe('en-US');
        expect(botLocale(linked, { languageCode: 'pt-BR' })).toBe('pt-BR');
    });

    it('answers someone no one linked in their Telegram app’s language, and falls back to en-US', async () => {
        const f = await fixture();
        f.say('/start', 50, 'es');
        plain(
            await exactly(f.bot, 'Primero vincula tu cuenta de Socio: en la app, elige Telegram en la barra lateral.'),
        );
        f.say('/start', 51, 'fr');
        plain(await exactly(f.bot, ENGLISH.link.how.replace('$t(common:product)', 'Socio')));
        // A command, and a message a turn would take, both refused in Spanish.
        let from = f.bot.calls.length;
        f.say('/stop', 52, 'es-AR');
        plain(
            await exactly(
                f.bot,
                'Primero vincula tu cuenta de Socio: en la app, elige Telegram en la barra lateral.',
                from,
            ),
        );
        from = f.bot.calls.length;
        const asked = f.say('hola', 53, 'es');
        const refused = plain(
            await exactly(
                f.bot,
                'Primero vincula tu cuenta de Socio: en la app, elige Telegram en la barra lateral.',
                from,
            ),
        );
        // Still a reply to the message, as the adapter would have sent it.
        expect(refused.body.reply_parameters).toEqual({ message_id: asked });
    });

    it('confirms a link in the language of the person it links to', async () => {
        const f = await fixture();
        const { code } = await f.workspace.telegram.createCode('alice');
        f.say(`/start ${code}`, 42, 'en');
        plain(await exactly(f.bot, 'Vinculada. Puedes escribirme aquí.'));
    });

    it('writes to two people in their own languages, and a key Spanish lacks in en-US', async () => {
        const f = await fixture();
        await f.link('alice', 42);
        await f.link('bob', 43);
        await f.store.updateSettings({ paused: true });
        f.say('hola', 42);
        f.say('hello', 43, 'es');
        plain(await exactly(f.bot, 'Socio está en pausa.'));
        plain(await exactly(f.bot, 'Socio is paused. An admin can resume it in the app.'));
        await f.store.updateSettings({ paused: false });
        // `direct.nothing` has no Spanish: en-US, never the key.
        f.say('/stop', 42);
        plain(await exactly(f.bot, 'Nothing is running here.'));
    });
});

describe('every send path is plain text, its values as they are', () => {
    it('replies to commands (`ctx.reply`), with a socio named A<b & *c_d*, and its buttons', async () => {
        const f = await fixture();
        await f.link('alice', 42);
        const sebas = f.workspace.companyDots()[0];
        f.workspace.createDot(
            sebas.spaceId,
            NAME,
            'Help.',
            true,
            true,
            [sebas.spaceId],
            null,
            false,
            null,
            false,
            'alice',
        );
        f.say('/socio');
        const menu = plain(await exactly(f.bot, `Hablas con ${sebas.name}. <b>Elige</b> un socio:`));
        const buttons = (
            menu.body.reply_markup as { inline_keyboard: { text: string; callback_data: string }[][] }
        ).inline_keyboard.flat();
        expect(buttons.map((button) => button.text)).toEqual([`✓ ${sebas.name}`, `${NAME} (tuyo)`]);
        f.say('/socio A<b & *c');
        plain(await exactly(f.bot, `Ahora hablas con ${NAME}.`));
        f.say('/socio *nobody_');
        plain(await exactly(f.bot, 'Ningún socio se llama «*nobody_».'));
        f.say('/new');
        // Nothing said yet in the new conversation.
        plain(await exactly(f.bot, ENGLISH.direct.new));
    });

    it('answers a button (`answerCallbackQuery`) and edits its message (`editMessageText`)', async () => {
        const f = await fixture();
        await f.link('alice', 42);
        const sebas = f.workspace.companyDots()[0];
        const named = f.workspace.createDot(sebas.spaceId, NAME, 'Help.', true, true);
        const from = f.bot.calls.length;
        f.bot.push({
            callback_query: {
                id: 'press-1',
                from: { id: 42, is_bot: false, first_name: 'User', language_code: 'en' },
                chat_instance: 'chat',
                data: buttonData({ kind: 'socio', dotId: named.id }),
                message: {
                    message_id: 900,
                    date: Math.floor(Date.now() / 1000),
                    chat: { id: 42, type: 'private' },
                    text: `Hablas con ${sebas.name}.`,
                },
            },
        });
        plain(await exactly(f.bot, `Ahora hablas con ${NAME}.`, from));
        const edited = plain(await exactly(f.bot, `Hablas con ${sebas.name}.\n\nAhora hablas con ${NAME}.`, from));
        expect(edited.method).toBe('editMessageText');
        // A button pressed by someone no one linked: in their app's language.
        f.bot.push({
            callback_query: {
                id: 'press-2',
                from: { id: 60, is_bot: false, first_name: 'User', language_code: 'es' },
                chat_instance: 'chat',
                data: buttonData({ kind: 'memory', keep: true, id: 'gone' }),
                message: {
                    message_id: 901,
                    date: Math.floor(Date.now() / 1000),
                    chat: { id: 60, type: 'private' },
                    text: 'Un recuerdo',
                },
            },
        });
        const told = plain(await exactly(f.bot, SPANISH.link.how.replace('$t(common:product)', 'Socio'), from));
        expect(told.method).toBe('answerCallbackQuery');
    });

    it('offers a memory, by reply (`/memories`) and after a turn (`sendMessage`), as written', async () => {
        const holder: { store?: Store } = {};
        let proposed = false;
        const f = await fixture(
            () =>
                new HeldAgent(
                    new ScriptAgent('Anotado.'),
                    (async () => {
                        if (!proposed) {
                            proposed = true;
                            const [thread] = await f.workspace.conversations('alice');
                            await holder.store!.memoryItems.add({
                                userId: 'alice',
                                text: `${NAME} 2`,
                                source: 'socio',
                                threadId: thread.id,
                            });
                        }
                    })(),
                ),
        );
        holder.store = f.store;
        await f.link('alice', 42);
        await f.store.memoryItems.add({ userId: 'alice', text: NAME, source: 'socio' });
        f.say('/memories');
        plain(await exactly(f.bot, 'Un recuerdo propuesto te espera:'));
        const offer = plain(await exactly(f.bot, `¿Recuerdo esto de ti?\n«${NAME}»`));
        const labels = (offer.body.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard
            .flat()
            .map((button) => button.text);
        expect(labels).toEqual(['Guardar', 'Rechazar']);
        f.say('recuerda esto');
        plain(await exactly(f.bot, `¿Recuerdo esto de ti?\n«${NAME} 2»`));
    });

    it('posts a failed turn’s words in the sender’s language, as plain text, where the adapter would render Markdown', async () => {
        const f = await fixture(() => new ScriptAgent('', false, turnError('failed', new Error('boom'))));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await f.link('alice', 42);
        await f.link('bob', 43);
        const asked = f.say('hola', 42);
        const failed = plain(await exactly(f.bot, 'Socio no pudo completar esto. *Inténtalo* de nuevo.'));
        expect(failed.body.reply_parameters).toEqual({ message_id: asked });
        f.say('hello', 43);
        plain(await exactly(f.bot, TURN_FAILURE_MESSAGES.failed));
    });

    it('sends a sign-in link (`sendDirect`) in its person’s language, its link as it is', async () => {
        const f = await fixture();
        await f.link('alice', 42);
        const sender = telegramSignInLinks({
            telegram: f.channel,
            workspace: f.workspace,
            text: f.text,
        });
        const url = `https://brain.example/sign-in?n=${NAME}`;
        await sender.deliver('alice', { url, expiresAt: new Date() });
        plain(await exactly(f.bot, `Tu enlace (15 minutos):\n${url}`));
    });
});

describe('the words themselves', () => {
    it('words a room’s bind and a topic’s notice in the reader’s language, the room’s name as it is', () => {
        const text = textOver(() => null);
        const es = botT(text, 'es-419');
        const en = botT(text, 'en-US');
        expect(bindReply({ ok: true, converted: false, title: NAME } as never, es)).toBe(
            `Vinculado: este tema es la sala «${NAME}».`,
        );
        expect(bindReply({ ok: true, converted: true, title: NAME } as never, en)).toContain(
            `the Socio room “${NAME}”`,
        );
        expect(bindReply({ ok: false, reason: 'expired' }, es)).toBe(
            'That code expired. Get a new one from the room in Socio.',
        );
        expect(es(TOPIC_NOTICES.unlinked)).toBe('Este tema es una sala de Socio.');
    });

    it('translates a failure of a known kind only, and names a time limit in the reader’s units', () => {
        const text = textOver(() => null);
        const es = botT(text, 'es-419');
        expect(failureText(es, TURN_FAILURE_MESSAGES.failed, 'failed')).toBe(
            'Socio no pudo completar esto. *Inténtalo* de nuevo.',
        );
        expect(failureText(es, timeLimitMessage(300_000), 'time_limit')).toBe('Este turno llegó a su límite de 5 min.');
        // Not the kind's fixed words, or no kind: as it came.
        expect(failureText(es, NAME, 'failed')).toBe(NAME);
        expect(failureText(es, NAME, undefined)).toBe(NAME);
        expect(silentText(botT(text, 'en-US'), [NAME, NAME, 'web_search'])).toBe(
            `The socio finished without a text reply. Tools used: ${NAME}, web_search.`,
        );
    });

    it('lists jobs and their progress in the person’s words, names and outcomes as they are', async () => {
        const text = textOver((userId) => (userId === 'alice' ? 'es-419' : null));
        const run = {
            jobId: 'job-1',
            status: 'running',
            items: { total: 3, done: 1, failed: 0 },
            outcome: null,
            updatedAt: 1,
        } as unknown as LongRunView;
        const services = {
            jobs: { list: async () => [{ id: 'job-1', name: NAME, untilDone: true }] as never },
            longRuns: { latestFor: async () => new Map([['job-1', run]]) },
        };
        expect(await jobsReply(services, 'bob', botT(text, 'en-US'))).toBe(
            [`Your jobs:`, `- ${NAME}: running · 1 of 3 done`, '', 'Details: Schedules → Jobs in Socio'].join('\n'),
        );
        const sent: string[] = [];
        const progress = new TelegramJobProgress({
            telegram: {
                status: 'online',
                text,
                reaches: async () => true,
                sendDirect: async (_chat, message) => (sent.push(message), 1),
                editDirect: async (_chat, _id, message) => sent.push(message),
            },
            workspace: { telegram: { threadInfo: async () => ({ kind: 'dm', chatId: '42' }) as never } },
            jobs: { job: async () => ({ name: NAME }) as never },
            longRuns: { onProgress: () => () => true, onFinished: () => () => true },
        });
        await progress.show({ id: 'r1', userId: 'alice', jobId: 'job-1', threadId: 't1' } as LongRunRow, run, false);
        expect(sent).toEqual([`Job in progress: «${NAME}»: en curso · 1 of 3 done`]);
    });
});
