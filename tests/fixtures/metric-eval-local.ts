// Testing only: what scripts/eval-metrics/local.mjs starts beside a built server.
//
//   node --import tsx tests/fixtures/metric-eval-local.ts seed <database> <data dir> <today>   prints the socio's id
//   node --import tsx tests/fixtures/metric-eval-local.ts model <port> <today> <right|careless>
import { seedMetricEval } from '../helpers/metric-eval-seed.js';
import { makeTestRuntime } from '../helpers/test-runtime.js';
import { prepareTestTemplate } from '../helpers/test-template-build.js';

import { serveMetricEvalModel } from './metric-eval-model.js';

const [what, ...args] = process.argv.slice(2);
if (what === 'seed') {
    const [database, userDataDir, today] = args as [string, string, string];
    // Its folder is under TMPDIR, which whoever starts this removes.
    prepareTestTemplate();
    const runtime = await makeTestRuntime({
        database,
        config: { sessionSecret: 'only-to-seed-0123456789', data: { userDataDir } },
    });
    const { socio } = await seedMetricEval(runtime, today);
    await runtime.dispose();
    process.stdout.write(`socio=${socio}\n`);
} else {
    const [port, today, kind] = args as [string, string, 'right' | 'careless'];
    await serveMetricEvalModel(kind, today, Number(port));
}
