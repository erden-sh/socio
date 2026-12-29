/**
 * Tells a metric's owner that its nightly values stopped because they can't read
 * its data any more: the one reason they can't find out by opening the metric.
 *
 * The morning after, once for all of their metrics it happened to: access taken
 * and given back in the night isn't worth a message. Who was told is kept, so it
 * isn't said again until the metric was recorded once more. It is kept before the
 * message goes: a crash in between loses the message rather than sending two.
 */
import { addDays, todayIn, zoneStart } from '@socio/shared/dataset-query/dates';
import { readMetricDefinition } from '@socio/shared/metrics/definition';

import type { DataSpecsShape } from '../dataspace/contract.js';
import type { AppNotice, NotifierShape, ServerNoticeWords } from '../notifications/contract.js';

import type { MetricUsesShape } from './contract.js';
import type { MetricRepository } from './domain/repositories.js';
import type { SampleRepository, ToldRepository } from './domain/samples.js';

/** How far into the workspace's day it is said. */
export const TELL_AFTER_MS = 8 * 60 * 60_000;
/** The names one message holds. */
const NAMED = 10;

export interface LostAccessPorts {
    metrics: Pick<MetricUsesShape, 'used'>;
    repo: Pick<MetricRepository, 'all'>;
    samples: Pick<SampleRepository, 'ofDay'>;
    told: ToldRepository;
    specs: Pick<DataSpecsShape, 'activePeople'>;
    /** Whether a person has metrics. */
    enabled: (userId: string) => boolean;
    notify: NotifierShape['notifyFromApp'];
    workspaceTimeZone: () => string;
    log: (line: string) => void;
    now?: () => number;
}

/** What one person is told of their metrics, by the names people know them by. */
export function lostAccessNotice(userId: string, labels: readonly string[]): AppNotice {
    const count = labels.length;
    const named = labels.slice(0, NAMED);
    const more = count - named.length;
    const values = { count, metrics: named, more };
    const names = named.join(', ') + (more ? ` and ${more} more` : '');
    const words: ServerNoticeWords = {
        title: { key: 'notifications:app.metrics.lost-access.title', values: { count, metric: labels[0]! } },
        message: {
            key: more
                ? 'notifications:app.metrics.lost-access.message-more'
                : 'notifications:app.metrics.lost-access.message',
            values,
        },
    };
    return {
        userId,
        trigger: 'metrics_lost_access',
        title: count === 1 ? `${labels[0]} is no longer recorded` : `${count} of your metrics are no longer recorded`,
        message: `${names}: not saved each night any more, because you can’t read ${count === 1 ? 'its' : 'their'} data.`,
        words,
        path: '/dashboards',
    };
}

export class LostAccess {
    private now: () => number;
    /** The day this was last looked at. */
    private done = '';

    constructor(private ports: LostAccessPorts) {
        this.now = ports.now ?? (() => Date.now());
    }

    async tick(): Promise<void> {
        const now = this.now();
        const timeZone = this.ports.workspaceTimeZone();
        const today = todayIn(timeZone, now);
        if (this.done === today || now - zoneStart(today, timeZone) < TELL_AFTER_MS) {
            return;
        }
        for (const [userId, lost] of await this.lostSince(addDays(today, -1))) {
            const fresh = new Set(await this.ports.told.tell(userId, [...lost.keys()], now));
            const labels = [...lost].flatMap(([name, label]) => (fresh.has(name) ? [label] : []));
            if (labels.length) {
                await this.ports.notify(lostAccessNotice(userId, labels)).catch((error: unknown) => {
                    const why = error instanceof Error ? error.name : 'unknown';
                    this.ports.log(`Metrics: a notice about lost access wasn't sent (${why}).`);
                });
            }
        }
        this.done = today;
    }

    /** By owner, the labels of the metrics that weren't recorded on `day` for want of access, and still can't be. */
    private async lostSince(day: string) {
        const states = new Map(
            (await this.ports.samples.ofDay(day)).flatMap(({ versionId, split, state }) =>
                split === '' ? [[versionId, state] as const] : [],
            ),
        );
        const active = new Set(this.ports.specs.activePeople());
        const lost = new Map<string, Map<string, string>>();
        const back: string[] = [];
        for (const { name, ownerUserId, versions } of states.size ? await this.ports.repo.all() : []) {
            const tried = versions.filter(({ id }) => id !== null && states.has(id));
            const without = tried.find(({ id }) => states.get(id!) === 'owner_no_access');
            if (tried.some(({ id }) => states.get(id!) === 'taken')) {
                back.push(name);
            } else if (without && active.has(ownerUserId) && this.ports.enabled(ownerUserId)) {
                const pin = { metric: name, version: without.version, versionId: without.id! };
                const [reads] = await this.ports.metrics.used({ kind: 'user', userId: ownerUserId }, [pin], 'data');
                if (!reads) {
                    const label = readMetricDefinition(without.definition)?.label ?? name;
                    lost.set(ownerUserId, (lost.get(ownerUserId) ?? new Map()).set(name, label));
                }
            }
        }
        await this.ports.told.recordedAgain(back);
        return lost;
    }
}
