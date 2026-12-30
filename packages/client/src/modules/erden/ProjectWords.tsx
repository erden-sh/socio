import { Fragment, useEffect, useId, useState, type ReactNode } from 'react';
import { Link, type To } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { ErdenProjectWords, ErdenText, ErdenWord, ErdenWordRef, ErdenWords } from '@socio/shared/erden/api';
import { calledOf, calledTheSame } from '@socio/shared/erden/called';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

const linkClass = 'underline underline-offset-4 hover:text-foreground';

/** Text of a project, marked with the language it is in. */
const Said = ({ of: { text, lang } }: { of: ErdenText }) => <span lang={lang}>{text}</span>;

/**
 * What a project says in words: what each means and the rules it has to keep, then
 * what it has to do with other words, in the phone's order (`wordsRows`). Nothing is
 * folded, so the browser's own search finds all of it. `otherwise` shows in its place
 * when the words take too long to read.
 */
export function ProjectWords({
    id,
    revision,
    toFile,
    otherwise,
}: {
    id: string;
    /** The save whose files the page has: a newer one may be there by now. */
    revision: number;
    /** Where a file opens; the first one without a name. */
    toFile: (file?: string) => To;
    otherwise: ReactNode;
}) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const [read, setRead] = useState<{ words?: ErdenWords | null; error?: unknown }>({});
    const [tries, setTries] = useState(0);
    useEffect(() => {
        let current = true;
        api<ErdenProjectWords>(`/erden/projects/${encodeURIComponent(id)}/words?revision=${revision}`).then(
            ({ words }) => current && setRead({ words }),
            (error: unknown) => current && setRead({ error }),
        );
        return () => {
            current = false;
        };
    }, [id, revision, tries]);

    const { words, error } = read;
    if (error) {
        return (
            <div className="grid justify-items-start gap-3">
                <p role="alert" className="text-sm text-destructive">
                    {errorText(error, t('erden:words.failed'))}
                </p>
                <Button
                    variant="outline"
                    onClick={() => {
                        setRead({});
                        setTries(tries + 1);
                    }}
                >
                    {t('erden:list.again')}
                </Button>
            </div>
        );
    }
    if (words === undefined) {
        return <Skeleton className="h-72" />;
    }
    if (words === null) {
        return (
            <>
                <p role="status" className="rounded-xl bg-muted px-4 py-3 text-sm">
                    {t('erden:words.too-long')}
                </p>
                {otherwise}
            </>
        );
    }
    return <WordList {...words} toFile={toFile} />;
}

