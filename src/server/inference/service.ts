import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { z } from 'zod';

import { sqliteData, type SqliteData } from '@socio/data/open';
import { DEFAULT_CONTEXT_WINDOW } from '@socio/foundation/context/budget';
import { SecretBox, type DataKeyring } from '@socio/foundation/keys/secret-box';
import { reportFailure, safeFailure } from '@socio/foundation/observability/failures';
import type {
    BackendStatus,
    ContextWindowSource,
    InferenceAvailability,
    InferenceCapabilities,
    InferenceBackendView,
    ModelChoice,
    ModelOption,
    ModelOptions,
    OperatorInferenceState,
    UserInferenceKind,
    UserInferenceState,
} from '@socio/shared/inference';
import { DEFAULT_WIRE_API, modelChoiceKey, type WireApi } from '@socio/shared/inference';
import { compareText } from '@socio/shared/locale';

import {
    CONNECTION_ID,
    CONNECTION_LABEL_MAX,
    DEFAULT_CONNECTION,
    MAX_CONNECTIONS_PER_KIND,
    type AccountUsage,
    type ChatCompletionsEndpoint,
    type InferenceShape,
    type ByoCodingTransport,
    type ByoConnection,
    type ByoConnectionAccess,
    type ByoConnectionView,
    type ByoKind,
    type ByoStatus,
    type InferenceModel,
    type InferenceRequest,
    type InferenceResolution,
    type BackendRecord,
    type ModelSettings,
} from './contract.js';
import { sqliteInferenceRepositories } from './infra/sqlite/index.js';
import {
    backendFromSettings,
    backendInput,
    fieldsOf,
    openAICompatibleModel,
    probeBackend,
} from './openai-compatible.js';
import { InferenceStore } from './store.js';
import { InferenceTimings } from './timings.js';
import { ByoError, PERSONAL_PURPOSES } from './types.js';

const KIND_ID = /^[a-z][a-z0-9-]{0,39}$/;
/** How long a connection's removal claim lasts (a runtime that stops mid-removal frees it then). */
const REMOVAL_MS = 120_000;
const removing = () => new ByoError('This connection is being removed.', 409, 'inference.connection_removing');
/** A connection's refresh lease couldn't be had in time (another runtime is refreshing it). */
export const CONNECTION_BUSY = 'inference.connection_busy';
/** A connection's usage is read live at most this often (across runtimes). */
export const USAGE_READ_MS = 60_000;

/** The environment's model settings as seeded, compared on later boots. */
const SEEDED_FIELDS = [
    ['baseUrl', 'OPENAI_BASE_URL'],
    ['model', 'OPENAI_MODEL'],
    ['apiKey', 'OPENAI_API_KEY'],
    ['maxCompletionTokens', 'MODEL_MAX_COMPLETION_TOKENS'],
    ['acceptsImages', 'MODEL_ACCEPTS_IMAGES'],
    ['maxImages', 'MODEL_MAX_IMAGES'],
    ['contextWindow', 'MODEL_CONTEXT_WINDOW'],
    ['titleModelOptions', 'TITLE_MODEL_OPTIONS'],
] as const;
const snapshot = (settings: ModelSettings) =>
    Object.fromEntries(SEEDED_FIELDS.map(([field]) => [field, settings[field] ?? null]));

export interface InferenceServiceOptions {
    /**
     * The keys for secrets at rest (CB-62): DATA_ENCRYPTION_KEY and the
     * previous one, and SESSION_SECRET for the legacy key; a string is
     * SESSION_SECRET alone.
     */
    secret: string | DataKeyring;
    /** For the operator's Test (tests replace it). */
    fetch?: typeof fetch;
    /** Operational lines only: never keys, tokens or conversation content. */
    log?: (line: string) => void;
    /** The clock (tests replace it); Date.now when left out. */
    now?: () => number;
    /** This runtime's id in refresh leases (tests name two runtimes); the process id when left out. */
    runtimeId?: string;
}

/**
 * The inference registry: the operator's shared backends, the
 * bring-your-own kinds code registers, users' connections, and per-turn
 * resolution. Selection is manual: the operator's default backend, no
 * failover, and no live probing per turn (a backend is used when it is
 * enabled and complete; "Test" is the operator's own check).
 */
export class InferenceService implements InferenceShape {
    readonly store: InferenceStore;
    /** Response times per model, for the chat's wait estimates. */
    readonly timings: InferenceTimings;
    private uow: SqliteData['uow'];
    private kinds = new Map<string, ByoKind>();
    private fetchImpl: typeof fetch;
    private log: (line: string) => void;
    private clock: () => number;
    private runtimeId: string;
    /** The environment's settings, until the first read seeds from them. */
    private seedFrom?: ModelSettings;
    /** The environment's seed while it is being stored (`seed`). */
    private seeding?: Promise<unknown>;
    /**
     * `OPENAI_WIRE_API`: the wire API of backends without an explicit
     * choice. Unlike the seeded settings it keeps applying, so `chat`
     * switches every such backend back to Chat Completions.
     */
    private defaultWireApi: WireApi = DEFAULT_WIRE_API;
    /**
     * `MODEL_CONTEXT_WINDOW` and the backend it describes (socio-136).
     * Unlike the other seeded settings it keeps applying, but only to a
     * stored backend with no window of its own whose base URL and model are
     * the environment's: a backend seeded before the setting was added, or
     * saved without a window, would otherwise fall to the 32k default.
     */
    private envWindow?: { baseUrl: string; model: string; tokens: number };
    constructor(db: DatabaseSync, options: InferenceServiceOptions) {
        const data = sqliteData(db);
        const repos = sqliteInferenceRepositories(data);
        this.uow = data.uow;
        this.store = new InferenceStore(data.uow, repos, new SecretBox(options.secret));
        this.timings = new InferenceTimings(repos.timings);
        this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
        this.log = options.log ?? ((line) => console.log(line));
        this.clock = options.now ?? (() => Date.now());
        this.runtimeId = options.runtimeId ?? process.pid.toString(36);
    }

