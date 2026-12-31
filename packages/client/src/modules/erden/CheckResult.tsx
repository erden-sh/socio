import { useState } from 'react';
import { Link, type To } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import type {
    ErdenKeptCheck,
    ErdenLastCheck,
    ErdenProject,
    ErdenProjectCheck,
    ErdenProjectSummary,
} from '@socio/shared/erden/api';
import { dateTimeFormat } from '@socio/shared/locale';

import { useErrorText } from '../../i18n/error-text';
import { useProblemText } from '../../i18n/problem-text';
import { api } from '../../lib/api';
import { LocalTime } from '../../lib/local-time';

const moment = (at: number) => dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(at);

/** One check: of which save, and what came of it. Neither an answer nor an error yet: it runs. */
interface Asked {
    id: string;
    revision: number;
    /** When the check was that was kept as they asked. */
    before?: number | undefined;
    /** With its times: it was kept. Beside an error, what is known all the same. */
    answer?: ErdenProjectCheck | ErdenKeptCheck;
    error?: unknown;
}

/** Asks Erden about a project as one save left it. */
export function useCheck(id: string) {
    const [asked, setAsked] = useState<Asked>();
    const run = async ({ revision, check }: ErdenProject) => {
        const mine: Asked = { id, revision, before: check?.checkedAt };
        setAsked(mine);
        // An answer that comes after another question is nobody's.
        const settle = (outcome: Pick<Asked, 'answer' | 'error'>) =>
            setAsked((now) => (now === mine ? { ...mine, ...outcome } : now));
        try {
            const path = `/erden/projects/${encodeURIComponent(id)}/check`;
            settle({ answer: await api<ErdenProjectCheck>(path, 'POST', { revision }) });
        } catch (error) {
            settle({ error });
        }
    };
    const last = asked?.id === id ? asked : undefined;
    return {
        run,
        busy: !!last && !last.answer && !last.error,
        /**
         * What is known of the save that is shown, and nothing of any other: what was
         * asked here, until the project is read with a check that was kept since.
         */
        of: ({ revision, check }: ErdenProject): Asked | undefined => {
            const kept = check && { id, revision, answer: check };
            if (last?.revision !== revision) {
                return kept;
            }
            if (last.error) {
                return { ...last, ...kept };
            }
            return last.answer && kept && check.checkedAt !== last.before ? kept : last;
        },
    };
}
export type Checking = ReturnType<typeof useCheck>;

/** In place of the button, for those who would have it: nothing can be checked on this server. */
export function NoCheck({ project }: { project: ErdenProject | undefined }) {
    const { t } = useTranslation(['erden']);
    return project?.canCheck === false && <p className="text-sm text-muted-foreground">{t('erden:check.nowhere')}</p>;
}

const times = ({ checkedAt, savedAt }: Pick<ErdenLastCheck, 'checkedAt' | 'savedAt'>) => ({
    checked: <LocalTime value={checkedAt} format={moment} />,
    saved: <LocalTime value={savedAt} format={moment} />,
});

/** The last check, when it was of a save before the newest: said as that, never as how the project is now. */
export function EarlierCheck({ check, toSave }: { check: ErdenLastCheck; toSave: To }) {
    const { t } = useTranslation(['erden']);
    return (
        <p data-slot="erden-earlier-check" className="text-sm text-muted-foreground">
            {t('erden:check.not-newest')}{' '}
            <Trans
                t={t}
                i18nKey={`erden:check.before-${check.status}`}
                count={check.problems}
                components={{
                    ...times(check),
                    to: (
                        <Link
                            to={toSave}
                            preventScrollReset
                            className="underline underline-offset-4 hover:text-foreground"
                        />
                    ),
                }}
            />
        </p>
    );
}

/** The last check in the list: of the newest save and what it found, or of which one it was. */
export function CheckLine({ project: { revision, lastCheck } }: { project: ErdenProjectSummary }) {
    const { t } = useTranslation(['erden']);
    return (
        lastCheck && (
            <p data-slot="erden-last-check" className="text-sm text-muted-foreground">
                <Trans
                    t={t}
                    i18nKey={
                        lastCheck.revision === revision ? `erden:list.${lastCheck.status}` : 'erden:list.not-newest'
                    }
                    count={lastCheck.problems}
                    components={times(lastCheck)}
                />
            </p>
        )
    );
}

/** What a check found, each problem with a link to its line. */
export function CheckResult({
    asked,
    toLine,
}: {
    asked: Asked | undefined;
    toLine: (file: string, line: number) => To;
}) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    if (!asked) {
        return null;
    }
    const { answer, error } = asked;
    return (
        <>
            {!!error && (
                <p role="alert" className="text-sm text-destructive">
                    {errorText(error, t('erden:check.error'))}
                </p>
            )}
            {(!error || answer) && (
                <div data-slot="erden-check" className="grid gap-3 rounded-xl border px-4 py-3 text-sm">
                    <p role="status" className="font-medium">
                        {!answer
                            ? t('erden:check.busy')
                            : answer.status === 'failed'
                              ? t('erden:check.failed', { count: answer.problems.length })
                              : t(`erden:check.${answer.status}`)}
                    </p>
                    {answer && 'checkedAt' in answer && (
                        <p className="-mt-2 text-xs text-muted-foreground">
                            <Trans t={t} i18nKey="erden:check.kept" components={times(answer)} />
                        </p>
                    )}
                    {answer && <Problems all={answer.problems} toLine={toLine} />}
                    {!!answer?.notes.length && (
                        <section className="grid gap-1.5">
                            <h2 className="font-medium text-muted-foreground">{t('erden:check.notes')}</h2>
                            <Problems all={answer.notes} toLine={toLine} />
                        </section>
                    )}
                </div>
            )}
        </>
    );
}

function Problems({ all, toLine }: { all: readonly SpecProblem[]; toLine: (file: string, line: number) => To }) {
    const { t } = useTranslation(['erden']);
    const say = useProblemText('erden');
    return (
        all.length > 0 && (
            <ul className="grid gap-1.5">
                {all.map((problem, i) => {
                    const { file, line, value, propertyName: property } = problem.params ?? {};
                    const place = typeof file === 'string' && typeof line === 'number' && (
                        <Link
                            to={toLine(file, line)}
                            preventScrollReset
                            className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
                        >
                            {t('erden:check.place', { file, line })}
                        </Link>
                    );
                    return (
                        // oxlint-disable-next-line react/no-array-index-key -- an answer never changes
                        <li key={i} className="wrap-anywhere">
                            {say(problem)}{' '}
                            {value === undefined ? (
                                place
                            ) : (
                                // Apart from the rule, whose own words may end without a period.
                                <div>
                                    {property === undefined
                                        ? t('erden:check.found', { value })
                                        : t('erden:check.value', { property, value })}{' '}
                                    {place}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        )
    );
}
