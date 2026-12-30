import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link, type To } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { ErdenProjectWords, ErdenText, ErdenWord, ErdenWordRef, ErdenWords } from '@socio/shared/erden/api';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

const linkClass = 'underline underline-offset-4 hover:text-foreground';

/** Text of a project, marked with the language it is in. */
const Said = ({ of: { text, lang } }: { of: ErdenText }) => <span lang={lang}>{text}</span>;

/** About six lines on a phone, cut at a space; the rest only when there is enough of it to be worth a button. */
function folded(text: string): [first: string, rest: string] {
    const [start] = /^(?:.*\n){0,5}.*/.exec(text)!;
    const [first] = /^[^]{0,280}(?=\s|$)/u.exec(start) ?? /^[^]{0,280}/u.exec(start)!;
    const rest = text.slice(first.length);
    return rest.length > 100 || rest.trim().includes('\n') ? [first, rest] : [text, ''];
}

/**
 * What a word means: its beginning, when it is long. The browser's own search
 * finds the rest too, and opens it (`until-found`, which React has no word for);
 * where a browser can't, all of it shows.
 */
function Meaning({ of }: { of: ErdenText }) {
    const { t } = useTranslation(['erden']);
    const [all, setAll] = useState(false);
    const id = useId();
    const hidden = useRef<HTMLSpanElement>(null);
    const [first, rest] = 'onbeforematch' in document.documentElement ? folded(of.text) : [of.text, ''];
    useLayoutEffect(() => {
        const text = hidden.current;
        if (!text || all) {
            return;
        }
        const open = () => setAll(true);
        text.setAttribute('hidden', 'until-found');
        text.addEventListener('beforematch', open);
        return () => {
            text.removeAttribute('hidden');
            text.removeEventListener('beforematch', open);
        };
    }, [all]);
    return (
        <>
            <p id={id} className="max-w-prose text-sm whitespace-pre-line" lang={of.lang}>
                <span className={rest && !all ? "after:content-['…']" : undefined}>{first}</span>
                {rest && (
                    <span ref={hidden} className={all ? undefined : 'block'}>
                        {rest}
                    </span>
                )}
            </p>
            {rest && (
                <Button
                    variant="link"
                    size="sm"
                    className="justify-self-start px-0 text-foreground underline"
                    aria-expanded={all}
                    aria-controls={id}
                    onClick={() => setAll(!all)}
                >
                    {t(all ? 'erden:words.show-less' : 'erden:words.show-all')}
                </Button>
            )}
        </>
    );
}

/**
 * What a project says in words: what each means, what it is a kind of and the
 * rules it has to keep. The browser's own search finds all of it. `otherwise` shows in its place when the words take too long to read.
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

/** Other words called the same that show under one. */
const MOST_CALLED = 5;
/** What someone reads as a word's name. */
const calledOf = ({ label, name }: ErdenWord): ErdenText => label ?? { text: name };

/** The places of the words that read the same, whatever their case, by how they read. */
function byName(words: readonly ErdenWord[]) {
    const places = new Map<string, number[]>();
    for (const [i, word] of words.entries()) {
        const key = keyOf(word);
        places.set(key, [...(places.get(key) ?? []), i]);
    }
    return places;
}
const keyOf = (word: ErdenWord) => calledOf(word).text.trim().replace(/\s+/g, ' ').toLowerCase();

function WordList({ words, rules, moreWords, rest, toFile }: ErdenWords & { toFile: (file?: string) => To }) {
    const { t } = useTranslation(['erden']);
    const page = useId();
    const at = (word: number) => `${page}-${word}`;
    /** Another word, which leads to where it is on the page. */
    const ref = (to: ErdenWordRef) =>
        to.word === undefined ? (
            <Said of={to} />
        ) : (
            <a
                href={`#${at(to.word)}`}
                className={linkClass}
                onClick={(event) => {
                    event.preventDefault();
                    const target = document.getElementById(at(to.word!));
                    target?.scrollIntoView({ block: 'start' });
                    target?.focus({ preventScroll: true });
                }}
            >
                <Said of={to} />
            </a>
        );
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

    const same = byName(words);
    const called = (word: ErdenWord, i: number) => {
        const others = same.get(keyOf(word))!.filter((other) => other !== i);
        const more = others.length - MOST_CALLED;
        return (
            others.length > 0 && (
                <p data-slot="erden-called" className="text-sm text-muted-foreground">
                    <Trans
                        t={t}
                        i18nKey="erden:words.called"
                        components={{
                            name: <Said of={calledOf(word)} />,
                            words: refs(
                                others
                                    .slice(0, MOST_CALLED)
                                    .map((other) => ({ text: words[other]!.name, word: other })),
                            ),
                        }}
                    />
                    {more > 0 && ` ${t('erden:words.called-more', { count: more })}`}
                </p>
            )
        );
    };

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
            {called(word, i)}
            {word.kindOf.length > 0 && (
                <p className="text-sm text-muted-foreground">
                    <Trans t={t} i18nKey="erden:words.kind-of" components={{ words: refs(word.kindOf) }} />
                </p>
            )}
            {word.meaning && <Meaning key={word.meaning.text} of={word.meaning} />}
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
                        <Meaning key={`${n} ${meaning.text}`} of={meaning} />
                    ))}
                </div>
            ))}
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