    /** Registers a bring-your-own kind; the operator then decides whether users may connect it. */
    register(kind: ByoKind) {
        if (!KIND_ID.test(kind.id)) {
            throw new Error(`Invalid inference kind id "${kind.id}".`);
        }
        if (this.kinds.has(kind.id)) {
            throw new Error(`Inference kind "${kind.id}" is registered twice.`);
        }
        this.kinds.set(kind.id, kind);
    }
    byoKinds(): ByoKind[] {
        return [...this.kinds.values()];
    }
    /** Registered kinds the operator allows, in the operator's order. */
    async allowedKinds(): Promise<ByoKind[]> {
        await this.seeded();
        return (await this.store.allowedByoKinds())
            .map((id) => this.kinds.get(id))
            .filter((kind): kind is ByoKind => !!kind);
    }

    /**
     * Seeds the first backend from the environment's model settings, once:
     * when no backend exists yet and OPENAI_BASE_URL and OPENAI_MODEL are set,
     * it is created and made the default. From then on the database is the
     * source of truth; a later boot whose settings differ only logs a notice.
     * Reads wait for it, so nothing sees the registry before the seed.
     */
    seed(settings: ModelSettings): Promise<'seeded' | 'kept' | 'none'> {
        this.defaultWireApi = settings.wireApi ?? DEFAULT_WIRE_API;
        this.rememberEnvWindow(settings);
        const seeding = this.seedOnce(settings);
        const settled = (this.seeding = seeding.catch(() => undefined));
        void settled.then(() => {
            if (this.seeding === settled) {
                this.seeding = undefined;
            }
        });
        return seeding;
    }
    /**
     * `seed`, on the registry's first read rather than at once: the platform
     * is built before anything uses it, and the seed's unit of work then
     * opens on a caller's path like any other (CB-110).
     */
    seedOnFirstUse(settings: ModelSettings) {
        this.seedFrom = settings;
        this.defaultWireApi = settings.wireApi ?? DEFAULT_WIRE_API;
        this.rememberEnvWindow(settings);
    }
    private rememberEnvWindow(settings: ModelSettings) {
        this.envWindow =
            settings.contextWindow && settings.baseUrl && settings.model
                ? { baseUrl: settings.baseUrl, model: settings.model, tokens: settings.contextWindow }
                : undefined;
    }
    /** The context window a backend's turns use, and where it comes from (socio-136). */
    contextWindowOf(backend: Pick<BackendRecord, 'config' | 'capabilities'>): {
        tokens: number;
        source: ContextWindowSource;
    } {
        const stored = backend.capabilities.contextWindow;
        if (stored) {
            return { tokens: stored, source: 'stored' };
        }
        const env = this.envWindowFor(backend);
        if (env) {
            return { tokens: env.tokens, source: 'environment' };
        }
        return { tokens: DEFAULT_CONTEXT_WINDOW, source: 'default' };
    }
    /** `MODEL_CONTEXT_WINDOW` when it describes this backend: its base URL and model are the environment's. */
    private envWindowFor(backend: Pick<BackendRecord, 'config'>) {
        const env = this.envWindow;
        return env && env.baseUrl === backend.config.baseUrl && env.model === backend.config.model ? env : undefined;
    }
    /**
     * The window for the Operator page: the effective one, plus
     * `MODEL_CONTEXT_WINDOW` when it describes this backend but a smaller
     * stored window wins (socio-182), so the page can say so. Other
     * backends never get the environment's value.
     */
    private contextWindowView(backend: Pick<BackendRecord, 'config' | 'capabilities'>) {
        const window = this.contextWindowOf(backend);
        const env = window.source === 'stored' ? this.envWindowFor(backend) : undefined;
        return env && env.tokens > window.tokens ? { ...window, environmentTokens: env.tokens } : window;
    }
    /** A backend's capabilities as turns use them: the stored ones, with the effective window. */
    private capabilitiesOf(backend: Pick<BackendRecord, 'config' | 'capabilities'>): InferenceCapabilities {
        const window = this.contextWindowOf(backend);
        return window.source === 'environment'
            ? { ...backend.capabilities, contextWindow: window.tokens }
            : backend.capabilities;
    }
    /** A backend's wire API: its own choice, else the deployment's default. */
    wireApiOf(backend: Pick<BackendRecord, 'config'>): WireApi {
        return backend.config.wireApi ?? this.defaultWireApi;
    }
    /** Waits for the environment's seed, while one is due or being stored. */
    private async seeded() {
        const settings = this.seedFrom;
        if (settings) {
            this.seedFrom = undefined;
            void this.seed(settings).catch((error: unknown) => reportFailure('Inference seed', [safeFailure(error)]));
        }
        // Inside a unit of work the seed may be queued behind it: go on.
        if (this.seeding && !this.uow.active) {
            await this.seeding;
        }
    }
    private async seedOnce(settings: ModelSettings): Promise<'seeded' | 'kept' | 'none'> {
        // Most boots only read; one that writes reads again in its unit, so
        // two boots can't both seed.
        const stored = await this.store.envSeed();
        if (stored === undefined && (!settings.baseUrl || !settings.model) && !(await this.store.hasBackends())) {
            return 'none';
        }
        const step =
            stored !== undefined
                ? { seeded: stored }
                : await this.uow.run<
                      | { seeded: Record<string, unknown> }
                      | { result: 'kept' | 'none' }
                      | { result: 'seeded'; label: string }
                  >(
                      async () => {
                          const seeded = await this.store.envSeed();
                          if (seeded !== undefined) {
                              return { seeded };
                          }
                          if (await this.store.hasBackends()) {
                              await this.store.setEnvSeed({});
                              return { result: 'kept' };
                          }
                          if (!settings.baseUrl || !settings.model) {
                              return { result: 'none' };
                          }
                          const backend = await this.store.createBackend(backendFromSettings(settings));
                          await this.store.setDefaultBackendId(backend.id);
                          await this.store.setEnvSeed(snapshot(settings));
                          return { result: 'seeded', label: backend.label };
                      },
                      { label: 'seed inference backend' },
                  );
        if ('result' in step) {
            if (step.result === 'seeded') {
                this.log(
                    `Inference: created the backend "${step.label}" from OPENAI_BASE_URL and OPENAI_MODEL and made it the default. From now on backends are managed on the Operator page; the environment's model settings no longer apply.`,
                );
            }
            return step.result;
        }
        const { seeded } = step;
        // MODEL_CONTEXT_WINDOW does apply to a backend with no window of its own (socio-136).
        const windowApplies = (await this.store.backends()).some(
            (backend) => this.contextWindowOf(backend).source === 'environment',
        );
        if (!Object.keys(seeded).length) {
            if (settings.baseUrl) {
                this.log(
                    windowApplies
                        ? 'Inference: OPENAI_BASE_URL and the other model settings are ignored, except MODEL_CONTEXT_WINDOW for the backend with that base URL and model and no window of its own; backends are managed on the Operator page.'
                        : 'Inference: OPENAI_BASE_URL and the other model settings are ignored; backends are managed on the Operator page.',
                );
            }
            return 'kept';
        }
        const current = snapshot(settings);
        const changed = SEEDED_FIELDS.filter(
            ([field]) => JSON.stringify(seeded[field] ?? null) !== JSON.stringify(current[field]),
        )
            .map(([, name]) => name)
            .filter((name) => !(windowApplies && name === 'MODEL_CONTEXT_WINDOW'));
        if (changed.length) {
            this.log(
                `Inference: ${changed.join(', ')} changed since the first backend was seeded; the database wins, so the change does not apply. Edit backends on the Operator page instead.`,
            );
        }
        return 'kept';
    }

