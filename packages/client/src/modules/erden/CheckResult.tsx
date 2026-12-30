import { useState } from 'react';
import { Link, type To } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import type { ErdenProject, ErdenProjectCheck } from '@socio/shared/erden/api';

import { useErrorText } from '../../i18n/error-text';
import { useProblemText } from '../../i18n/problem-text';
import { api } from '../../lib/api';

/** One check: of which save, and what came of it. Neither an answer nor an error yet: it runs. */
interface Asked {
    id: string;
    revision: number;
    answer?: ErdenProjectCheck;
    error?: unknown;
}

/** Asks Erden about a project as one save left it. The answer is kept only while the page is open. */
export function useCheck(id: string) {
    const [asked, setAsked] = useState<Asked>();
    const run = async (revision: number) => {
        const mine: Asked = { id, revision };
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
        /** What is known of one save: nothing of any other. */
        of: (revision: number) => (last?.revision === revision ? last : undefined),
    };
}
export type Checking = ReturnType<typeof useCheck>;

/** In place of the button, for those who would have it: nothing can be checked on this server. */
export function NoCheck({ project }: { project: ErdenProject | undefined }) {
    const { t } = useTranslation(['erden']);
    return project?.canCheck === false && <p className="text-sm text-muted-foreground">{t('erden:check.nowhere')}</p>;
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
    if (error) {
        return (
            <p role="alert" className="text-sm text-destructive">
                {errorText(error, t('erden:check.error'))}
            </p>
        );
    }
    return (
        <div data-slot="erden-check" className="grid gap-3 rounded-xl border px-4 py-3 text-sm">
            <p role="status" className="font-medium">
                {!answer
                    ? t('erden:check.busy')
                    : answer.status === 'failed'
                      ? t('erden:check.failed', { count: answer.problems.length })
                      : t(`erden:check.${answer.status}`)}
            </p>
            {answer && <Problems all={answer.problems} toLine={toLine} />}
            {!!answer?.notes.length && (
                <section className="grid gap-1.5">
                    <h2 className="font-medium text-muted-foreground">{t('erden:check.notes')}</h2>
                    <Problems all={answer.notes} toLine={toLine} />
                </section>
            )}
        </div>
    );
}

function Problems({ all, toLine }: { all: readonly SpecProblem[]; toLine: (file: string, line: number) => To }) {
    const { t } = useTranslation(['erden']);
    const say = useProblemText('erden');
    return (
        all.length > 0 && (
            <ul className="grid gap-1.5">
                {all.map((problem, i) => {
                    const { file, line } = problem.params ?? {};
                    return (
                        // oxlint-disable-next-line react/no-array-index-key -- an answer never changes
                        <li key={i} className="wrap-anywhere">
                            {say(problem)}
                            {typeof file === 'string' && typeof line === 'number' && (
                                <>
                                    {' '}
                                    <Link
                                        to={toLine(file, line)}
                                        preventScrollReset
                                        className="text-muted-foreground underline underline-offset-4 hover:text-foreground"
                                    >
                                        {t('erden:check.place', { file, line })}
                                    </Link>
                                </>
                            )}
                        </li>
                    );
                })}
            </ul>
        )
    );
}
