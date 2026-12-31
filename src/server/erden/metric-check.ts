/**
 * Drafts checked by Erden before they go live: a project of them and of the
 * published versions their ratios divide, and what it finds as problems of a
 * metric and its field. The rest of the workspace's metrics stay out of it.
 * They can't change what it says of these (`ANALYTICS_SHAPES`), and a fault of
 * theirs neither stops this person nor is told to them.
 */
import { coded } from '@socio/shared/dataset-query/spec';
import type { MetricProblem } from '@socio/shared/metrics/api';
import type { VersionedMetric } from '@socio/shared/metrics/turtle';

import type { ErdenProblem, MetricsAnswer } from './contract.js';
import { metricsProject } from './project.js';
import type { ErdenRunner } from './runner.js';

/** Only a check ever reads these files, so their address is nobody's. */
const NAMESPACE = 'https://workspace.invalid/metrics#';

/** Where a person corrects what a rule found, by the rule and the property it names. */
const FIELDS: Record<string, readonly [path: string, code: string]> = {
    'MetricShape label': ['$.label', 'metric_label_needed'],
    'MetricShape meaning': ['$.meaning', 'meaning_needed'],
    KindShape: ['$.kind', 'kind_wrong'],
    'MoneyShape basis': ['$.basis', 'basis_needed'],
    'RatioShape numerator': ['$.numerator', 'part_wrong'],
    'RatioShape denominator': ['$.denominator', 'part_wrong'],
    'RatioShape comparedBecause': ['$.comparedBecause', 'reason_needed'],
    SameCurrencyShape: ['$.denominator', 'ratio_currencies'],
    SameMoneyShape: ['$.comparedBecause', 'bases_differ'],
};
const local = (iri = '') => iri.slice(iri.lastIndexOf('#') + 1);

const problemOf = ({ definition: { metric } }: VersionedMetric, found?: ErdenProblem): MetricProblem => {
    const field = found && FIELDS[[local(found.rule), local(found.path)].filter(Boolean).join(' ')];
    return {
        ...(field
            ? coded(...field, found.message)
            : coded(
                  '$',
                  'check_failed',
                  'This metric didn’t pass its check. Ask an admin to look at the server’s log.',
              )),
        metric,
    };
};
const named = ({ definition: { metric }, version }: VersionedMetric) => `"${metric}" version ${version}`;

export async function checkMetrics(
    runner: Pick<ErdenRunner, 'check'>,
    drafts: readonly VersionedMetric[],
    parts: readonly VersionedMetric[],
    log: (line: string) => void,
): Promise<MetricsAnswer> {
    const check = (metrics: readonly VersionedMetric[]) =>
        runner.check(metricsProject(metrics, { prefix: 'ws', metrics: NAMESPACE }), { urgent: true });
    const answer = await check([...drafts, ...parts]);
    if (answer.status !== 'failed') {
        return { status: answer.status };
    }
    /** The one a problem is about: by its name, or with its version where two are there (`metricsTurtle`). */
    const about = (among: readonly VersionedMetric[], { about: iri = '' }: ErdenProblem) =>
        among.find(({ definition: { metric }, version }) =>
            [metric, `${metric}-v${version}`].some((name) => iri === NAMESPACE + name),
        );
    const own = new Map<string, MetricProblem>();
    let unplaced = false;
    for (const found of answer.problems) {
        const draft = about(drafts, found);
        const part = about(parts, found);
        if (draft) {
            const problem = problemOf(draft, found);
            own.set(`${problem.metric} ${problem.path} ${problem.code}`, problem);
        }
        unplaced ||= !draft && !part;
        const which = draft ?? part;
        log(`Erden found a problem in ${which ? `metric ${named(which)}` : 'metrics'}: ${found.message}`);
    }
    if (own.size) {
        return { status: 'failed', problems: [...own.values()] };
    }
    if (!unplaced) {
        // Only in what is published already.
        return { status: 'passed' };
    }
    // It doesn't say where. Without the drafts, is it there too?
    const before = parts.length ? await check(parts) : undefined;
    if (before && before.status !== 'passed') {
        return { status: before.status === 'failed' ? 'passed' : before.status };
    }
    log(`These metrics were not published for it: ${drafts.map(named).join(', ')}.`);
    return { status: 'failed', problems: drafts.map((draft) => problemOf(draft)) };
}