    backendStatus(backend: BackendRecord): BackendStatus {
        if (!backend.enabled) {
            return 'disabled';
        }
        if (backend.keyUnreadable) {
            return 'key_unreadable';
        }
        if (!backend.config.baseUrl || !backend.config.model) {
            return 'incomplete';
        }
        return 'ready';
    }
    private modelOf(backend: BackendRecord): InferenceModel {
        return openAICompatibleModel({
            source: { type: 'shared', backendId: backend.id },
            label: backend.label,
            baseUrl: backend.config.baseUrl,
            model: backend.config.model,
            apiKey: backend.apiKey,
            capabilities: this.capabilitiesOf(backend),
            titleModelOptions: backend.config.titleModelOptions,
            wireApi: this.wireApiOf(backend),
        });
    }
    /** The default shared backend, when it is enabled and complete. */
    async sharedBackend(): Promise<BackendRecord | undefined> {
        await this.seeded();
        const id = await this.store.defaultBackendId();
        const backend = id ? await this.store.backend(id) : undefined;
        return backend && this.backendStatus(backend) === 'ready' ? backend : undefined;
    }
    /** The default shared backend's model (titles, learning). */
    async shared(): Promise<InferenceModel | undefined> {
        const backend = await this.sharedBackend();
        return backend && this.modelOf(backend);
    }
    /**
     * One listed shared backend's Chat Completions endpoint for a coding
     * session's `model` (CB-239): `resolve` gives
     * only the default backend to non-personal purposes, while the model
     * gateway maps several backends and models. Only a ready backend, and
     * never a personal connection (purpose `coding`). Holds the backend's
     * key: it stays in this process, in the upstream request's header only.
     */
    async codingEndpoint(backendId: string, model: string): Promise<ChatCompletionsEndpoint | undefined> {
        await this.seeded();
        const backend = await this.store.backend(backendId);
        if (!backend || this.backendStatus(backend) !== 'ready') {
            return undefined;
        }
        return {
            baseUrl: backend.config.baseUrl,
            ...(backend.apiKey ? { apiKey: backend.apiKey } : {}),
            model,
            maxCompletionTokens: backend.capabilities.maxCompletionTokens,
        };
    }
    /**
     * A named kind's plan for a person's coding session (per-user providers):
     * the plan for the kind the user chose, if they are connected to it and it
     * can serve coding (`codingTransport`). Undefined otherwise. Only ever
     * asked for the session's own person.
     */
    async personalCodingPlanFor(
        userId: string,
        kindId: string,
        connectionId = DEFAULT_CONNECTION,
    ): Promise<{ kind: string; label: string; model: string } | undefined> {
        const found = await this.connectedOne(userId, kindId, connectionId);
        if (!found?.kind.codingTransport) {
            return undefined;
        }
        return { kind: found.kind.id, label: found.kind.label, model: (await this.byoModel(found.kind)) ?? '' };
    }
    /**
     * The transport to that plan for one request (may refresh the person's
     * sign-in), or undefined when the kind isn't allowed, connected or able
     * to serve. Holds the person's credential: it stays in this process.
     */
    async personalCodingTransport(
        userId: string,
        kindId: string,
        connectionId = DEFAULT_CONNECTION,
    ): Promise<ByoCodingTransport | undefined> {
        const found = await this.connectedOne(userId, kindId, connectionId);
        if (!found?.kind.codingTransport) {
            return undefined;
        }
        try {
            // The kind's refreshes (when making the transport and in each
            // send) take the connection's refresh lease through its access.
            return await found.kind.codingTransport(found.connection, this.access(userId, found.kind, connectionId), {
                model: await this.byoModel(found.kind),
            });
        } catch (error) {
            // Busy refreshing elsewhere: the gateway says so, not "not available".
            if (error instanceof ByoError && error.code === CONNECTION_BUSY) {
                throw error;
            }
            reportFailure(`Inference connection (${kindId})`, [safeFailure(error)]);
            return undefined;
        }
    }

