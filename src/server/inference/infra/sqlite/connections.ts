import { and, asc, count, eq, sql } from 'drizzle-orm';

import type { ByoConnectionRepository, ConnectionClaim, StoredConnection } from '../../domain/repositories.js';

import { SqliteRepository } from './base.js';
import { userInferenceConnectionClaims, userInferenceConnections, userInferenceNamedConnections } from './schema.js';

/** A person's first connection of a kind: the only one in user_inference_connections. */
const DEFAULT = 'default';

type DefaultRow = typeof userInferenceConnections.$inferSelect;
/** A connection's lifecycle claim row. */
const claimRow = (userId: string, kind: string, connectionId: string) =>
    and(
        eq(userInferenceConnectionClaims.userId, userId),
        eq(userInferenceConnectionClaims.kind, kind),
        eq(userInferenceConnectionClaims.connectionId, connectionId),
    );

const fromDefault = (row: DefaultRow): StoredConnection => ({ ...row, connectionId: DEFAULT });

/** The default connection's row. */
const defaultRow = (userId: string, kind: string) =>
    and(eq(userInferenceConnections.userId, userId), eq(userInferenceConnections.kind, kind));
/** A named connection's row. */
const namedRow = (userId: string, kind: string, connectionId: string) =>
    and(
        eq(userInferenceNamedConnections.userId, userId),
        eq(userInferenceNamedConnections.kind, kind),
        eq(userInferenceNamedConnections.connectionId, connectionId),
    );

/**
 * People's own connections, credentials sealed; several of one kind per
 * person. The first, `default`, is in user_inference_connections (keyed by
 * person and kind, as releases before several connections read it); the
 * others are in user_inference_named_connections (inference migration 4).
 */
export class SqliteByoConnections extends SqliteRepository implements ByoConnectionRepository {
    /** A person's turns read their default connection: prepared once. */
    private defaultQuery = this.data.uow
        .executor()
        .select()
        .from(userInferenceConnections)
        .where(
            and(
                eq(userInferenceConnections.userId, sql.placeholder('userId')),
                eq(userInferenceConnections.kind, sql.placeholder('kind')),
            ),
        )
        .prepare();
    private namedQuery = this.data.uow
        .executor()
        .select()
        .from(userInferenceNamedConnections)
        .where(
            and(
                eq(userInferenceNamedConnections.userId, sql.placeholder('userId')),
                eq(userInferenceNamedConnections.kind, sql.placeholder('kind')),
                eq(userInferenceNamedConnections.connectionId, sql.placeholder('connectionId')),
            ),
        )
        .prepare();

    async get(userId: string, kind: string, connectionId: string): Promise<StoredConnection | undefined> {
        this.data.uow.executor();
        if (connectionId === DEFAULT) {
            const row = await this.defaultQuery.get({ userId, kind });
            return row && fromDefault(row);
        }
        return this.namedQuery.get({ userId, kind, connectionId });
    }

    async list(userId: string, kind: string): Promise<StoredConnection[]> {
        const first = await this.db.select().from(userInferenceConnections).where(defaultRow(userId, kind));
        const named = await this.db
            .select()
            .from(userInferenceNamedConnections)
            .where(and(eq(userInferenceNamedConnections.userId, userId), eq(userInferenceNamedConnections.kind, kind)))
            .orderBy(asc(userInferenceNamedConnections.createdAt), asc(userInferenceNamedConnections.connectionId));
        return [...first.map(fromDefault), ...named];
    }

    save(connection: StoredConnection) {
        return this.write('save inference connection', async () => {
            const { connectionId, ...row } = connection;
            const { credentials, meta, updatedAt } = row;
            if (connectionId === DEFAULT) {
                await this.db
                    .insert(userInferenceConnections)
                    .values(row)
                    .onConflictDoUpdate({
                        target: [userInferenceConnections.userId, userInferenceConnections.kind],
                        set: { credentials, meta, updatedAt },
                    });
                return;
            }
            await this.db
                .insert(userInferenceNamedConnections)
                .values(connection)
                .onConflictDoUpdate({
                    target: [
                        userInferenceNamedConnections.userId,
                        userInferenceNamedConnections.kind,
                        userInferenceNamedConnections.connectionId,
                    ],
                    set: { credentials, meta, updatedAt },
                });
        });
    }

    setMeta(userId: string, kind: string, connectionId: string, meta: Record<string, unknown>) {
        return this.write('change inference connection', async () => {
            const updatedAt = Date.now();
            const changed =
                connectionId === DEFAULT
                    ? await this.db
                          .update(userInferenceConnections)
                          .set({ meta, updatedAt })
                          .where(defaultRow(userId, kind))
                          .returning({ kind: userInferenceConnections.kind })
                    : await this.db
                          .update(userInferenceNamedConnections)
                          .set({ meta, updatedAt })
                          .where(namedRow(userId, kind, connectionId))
                          .returning({ kind: userInferenceNamedConnections.kind });
            return changed.length > 0;
        });
    }

    remove(userId: string, kind: string, connectionId: string) {
        return this.write('remove inference connection', async () => {
            if (connectionId === DEFAULT) {
                await this.db.delete(userInferenceConnections).where(defaultRow(userId, kind));
            } else {
                await this.db.delete(userInferenceNamedConnections).where(namedRow(userId, kind, connectionId));
            }
        });
    }

    async kinds(userId: string) {
        const first = await this.db
            .select({ kind: userInferenceConnections.kind })
            .from(userInferenceConnections)
            .where(eq(userInferenceConnections.userId, userId));
        const named = await this.db
            .selectDistinct({ kind: userInferenceNamedConnections.kind })
            .from(userInferenceNamedConnections)
            .where(eq(userInferenceNamedConnections.userId, userId));
        return [...new Set([...first, ...named].map((row) => row.kind))].sort();
    }