function WordList({ words, rules, moreWords, rest, toFile }: ErdenWords & { toFile: (file?: string) => To }) {
    const { t } = useTranslation(['erden']);
    const page = useId();
    const at = (word: number) => `${page}-${word}`;
    /** Leads to where a word is on the page. */
    const leadTo = (word: number, children: ReactNode) => (
        <a
            href={`#${at(word)}`}
            className={linkClass}
            onClick={(event) => {
                event.preventDefault();
                const target = document.getElementById(at(word));
                target?.scrollIntoView({ block: 'start' });
                target?.focus({ preventScroll: true });
            }}
        >
            {children}
        </a>
    );
    const ref = (to: ErdenWordRef) => (to.word === undefined ? <Said of={to} /> : leadTo(to.word, <Said of={to} />));
    const refs = (all: ErdenWordRef[]) => (
        <>
            {all.map((to, i) => (
                // oxlint-disable-next-line react/no-array-index-key -- the words of a save never change
                <Fragment key={i}>
                    {i > 0 && ', '}
                    {ref(to)}
                </Fragment>
            ))}
        </>
    );

    const same = calledTheSame(words);
    /** The others that are called the same, a line for each file they are in. */
    const called = (word: ErdenWord, i: number) =>
        same[i]!.map(({ file, here, words: those, more }) => {
            const name = <Said of={calledOf(word)} />;
            const names = refs(those.map((other) => ({ text: words[other]!.name, word: other })));
            return (
                <p key={file} data-slot="erden-called" className="text-sm text-muted-foreground">
                    {here ? (
                        <Trans
                            t={t}
                            i18nKey={those.length > 1 ? 'erden:words.others-here' : 'erden:words.another-here'}
                            components={{ name, words: names }}
                        />
                    ) : those.length > 1 ? (
                        <Trans
                            t={t}
                            i18nKey="erden:words.others"
                            components={{ name, file: <>{file}</>, words: names }}
                        />
                    ) : (
                        leadTo(
                            those[0]!,
                            <Trans t={t} i18nKey="erden:words.another" components={{ name, file: <>{file}</> }} />,
                        )
                    )}
                    {more > 0 && ` ${t('erden:words.others-more', { count: more })}`}
                </p>
            );
        });

    const entry = (word: ErdenWord, i: number) => (
        <li
            key={i}
            id={at(i)}
            tabIndex={-1}
            data-slot="erden-word"
            className="grid scroll-mt-20 gap-1.5 px-4 py-4 wrap-anywhere outline-none focus:bg-accent/50"
        >
            <h3 className={word.label ? 'text-base font-medium' : 'text-base font-normal text-muted-foreground'}>
                {word.label ? <Said of={word.label} /> : word.name}
            </h3>
            {word.meaning && (
                <p className="max-w-prose text-sm whitespace-pre-line">
                    <Said of={word.meaning} />
                </p>
            )}
            {word.rules.length > 0 && (
                <ul aria-label={t('erden:words.rules')} className="mt-1 grid list-disc gap-1 pl-5 text-sm">
                    {word.rules.map(({ rule, from }) => (
                        <li key={rule}>
                            <Said of={rules[rule]!} />
                            {from && (
                                <span className="text-muted-foreground">
                                    {' '}
                                    <Trans t={t} i18nKey="erden:words.from" components={{ word: ref(from) }} />
                                </span>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {word.moreRules > 0 && (
                <p className="text-sm text-muted-foreground">
                    {t('erden:words.more-rules', { count: word.moreRules })}
                </p>
            )}
            {word.kindOf.length > 0 && (
                <p className="text-sm text-muted-foreground">
                    <Trans t={t} i18nKey="erden:words.kind-of" components={{ words: refs(word.kindOf) }} />
                </p>
            )}
            {called(word, i)}
            {word.also.map(({ file, labels, meanings }) => (
                <div key={file} data-slot="erden-also" className="grid gap-1 border-l-2 pl-3 text-sm">
                    <p className="text-muted-foreground">
                        <Trans
                            t={t}
                            i18nKey="erden:words.also"
                            components={{
                                file: (
                                    <Link to={toFile(file)} className={linkClass}>
                                        {file}
                                    </Link>
                                ),
                            }}
                        />
                    </p>
                    {labels.map((label, n) => (
                        // oxlint-disable-next-line react/no-array-index-key -- the words of a save never change
                        <p key={n} className="font-medium">
                            <Said of={label} />
                        </p>
                    ))}
                    {meanings.map((meaning, n) => (
                        // oxlint-disable-next-line react/no-array-index-key -- the words of a save never change
                        <p key={n} className="max-w-prose whitespace-pre-line">
                            <Said of={meaning} />
                        </p>
                    ))}
                </div>
            ))}
        </li>
    );
    const list = (kind: ErdenWord['kind']) => {
        const some = words.flatMap((word, i) => (word.kind === kind ? [entry(word, i)] : []));
        return some.length > 0 && <ul className="divide-y rounded-xl border">{some}</ul>;
    };
    const properties = list('property');

    return (
        <div className="grid min-w-0 gap-4" data-slot="erden-words">
            {!words.length && <p className="text-sm text-muted-foreground">{t('erden:words.none')}</p>}
            {list('class')}
            {properties && (
                <section className="grid gap-2">
                    <h2 className="text-sm font-medium text-muted-foreground">{t('erden:words.properties')}</h2>
                    {properties}
                </section>
            )}
            {moreWords > 0 && (
                <p className="text-sm text-muted-foreground">{t('erden:words.more', { count: moreWords })}</p>
            )}
            {rest && (
                <p className="text-sm text-muted-foreground">
                    <Trans
                        t={t}
                        i18nKey="erden:words.rest"
                        components={{ files: <Link to={toFile()} className={linkClass} /> }}
                    />
                </p>
            )}
        </div>
    );
}