    /**
     * The refresh lease's timing: a lease outlasts the longest refresh (the
     * auth server's 20 s timeout) and is renewed while its work runs; a
     * caller waits at most `maxWaitMs` for another holder. Tests shorten them.
     */
    readonly leaseTiming = { leaseMs: 30_000, renewMs: 10_000, pollMs: 250, maxWaitMs: 25_000 };

    /**
     * Runs `fn` holding one connection's cross-runtime refresh lease, for
     * work that may spend its single-use refresh token (per-user providers
     * step 5). Each call is its own owner (this runtime's id and a random
     * part), so two calls in one runtime exclude each other too and neither
     * can release the other's lease. While `fn` runs the lease is renewed,
     * so a slow refresh never outlives it. A caller waits for another
     * holder at most `maxWaitMs`; then it fails with
     * `inference.connection_busy` and `fn` never runs.
     */
    async withConnectionLease<T>(
        userId: string,
        kindId: string,
        connectionId: string,
        fn: () => Promise<T>,
    ): Promise<T> {
        const { leaseMs, renewMs, pollMs, maxWaitMs } = this.leaseTiming;
        const owner = `${this.runtimeId}.${randomBytes(6).toString('base64url')}`;
        const take = () => {
            const now = this.clock();
            return this.store.tryLeaseRefresh(userId, kindId, connectionId, owner, now + leaseMs, now);
        };
        const deadline = this.clock() + maxWaitMs;
        while (!(await take()).acquired) {
            if (this.clock() >= deadline) {
                throw new ByoError(
                    'This connection is busy refreshing its sign-in; try again shortly.',
                    429,
                    CONNECTION_BUSY,
                );
            }
            await new Promise((resolve) => setTimeout(resolve, pollMs));
        }
        const renewal = setInterval(() => {
            void take().catch(() => undefined);
        }, renewMs);
        renewal.unref?.();
        try {
            return await fn();
        } finally {
            clearInterval(renewal);
            await this.store.releaseLease(userId, kindId, connectionId, owner).catch(() => {});
        }
    }
    /** Whether anything is registered: a backend, or an allowed kind. */
    async registered() {
        await this.seeded();
        return (await this.store.hasBackends()) || (await this.allowedKinds()).length > 0;
    }

    /**
     * A kind's hooks' access to one connection. Only the default connection
     * is made by a save; another is made by `addConnection`, so a save to it
     * after it was removed (a sign-in finishing late) is dropped.
     */
    private access(userId: string, kind: ByoKind, connectionId = DEFAULT_CONNECTION): ByoConnectionAccess {
        const made = connectionId !== DEFAULT_CONNECTION;
        return {
            userId,
            connectionId,
            connection: () => this.store.connection(userId, kind.id, connectionId),
            save: (credentials, meta, options) =>
                this.store.saveConnection(userId, kind.id, credentials, meta, {
                    whileConnected: made || !!options?.whileConnected,
                    connectionId,
                    signIn: options?.signIn,
                }),
            beginSignIn: async () => {
                const claim = await this.store.connectionClaim(userId, kind.id, connectionId);
                if (claim.removingUntil > this.clock()) {
                    throw removing();
                }
                return claim.generation;
            },
            remove: () => this.store.deleteConnection(userId, kind.id, connectionId),
            noteUsage: async (usage) => {
                await this.store.patchConnectionMeta(userId, kind.id, connectionId, { usage });
            },
            exclusive: (fn) => this.withConnectionLease(userId, kind.id, connectionId, fn),
        };
    }
    /** The operator's model for a kind, else its default; undefined without `models`. */
    async byoModel(kind: ByoKind): Promise<string | undefined> {
        return kind.models ? this.chosenModel(kind, await this.store.byoModels()) : undefined;
    }
    private chosenModel(kind: ByoKind, models: Record<string, string>) {
        if (!kind.models) {
            return undefined;
        }
        const chosen = models[kind.id];
        return kind.models.choices.some((choice) => choice.id === chosen) ? chosen : kind.models.default;
    }
    /** The user's connected, allowed kinds with their connections. */
    /**
     * One of a person's connections of an allowed kind, when it is signed in
     * (`connected`) — the connection a coding session names.
     */
    private async connectedOne(userId: string, kindId: string, connectionId: string) {
        const kind = (await this.allowedKinds()).find((entry) => entry.id === kindId);
        if (!kind) {
            return undefined;
        }
        const connection = await this.store.connection(userId, kind.id, connectionId);
        if (!connection) {
            return undefined;
        }
        try {
            return kind.status(connection).state === 'connected' ? { kind, connection } : undefined;
        } catch (error) {
            reportFailure(`Inference status (${kind.id})`, [safeFailure(error)]);
            return undefined;
        }
    }

    private async connected(userId: string) {
        const found: { kind: ByoKind; connection: ByoConnection }[] = [];
        for (const kind of await this.allowedKinds()) {
            const connection = await this.store.connection(userId, kind.id);
            if (!connection) {
                continue;
            }
            try {
                if (kind.status(connection).state === 'connected') {
                    found.push({ kind, connection });
                }
            } catch (error) {
                reportFailure(`Inference status (${kind.id})`, [safeFailure(error)]);
            }
        }
        return found;
    }

