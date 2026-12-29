/** Erden's checks for the features that use them, over the server's one runner, which stops with it. */
import { Effect, Layer } from 'effect';

import { ErdenChecks } from './contract.js';
import { checkMetrics } from './metric-check.js';
import { writtenProject } from './project.js';
import { ErdenRunner } from './runner.js';

export const ErdenChecksLive = (log: (line: string) => void) =>
    Layer.effect(
        ErdenChecks,
        Effect.gen(function* () {
            const runner = yield* Effect.acquireRelease(
                Effect.sync(() => new ErdenRunner({ log })),
                (made) => Effect.sync(() => made.close()),
            );
            return {
                metrics: (drafts, parts) => checkMetrics(runner, drafts, parts, log),
                project: (files, namespace) => runner.check(writtenProject(files, namespace), { notes: true }),
                installed: () => runner.installed(),
            };
        }),
    );