    async count(userId: string) {
        const [first] = await this.db
            .select({ n: count() })
            .from(userInferenceConnections)
            .where(eq(userInferenceConnections.userId, userId));
        const [named] = await this.db
            .select({ n: count() })
            .from(userInferenceNamedConnections)
            .where(eq(userInferenceNamedConnections.userId, userId));
        return (first?.n ?? 0) + (named?.n ?? 0);
    }

    async all(): Promise<StoredConnection[]> {
        return [
            ...(await this.db.select().from(userInferenceConnections)).map(fromDefault),
            ...(await this.db.select().from(userInferenceNamedConnections)),
        ];
    }

    replaceCredentials(userId: string, kind: string, connectionId: string, current: string, next: string) {
        return this.write('re-seal inference connection', async () => {
            const changed =
                connectionId === DEFAULT
                    ? await this.db
                          .update(userInferenceConnections)
                          .set({ credentials: next })
                          .where(and(defaultRow(userId, kind), eq(userInferenceConnections.credentials, current)))
                          .returning({ kind: userInferenceConnections.kind })
                    : await this.db
                          .update(userInferenceNamedConnections)
                          .set({ credentials: next })
                          .where(
                              and(
                                  namedRow(userId, kind, connectionId),
                                  eq(userInferenceNamedConnections.credentials, current),
                              ),
                          )
                          .returning({ kind: userInferenceNamedConnections.kind });
            return changed.length > 0;
        });
    }

    /**
     * Acquire one connection's cross-runtime refresh lease (per-user
     * providers step 5): if no lease is held (or it has expired), set it to
     * `until` for `by`; return whether this runtime acquired it, or the
     * lease's expiry when another runtime holds it. A CAS update so two
     * runtimes can't both grab a single-use refresh token.
     */
    tryLeaseRefresh(
        userId: string,
        kind: string,
        connectionId: string,
        by: string,
        until: number,
        now: number,
    ): Promise<{ acquired: boolean; leasedUntil: number }> {
        return this.write('lease inference refresh', async () => {
            const row =
                connectionId === DEFAULT
                    ? await this.defaultQuery.get({ userId, kind })
                    : await this.namedQuery.get({ userId, kind, connectionId });
            if (!row) {
                return { acquired: false, leasedUntil: 0 };
            }
            if (row.refreshLeasedUntil > now && row.refreshLeasedBy !== by) {
                return { acquired: false, leasedUntil: row.refreshLeasedUntil };
            }
            const lease = { refreshLeasedUntil: until, refreshLeasedBy: by };
            if (connectionId === DEFAULT) {
                await this.db.update(userInferenceConnections).set(lease).where(defaultRow(userId, kind));
            } else {
                await this.db
                    .update(userInferenceNamedConnections)
                    .set(lease)
                    .where(namedRow(userId, kind, connectionId));
            }
            return { acquired: true, leasedUntil: until };
        });
    }

    /** Release the lease this runtime holds on that connection (after a refresh settles). */
    releaseLease(userId: string, kind: string, connectionId: string, by: string): Promise<void> {
        return this.write('release inference refresh lease', async () => {
            const clear = { refreshLeasedUntil: 0, refreshLeasedBy: null };
            if (connectionId === DEFAULT) {
                await this.db
                    .update(userInferenceConnections)
                    .set(clear)
                    .where(and(defaultRow(userId, kind), eq(userInferenceConnections.refreshLeasedBy, by)));
            } else {
                await this.db
                    .update(userInferenceNamedConnections)
                    .set(clear)
                    .where(
                        and(
                            namedRow(userId, kind, connectionId),
                            eq(userInferenceNamedConnections.refreshLeasedBy, by),
                        ),
                    );
            }
        });
    }

    async claim(userId: string, kind: string, connectionId: string): Promise<ConnectionClaim> {
        const [row] = await this.db
            .select({
                generation: userInferenceConnectionClaims.generation,
                removingUntil: userInferenceConnectionClaims.removingUntil,
            })
            .from(userInferenceConnectionClaims)
            .where(claimRow(userId, kind, connectionId));
        return row ?? { generation: 0, removingUntil: 0 };
    }

    beginRemoval(userId: string, kind: string, connectionId: string, until: number, now: number) {
        return this.write('begin inference connection removal', async () => {
            const current = await this.claim(userId, kind, connectionId);
            if (current.removingUntil > now) {
                return false;
            }
            await this.db
                .insert(userInferenceConnectionClaims)
                .values({ userId, kind, connectionId, generation: current.generation, removingUntil: until })
                .onConflictDoUpdate({
                    target: [
                        userInferenceConnectionClaims.userId,
                        userInferenceConnectionClaims.kind,
                        userInferenceConnectionClaims.connectionId,
                    ],
                    set: { removingUntil: until },
                });
            return true;
        });
    }

    advanceGeneration(userId: string, kind: string, connectionId: string) {
        return this.write('advance inference connection generation', async () => {
            await this.db
                .update(userInferenceConnectionClaims)
                .set({ generation: sql`${userInferenceConnectionClaims.generation} + 1` })
                .where(claimRow(userId, kind, connectionId));
        });
    }

    endRemoval(userId: string, kind: string, connectionId: string) {
        return this.write('end inference connection removal', async () => {
            await this.db
                .update(userInferenceConnectionClaims)
                .set({ removingUntil: 0 })
                .where(claimRow(userId, kind, connectionId));
        });
    }
}