    /**
     * The model picker's entries for a user: every ready backend (the
     * default first), and each allowed kind's models (available when the
     * user is connected to it). Offline, like `availability`.
     */
    async options(userId: string): Promise<ModelOptions> {
        await this.seeded();
        const options: ModelOption[] = [];
        // The default backend first, then the others by name.
        const defaultId = await this.store.defaultBackendId();
        const backends = (await this.store.backends()).sort(
            (x, y) => +(y.id === defaultId) - +(x.id === defaultId) || compareText(x.label, y.label),
        );
        for (const backend of backends) {
            if (this.backendStatus(backend) !== 'ready') {
                continue;
            }
            const choice: ModelChoice = { source: 'shared', backendId: backend.id };
            options.push({
                key: modelChoiceKey(choice),
                choice,
                label: backend.config.model,
                group: backend.label,
                available: true,
            });
        }
        const connected = new Set((await this.connected(userId)).map(({ kind }) => kind.id));
        for (const kind of await this.allowedKinds()) {
            const available = connected.has(kind.id);
            const detail = available ? undefined : `Connect ${kind.label} in Account → Inference to use it.`;
            const models = kind.models?.choices ?? [];
            if (!models.length) {
                const choice: ModelChoice = { source: 'byo', kind: kind.id };
                options.push({
                    key: modelChoiceKey(choice),
                    choice,
                    label: kind.label,
                    group: kind.label,
                    available,
                    ...(detail ? { detail } : {}),
                });
            }
            for (const model of models) {
                const choice: ModelChoice = {
                    source: 'byo',
                    kind: kind.id,
                    model: model.id,
                };
                options.push({
                    key: modelChoiceKey(choice),
                    choice,
                    label: model.label,
                    group: kind.label,
                    ...(model.description ? { description: model.description } : {}),
                    available,
                    ...(detail ? { detail } : {}),
                });
            }
        }
        return {
            options,
            automatic: (await this.availability(userId)).label ?? null,
        };
    }

    /**
     * Why a choice can't be saved: an unknown or unready backend, a kind the
     * operator doesn't allow, or a model the kind doesn't offer. With
     * `userId`, also when that user can't run on it now (not connected).
     */
    async choiceProblem(choice: ModelChoice, userId?: string): Promise<string | undefined> {
        await this.seeded();
        if (choice.source === 'shared') {
            const backend = await this.store.backend(choice.backendId);
            if (!backend || this.backendStatus(backend) !== 'ready') {
                return 'That backend is not available. Pick another model.';
            }
            return undefined;
        }
        const kind = (await this.allowedKinds()).find((entry) => entry.id === choice.kind);
        if (!kind) {
            return 'That kind of connection is not allowed.';
        }
        if (choice.model !== undefined && !kind.models?.choices.some((entry) => entry.id === choice.model)) {
            return `${kind.label} has no model "${choice.model.slice(0, 80)}".`;
        }
        if (userId && !(await this.connected(userId)).some((entry) => entry.kind.id === kind.id)) {
            return `Connect ${kind.label} in Account → Inference first.`;
        }
        return undefined;
    }

    /** The model of a choice for this user, or undefined when it can't serve. */
    private async chosen(
        choice: ModelChoice,
        userId: string | undefined,
        personal: boolean,
    ): Promise<InferenceModel | undefined> {
        if (choice.source === 'shared') {
            const backend = await this.store.backend(choice.backendId);
            return backend && this.backendStatus(backend) === 'ready' ? this.modelOf(backend) : undefined;
        }
        // A user's own connection serves only their own turns.
        if (!personal || !userId) {
            return undefined;
        }
        const found = (await this.connected(userId)).find((entry) => entry.kind.id === choice.kind);
        if (!found) {
            return undefined;
        }
        const { kind, connection } = found;
        const model =
            choice.model && kind.models?.choices.some((entry) => entry.id === choice.model)
                ? choice.model
                : await this.byoModel(kind);
        try {
            return await kind.adapterFor(connection, this.access(userId, kind), {
                model,
            });
        } catch (error) {
            reportFailure(`Inference connection (${kind.id})`, [safeFailure(error)]);
            return undefined;
        }
    }

    /**
     * The model for a turn or request. A `choice` (the conversation's model,
     * else its Dot's default) comes first, for the user's own turns; when it
     * can't serve, a `strict` one fails the turn and a Dot's default gives way
     * to the automatic order: the user's first connected, allowed kind, then
     * the default shared backend (also what all other work runs on); else
     * nothing, with the reason the chat explains.
     */
    async resolve({ userId, purpose, choice, strict }: InferenceRequest): Promise<InferenceResolution> {
        await this.seeded();
        const personal = PERSONAL_PURPOSES.has(purpose) && !!userId;
        if (choice && personal) {
            const model = await this.chosen(choice, userId, personal);
            if (model) {
                return { ok: true, model };
            }
            if (strict) {
                return { ok: false, reason: 'choice_unavailable' };
            }
        }
        if (personal) {
            for (const { kind, connection } of await this.connected(userId)) {
                try {
                    const model = await kind.adapterFor(connection, this.access(userId, kind), {
                        model: await this.byoModel(kind),
                    });
                    if (model) {
                        return { ok: true, model };
                    }
                } catch (error) {
                    reportFailure(`Inference connection (${kind.id})`, [safeFailure(error)]);
                }
            }
        }
        const shared = await this.shared();
        if (shared) {
            return { ok: true, model: shared };
        }
        return {
            ok: false,
            reason: personal && (await this.allowedKinds()).length ? 'connect_byo' : 'ask_operator',
        };
    }

    /** Whether a user's chats have a model now (setup, the chat's state); offline. */
    async availability(userId?: string): Promise<InferenceAvailability> {
        await this.seeded();
        const byoAllowed = (await this.allowedKinds()).length > 0;
        const own = userId ? (await this.connected(userId))[0] : undefined;
        if (own) {
            return {
                available: true,
                source: 'byo',
                label: own.kind.label,
                byoAllowed,
            };
        }
        const shared = await this.sharedBackend();
        if (shared) {
            return {
                available: true,
                source: 'shared',
                label: shared.label,
                byoAllowed,
            };
        }
        return { available: false, byoAllowed };
    }

