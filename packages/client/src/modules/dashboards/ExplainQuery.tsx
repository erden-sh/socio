import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { BlockState } from '@socio/plugin-ui/blocks';
import type { DashboardExplainQueryResponse, ExplainedQuery, ExplainedRead } from '@socio/shared/dashboards/explain';
import { hasRecorded } from '@socio/shared/dashboards/explain-words';
import type { JsonToken } from '@socio/shared/text/json-tokens';
import { sqlTokens } from '@socio/shared/text/sql';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';
import { CodeLines } from '../../lib/code-lines';
import { CopyButton } from '../chat/MessageActions';

import { useExplained, type FigureAsked } from './explain-asked';

import { TooltipProvider } from '@/components/ui/tooltip';

/** The query one read of the figure was worked out by; of a level's past, why there is none, which isn't asked for. */
export function ExplainQuery({ asked, read, at }: { asked: FigureAsked; read: ExplainedRead; at: 0 | 1 }) {
    return read.recorded ? <NoQuery recorded={hasRecorded(read)} /> : <Query asked={asked} at={at} />;
}

/** In place of a query: the figure was recorded, or there is none. */
function NoQuery({ recorded }: { recorded: boolean }) {
    const { t } = useTranslation(['dashboards']);
    return (
        <p className="explain-quiet">
            {t(recorded ? 'dashboards:explain.recorded.no-query' : 'dashboards:explain.recorded.no-query-figure')}
        </p>
    );
}

/** The statement, in its steps. Asked for when it shows. */
function Query({ asked, at }: { asked: FigureAsked; at: 0 | 1 }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards', 'dataspace']);
    const { answer, again } = useExplained<DashboardExplainQueryResponse>(asked, 'query', at);
    if (!answer) {
        return (
            <div className="explain-waiting" aria-busy="true">
                <span className="sr-only">{t('dashboards:explain.query.loading')}</span>
                <i />
                <i />
            </div>
        );
    }
    if ('steps' in answer) {
        return (
            <>
                <div className="explain-copy">
                    <p className="explain-quiet">{t('dashboards:explain.query.copy-includes')}</p>
                    <TooltipProvider delayDuration={300}>
                        <CopyButton text={answer.steps.map(({ sql }) => sql).join('\n')} />
                    </TooltipProvider>
                </div>
                <ol className="explain-steps">
                    {answer.steps.map((step) => (
                        <Step key={step.step} {...step} />
                    ))}
                </ol>
            </>
        );
    }
    if ('status' in answer && answer.status === 'recorded') {
        return <NoQuery recorded />;
    }
    const failure =
        'failure' in answer
            ? answer.failure
            : new ApiError(
                  ('message' in answer && answer.message) || '',
                  200,
                  'code' in answer ? answer.code : undefined,
              );
    return (
        <BlockState
            compact
            state={{
                status: 'error',
                message: errorText(failure, t('dashboards:explain.query.error')),
                onRetry: again,
            }}
        />
    );
}

/** SQL's pieces in the colors code has everywhere. */
const colored = (sql: string): JsonToken[] =>
    sqlTokens(sql).map(({ kind, text }) => ({
        kind: kind === 'keyword' ? 'key' : kind === 'name' ? 'plain' : kind === 'param' ? 'number' : kind,
        text,
    }));

/** The steps that say which rows count, and in which dates: most come for these. */
const OPEN_FIRST = ['keep', 'add_up'];

/** One step under its name. */
function Step({ step, sql }: ExplainedQuery['steps'][number]) {
    const { t } = useTranslation(['dashboards']);
    const [open, setOpen] = useState(OPEN_FIRST.includes(step));
    const id = useId();
    const name = t(`dashboards:explain.query.step.${step}`);
    return (
        <li>
            <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
                <ChevronRight aria-hidden="true" />
                {name}
            </button>
            <div id={id} hidden={!open} className="explain-sql">
                <CodeLines text={sql} tokens={colored} label={name} numbered={false} />
            </div>
        </li>
    );
}
