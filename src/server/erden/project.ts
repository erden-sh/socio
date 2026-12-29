/**
 * Metrics as an Erden project: the files `erden check` reads. The metrics
 * tables stay the source of truth, so these files are written afresh from them
 * and never kept. Socio writes the manifest itself and never takes one from
 * anyone. It names no dependency, so `erden install --offline` makes the lock a
 * check needs without asking anything of a registry.
 */
import { metricsTurtle, type MetricNamespaces, type VersionedMetric } from '@socio/shared/metrics/turtle';

import { ANALYTICS_NAMESPACE, ANALYTICS_SHAPES, ANALYTICS_VOCABULARY } from './vocabulary.js';

/** Each file's text by its name: all in one folder. */
export type ProjectFiles = Record<string, string>;

const ALIAS = '@workspace/metrics';

/** The project of these metrics, with Socio's vocabulary and rules: the same metrics always give the same files. */
export function metricsProject(
    metrics: readonly VersionedMetric[],
    { prefix, metrics: namespace }: Pick<MetricNamespaces, 'prefix' | 'metrics'>,
): ProjectFiles {
    const iri = namespace.slice(0, -1);
    const manifest = {
        schemaVersion: 1,
        canonicalIri: iri,
        alias: ALIAS,
        ownedIriPrefixes: [ANALYTICS_NAMESPACE, namespace],
        title: 'Metrics',
        description: 'A workspace’s metrics, in Socio’s vocabulary for them.',
        sources: {
            ontology: ['analytics.ttl', 'project.ttl', 'metrics.ttl'],
            shapes: ['shapes.ttl'],
            competencyQuestions: [],
        },
    };
    return {
        // First: it refuses a namespace that isn't one before anything holds it.
        'metrics.ttl': metricsTurtle(metrics, { prefix, metrics: namespace, vocabulary: ANALYTICS_NAMESPACE }),
        'project.ttl': `<${iri}> a <http://www.w3.org/2002/07/owl#Ontology> .\n`,
        'analytics.ttl': ANALYTICS_VOCABULARY,
        'shapes.ttl': ANALYTICS_SHAPES,
        'erden.config.json': `${JSON.stringify(manifest, null, 4)}\n`,
    };
}