    private view(backend: BackendRecord, defaultId: string | null): InferenceBackendView {
        return {
            id: backend.id,
            kind: backend.kind,
            label: backend.label,
            enabled: backend.enabled,
            config: backend.config,
            wireApi: this.wireApiOf(backend),
            hasApiKey: backend.hasApiKey,
            capabilities: backend.capabilities,
            contextWindow: this.contextWindowView(backend),
            status: this.backendStatus(backend),
            isDefault: defaultId === backend.id,
            lastTest: backend.lastTest,
            createdAt: backend.createdAt,
            updatedAt: backend.updatedAt,
        };
    }
    async operatorState(): Promise<OperatorInferenceState> {
        await this.seeded();
        const allowed = new Set(await this.store.allowedByoKinds());
        const defaultId = await this.store.defaultBackendId();
        const byoModels = await this.store.byoModels();
        return {
            backends: (await this.store.backends()).map((backend) => this.view(backend, defaultId)),
            defaultBackendId: defaultId,
            ...(this.envWindow ? { environmentContextWindow: { ...this.envWindow } } : {}),
            byoKinds: this.byoKinds().map((kind) => ({
                id: kind.id,
                label: kind.label,
                description: kind.description,
                allowed: allowed.has(kind.id),
                ...(kind.models
                    ? {
                          models: {
                              choices: kind.models.choices.map(({ id, label, description }) => ({
                                  id,
                                  label,
                                  ...(description ? { description } : {}),
                              })),
                              default: kind.models.default,
                              selected: this.chosenModel(kind, byoModels)!,
                              ...(kind.models.help ? { help: kind.models.help } : {}),
                          },
                      }
                    : {}),
            })),
        };
    }
    /** Creates a backend; the first one (while none is the default) becomes the default. */
    async createBackend(input: z.infer<typeof backendInput>) {
        await this.seeded();
        return this.uow.run(
            async () => {
                const backend = await this.store.createBackend(fieldsOf(input, true));
                // Created on the Operator page: the environment no longer seeds.
                if ((await this.store.envSeed()) === undefined) {
                    await this.store.setEnvSeed({});
                }
                let defaultId = await this.store.defaultBackendId();
                if (!defaultId) {
                    await this.store.setDefaultBackendId((defaultId = backend.id));
                }
                return this.view(backend, defaultId);
            },
            { label: 'add inference backend' },
        );
    }
    async updateBackend(id: string, input: z.infer<typeof backendInput>) {
        await this.seeded();
        return this.uow.run(
            async () => {
                const current = await this.store.backend(id);
                if (!current) {
                    return undefined;
                }
                const backend = await this.store.updateBackend(id, fieldsOf(input, current.enabled));
                return backend && this.view(backend, await this.store.defaultBackendId());
            },
            { label: 'change inference backend' },
        );
    }
    /** Removes a backend; returns what it was (for the audit), or undefined. */
    async deleteBackend(id: string) {
        await this.seeded();
        return this.uow.run(
            async () => {
                const backend = await this.store.backend(id);
                if (!backend || !(await this.store.deleteBackend(id))) {
                    return undefined;
                }
                if ((await this.store.defaultBackendId()) === id) {
                    await this.store.setDefaultBackendId(null);
                }
                return { label: backend.label, kind: backend.kind };
            },
            { label: 'remove inference backend' },
        );
    }
    /** Sets the default backend (manual selection), the allowed kinds and their models. */
    async updateSettings(settings: {
        defaultBackendId?: string | null;
        allowedByoKinds?: string[];
        byoModels?: Record<string, string | null>;
    }) {
        await this.seeded();
        await this.uow.run(() => this.saveSettings(settings), {
            label: 'save inference settings',
        });
        return this.operatorState();
    }
    private async saveSettings(settings: {
        defaultBackendId?: string | null;
        allowedByoKinds?: string[];
        byoModels?: Record<string, string | null>;
    }) {
        if (settings.defaultBackendId !== undefined) {
            if (settings.defaultBackendId !== null && !(await this.store.backend(settings.defaultBackendId))) {
                throw new ByoError('Backend not found.', 404, 'inference.backend_not_found');
            }
            await this.store.setDefaultBackendId(settings.defaultBackendId);
        }
        if (settings.allowedByoKinds) {
            const unknown = settings.allowedByoKinds.filter((id) => !this.kinds.has(id));
            if (unknown.length) {
                throw new ByoError(`Unknown inference kind: ${unknown.join(', ')}.`, 400, 'inference.kind_unknown', {
                    kind: unknown.join(', '),
                });
            }
            await this.store.setAllowedByoKinds(settings.allowedByoKinds);
        }
        for (const [id, model] of Object.entries(settings.byoModels ?? {})) {
            const kind = this.kinds.get(id);
            if (!kind?.models) {
                throw new ByoError(`Unknown inference kind: ${id}.`, 400, 'inference.kind_unknown', { kind: id });
            }
            if (model !== null && !kind.models.choices.some((c) => c.id === model)) {
                throw new ByoError(`Unknown model for ${kind.label}: ${model}.`, 400, 'inference.model_unknown', {
                    kind: kind.label,
                    model,
                });
            }
            await this.store.setByoModel(id, model);
        }
    }
    /** The operator's Test: a local call to the backend's `/models` (and `/responses` on Responses), recorded. */
    async testBackend(id: string) {
        await this.seeded();
        const backend = await this.store.backend(id);
        if (!backend) {
            return undefined;
        }
        const result = backend.keyUnreadable
            ? {
                  ok: false,
                  detail: 'The stored key can’t be read (the data key or SESSION_SECRET changed); enter it again.',
              }
            : await probeBackend(
                  {
                      baseUrl: backend.config.baseUrl,
                      model: backend.config.model,
                      apiKey: backend.apiKey,
                      wireApi: this.wireApiOf(backend),
                  },
                  this.fetchImpl,
              );
        await this.store.recordTest(id, { ...result, at: Date.now() });
        const tested = await this.store.backend(id);
        // Removed while it was being tested.
        if (!tested) {
            return undefined;
        }
        return this.view(tested, await this.store.defaultBackendId());
    }

