import { primaryKey, sqliteTable } from 'drizzle-orm/sqlite-core';

import { enumText, flag, id, int, json, ms, str } from '@socio/data/columns.sqlite';
import type { BackendTest, InferenceCapabilities, OpenAICompatibleConfig } from '@socio/shared/inference';

/**
 * The Inference context's tables (CB-110), as `inference/migrations.ts`
 * makes them: the typed mirror the repositories query. The migrations stay
 * the source of truth; tests/inference-repositories.test.ts holds these to
 * them. Secrets are sealed text here (`SecretBox`).
 */

export const inferenceBackends = sqliteTable('inference_backends', {
    id: id().primaryKey(),
    kind: str().notNull(),
    label: str().notNull(),
    enabled: flag().notNull(),
    config: json<OpenAICompatibleConfig>().notNull(),
    /** The sealed `{ apiKey }`. */
    secrets: str(),
    capabilities: json<InferenceCapabilities>().notNull(),
    lastTest: json<BackendTest>(),
    createdAt: ms().notNull(),
    updatedAt: ms().notNull(),
});

/** Key and value; `envSeed` is sealed. */
export const inferenceSettings = sqliteTable('inference_settings', {
    key: str().primaryKey(),
    value: str().notNull(),
});

/** Each person's first (`default`) connection of a kind. */
export const userInferenceConnections = sqliteTable(
    'user_inference_connections',
    {
        userId: id().notNull(),
        kind: str().notNull(),
        /** Sealed. */
        credentials: str().notNull(),
        meta: json<Record<string, unknown>>().notNull(),
        createdAt: ms().notNull(),
        updatedAt: ms().notNull(),
        /**
         * Cross-runtime refresh lease (per-user providers step 5): the ms
         * timestamp until which another runtime is refreshing this
         * connection's token. 0 when no lease is held. A runtime acquires
         * the lease with a CAS update before refreshing a single-use refresh
         * token, so two runtimes don't both spend it.
         */
        refreshLeasedUntil: int().notNull().default(0),
        /** Which runtime holds the lease (a short id); null when none. */
        refreshLeasedBy: str(),
    },
    (table) => [primaryKey({ columns: [table.userId, table.kind] })],
);

/** A person's other connections of a kind, each with its own id (inference 4). */
export const userInferenceNamedConnections = sqliteTable(
    'user_inference_named_connections',
    {
        userId: id().notNull(),
        kind: str().notNull(),
        /** Never `default`: that one is in user_inference_connections. */
        connectionId: str().notNull(),
        /** Sealed. */
        credentials: str().notNull(),
        meta: json<Record<string, unknown>>().notNull(),
        createdAt: ms().notNull(),
        updatedAt: ms().notNull(),
        refreshLeasedUntil: int().notNull().default(0),
        refreshLeasedBy: str(),
    },
    (table) => [primaryKey({ columns: [table.userId, table.kind, table.connectionId] })],
);

/** A connection's lifecycle across runtimes (inference 5): its removal under way, and its generation. */
export const userInferenceConnectionClaims = sqliteTable(
    'user_inference_connection_claims',
    {
        userId: id().notNull(),
        kind: str().notNull(),
        connectionId: str().notNull(),
        /** Moves on with each removal; a sign-in saves only in the generation it began in. */
        generation: int().notNull().default(0),
        /** Epoch ms: a removal is under way until then (0 when none). */
        removingUntil: int().notNull().default(0),
    },
    (table) => [primaryKey({ columns: [table.userId, table.kind, table.connectionId] })],
);

/** Response times per model: numbers only, never content. */
export const inferenceTimings = sqliteTable('inference_timings', {
    key: str().notNull(),
    round: enumText(['first', 'next']).notNull(),
    at: ms().notNull(),
    promptChars: int(),
    promptTokens: int().notNull(),
    uncachedTokens: int().notNull(),
    ttftMs: int().notNull(),
});

/** Every table Inference owns (the drift and boundary tests). */
export const inferenceTables = [
    inferenceBackends,
    inferenceSettings,
    userInferenceConnections,
    userInferenceNamedConnections,
    userInferenceConnectionClaims,
    inferenceTimings,
] as const;