    private async kindView(userId: string, kind: ByoKind, allowed: boolean) {
        const connection = await this.store.connection(userId, kind.id);
        let status: ReturnType<ByoKind['status']> = { state: 'disconnected' };
        if (connection) {
            try {
                status = kind.status(connection);
            } catch (error) {
                reportFailure(`Inference status (${kind.id})`, [safeFailure(error)]);
                status = { state: 'error', detail: 'This connection has a problem.' };
            }
        }
        const view: UserInferenceKind = {
            id: kind.id,
            label: kind.label,
            description: kind.description,
            state: status.state,
            ...(status.detail ? { detail: status.detail } : {}),
            ...(connection ? { connectedAt: connection.createdAt } : {}),
        };
        if (!allowed) {
            view.detail = 'An operator no longer allows this kind; disconnect it.';
        }
        return view;
    }
    /** The account dialog's Inference section: allowed kinds, plus disallowed ones still connected. */
    async userState(userId: string): Promise<UserInferenceState> {
        await this.seeded();
        const allowed = await this.allowedKinds();
        const allowedIds = new Set(allowed.map((kind) => kind.id));
        const leftover = (await this.store.connectedKinds(userId))
            .filter((id) => !allowedIds.has(id))
            .map((id) => this.kinds.get(id))
            .filter((kind): kind is ByoKind => !!kind);
        const availability = await this.availability(userId);
        const kinds: UserInferenceKind[] = [];
        for (const kind of allowed) {
            kinds.push(await this.kindView(userId, kind, true));
        }
        for (const kind of leftover) {
            kinds.push(await this.kindView(userId, kind, false));
        }
        return {
            kinds,
            active:
                availability.available && availability.source && availability.label
                    ? { source: availability.source, label: availability.label }
                    : null,
        };
    }
    async userKind(userId: string, kindId: string) {
        return (await this.userState(userId)).kinds.find((kind) => kind.id === kindId);
    }
    /** An allowed kind, or the 404 a person's call answers. */
    async byoKindAllowed(kindId: string) {
        return (await this.allowedKinds()).some((entry) => entry.id === kindId);
    }
    private async allowedKind(kindId: string) {
        const kind = (await this.allowedKinds()).find((entry) => entry.id === kindId);
        if (!kind) {
            throw new ByoError('This kind of connection is not allowed.', 404, 'inference.kind_not_allowed');
        }
        return kind;
    }
    /**
     * A kind's connect step for one of a user's connections (the default
     * one unless named); only for allowed kinds. A named connection other
     * than the default must have been added first.
     */
    async connect(userId: string, kindId: string, body: unknown, connectionId = DEFAULT_CONNECTION) {
        const kind = await this.allowedKind(kindId);
        if (connectionId !== DEFAULT_CONNECTION) {
            await this.existingConnection(userId, kindId, connectionId);
        }
        return kind.connect(this.access(userId, kind, connectionId), body);
    }
    /**
     * Deletes one of a user's connections (the default one unless named),
     * after the kind's own disconnect hook; whether it existed.
     */
    async disconnect(
        userId: string,
        kindId: string,
        connectionId = DEFAULT_CONNECTION,
        { check }: { check?: () => void | Promise<void> } = {},
    ) {
        const now = this.clock();
        if (!(await this.store.beginRemoval(userId, kindId, connectionId, now + REMOVAL_MS, now))) {
            throw removing();
        }
        try {
            await check?.();
            // The removal goes ahead: a sign-in begun before never saves.
            await this.store.advanceGeneration(userId, kindId, connectionId);
            return await this.removeConnection(userId, kindId, connectionId);
        } finally {
            await this.store.endRemoval(userId, kindId, connectionId).catch(() => {});
        }
    }
    async connectionLifecycle(userId: string, kindId: string, connectionId: string) {
        const claim = await this.store.connectionClaim(userId, kindId, connectionId);
        const stored = await this.store.connection(userId, kindId, connectionId);
        return {
            exists: !!stored,
            generation: claim.generation,
            removing: claim.removingUntil > this.clock(),
        };
    }
    private async removeConnection(userId: string, kindId: string, connectionId: string) {
        const kind = this.kinds.get(kindId);
        const connection = await this.store.connection(userId, kindId, connectionId);
        if (kind?.disconnect && connection) {
            await kind
                .disconnect(connection)
                .catch((error) => reportFailure(`Inference disconnect (${kindId})`, [safeFailure(error)]));
        }
        return this.uow.run(
            async () => {
                const existed = (await this.store.connections(userId, kindId)).some(
                    (entry) => entry.connectionId === connectionId,
                );
                await this.store.deleteConnection(userId, kindId, connectionId);
                return existed;
            },
            { label: 'remove inference connection' },
        );
    }
    /** How many connections `forgetUser` would delete (a deactivation preview). */
    async connectionCountOf(userId: string) {
        return this.store.connectionCount(userId);
    }
    /** Deletes every connection of a removed user, of every kind. */
    async forgetUser(userId: string) {
        for (const kind of await this.store.connectedKinds(userId)) {
            for (const { connectionId } of await this.store.connections(userId, kind)) {
                // One already being removed is left to that removal.
                await this.disconnect(userId, kind, connectionId).catch((error: unknown) => {
                    if (!(error instanceof ByoError && error.code === 'inference.connection_removing')) {
                        throw error;
                    }
                });
            }
        }
    }

    /** A person's connection of a kind, or the 404 their call answers. */
    private async existingConnection(userId: string, kindId: string, connectionId: string) {
        const found = CONNECTION_ID.test(connectionId)
            ? (await this.store.connections(userId, kindId)).find((entry) => entry.connectionId === connectionId)
            : undefined;
        if (!found) {
            throw new ByoError('Connection not found.', 404, 'inference.connection_not_found');
        }
        return found;
    }
    /** A label as a person typed it, trimmed; or the 400 their call answers. */
    private labelOf(label: unknown) {
        const trimmed = typeof label === 'string' ? label.trim() : '';
        // oxlint-disable-next-line no-control-regex -- a label is one line of plain text
        if (!trimmed || [...trimmed].length > CONNECTION_LABEL_MAX || /[\u0000-\u001f\u007f]/.test(trimmed)) {
            throw new ByoError(
                `Give the connection a name of 1 to ${CONNECTION_LABEL_MAX} characters.`,
                400,
                'inference.connection_label_invalid',
                { max: CONNECTION_LABEL_MAX },
            );
        }
        return trimmed;
    }
    /** One connection as the person's own lists show it: nothing secret. */
    private connectionView(
        kind: ByoKind | undefined,
        entry: Awaited<ReturnType<InferenceStore['connections']>>[number],
    ): ByoConnectionView {
        let status: ByoStatus;
        if (!entry.connection || !kind) {
            status = { state: 'error', detail: 'This connection can’t be read here; sign in again.' };
        } else {
            try {
                status = kind.status(entry.connection);
            } catch (error) {
                reportFailure(`Inference status (${kind.id})`, [safeFailure(error)]);
                status = { state: 'error', detail: 'This connection has a problem.' };
            }
        }
        const { label, plan, usage } = entry.meta;
        return {
            connectionId: entry.connectionId,
            ...(typeof label === 'string' && label ? { label } : {}),
            status,
            ...(typeof plan === 'string' && plan ? { plan } : {}),
            ...(usage && typeof usage === 'object' ? { usage: usage as AccountUsage } : {}),
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
        };
    }
    /**
     * A live rate-limit read of a connection, at most once a minute per
     * connection: the check and the claim are one unit of work on the
     * connection's own `usageReadAt`, so two runtimes share the minute.
     * Within it, the last reading stored (from a model call or a read).
     */
    async connectionUsage(userId: string, kindId: string, connectionId: string): Promise<AccountUsage | undefined> {
        const kind = await this.allowedKind(kindId);
        const now = this.clock();
        const claimed = await this.uow.run(
            async () => {
                const entry = await this.existingConnection(userId, kindId, connectionId);
                const last = entry.meta.usageReadAt;
                if (typeof last === 'number' && now - last < USAGE_READ_MS && now >= last) {
                    return { fresh: false as const, entry };
                }
                await this.store.patchConnectionMeta(userId, kindId, connectionId, { usageReadAt: now });
                return { fresh: true as const, entry };
            },
            { label: 'claim inference usage read' },
        );
        const stored = (claimed.entry.meta.usage as AccountUsage | undefined) ?? undefined;
        if (!claimed.fresh) {
            return stored;
        }
        if (!kind.liveUsage) {
            throw new ByoError('This kind of connection can’t report its usage.', 409, 'inference.usage_not_supported');
        }
        // A refresh the read needs takes the connection's lease (its access).
        const connection = await this.store.connection(userId, kindId, connectionId);
        if (!connection) {
            throw new ByoError(
                'This connection can’t be read here; sign in again.',
                409,
                'inference.connection_needs_sign_in',
            );
        }
        const usage = await kind.liveUsage(connection, this.access(userId, kind, connectionId));
        await this.store.patchConnectionMeta(userId, kindId, connectionId, { usage });
        return usage;
    }
    /** A person's connections of a kind, oldest first. */
    async connections(userId: string, kindId: string): Promise<ByoConnectionView[]> {
        const kind = this.kinds.get(kindId);
        if (!kind) {
            throw new ByoError(`Unknown inference kind: ${kindId}.`, 404, 'inference.kind_unknown', { kind: kindId });
        }
        return (await this.store.connections(userId, kindId)).map((entry) => this.connectionView(kind, entry));
    }
    /**
     * Adds a signed-out connection of an allowed kind with the person's
     * label, under the limit per kind (checked and written in one unit of
     * work, so two adds can't both pass at the limit).
     */
    async addConnection(userId: string, kindId: string, label: string): Promise<ByoConnectionView> {
        const kind = await this.allowedKind(kindId);
        const name = this.labelOf(label);
        const connectionId = randomBytes(12).toString('base64url');
        await this.uow.run(
            async () => {
                if ((await this.store.connections(userId, kindId)).length >= MAX_CONNECTIONS_PER_KIND) {
                    throw new ByoError(
                        `You can have at most ${MAX_CONNECTIONS_PER_KIND} connections of this kind.`,
                        409,
                        'inference.connection_limit',
                        { max: MAX_CONNECTIONS_PER_KIND },
                    );
                }
                await this.store.saveConnection(userId, kindId, {}, { label: name }, { connectionId });
            },
            { label: 'add inference connection' },
        );
        const entry = (await this.store.connections(userId, kindId)).find(
            (found) => found.connectionId === connectionId,
        );
        return this.connectionView(kind, entry!);
    }
    /** Changes a connection's label; false when there is no such connection. */
    async renameConnection(userId: string, kindId: string, connectionId: string, label: string) {
        const name = this.labelOf(label);
        return CONNECTION_ID.test(connectionId) && this.store.labelConnection(userId, kindId, connectionId, name);
    }
}
