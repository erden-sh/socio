import { Pencil, Plus } from 'lucide-react';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Link, type To } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    erdenFilesInOrder,
    type ErdenProject,
    type ErdenProjectWords,
    type ErdenText,
    type ErdenWord,
    type ErdenWordRef,
    type ErdenWords,
} from '@socio/shared/erden/api';
import { calledOf, calledTheSame } from '@socio/shared/erden/called';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';

import { AddWord } from './AddWord';
import { useWriting } from './use-writing';
import { WordForm } from './WordForm';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

const linkClass = 'underline underline-offset-4 hover:text-foreground';

/** Text of a project, marked with the language it is in. */
const Said = ({ of: { text, lang } }: { of: ErdenText }) => <span lang={lang}>{text}</span>;

/** Lines a meaning may have before it is folded to six: folding away one or two would save nothing. */
const LONG = 7.5;

/**
 * What a word means, its first six lines when it is long. The fold is a box that only the browser
 * scrolls: its search looks through all of the text, phrases across the cut too, and moves the box to
 * what it finds, which opens it. A wheel or a finger scrolls the page instead (no pointer events).
 */
function Meaning({ of }: { of: ErdenText }) {
    const { t } = useTranslation(['erden']);
    const id = useId();
    const text = useRef<HTMLParagraphElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const [long, setLong] = useState(false);
    const [all, setAll] = useState(false);
    useLayoutEffect(() => {
        const box = text.current!;
        const measure = () => setLong(box.scrollHeight > LONG * parseFloat(getComputedStyle(box).lineHeight));
        measure();
        const resized = new ResizeObserver(measure);
        resized.observe(box);
        return () => resized.disconnect();
    }, []);
    const folded = long && !all;
    return (
        <>
            <p
                ref={text}
                id={id}
                data-slot="erden-meaning"
                lang={of.lang}
                // Out of the way of Tab, which stops at a box that scrolls.
                tabIndex={folded ? -1 : undefined}
                onScroll={({ currentTarget }) => folded && currentTarget.scrollTop > 0 && setAll(true)}
                className={cn(
                    'max-w-prose text-sm whitespace-pre-line',
                    folded && [
                        'pointer-events-none max-h-[6lh] overflow-y-auto [scrollbar-width:none] print:max-h-none [&::-webkit-scrollbar]:hidden',
                        // The end of the sixth line fades, as the text goes on; what the search finds there can still be read.
                        'print:mask-none [mask:linear-gradient(#000_0_0)_top/100%_5lh_no-repeat,linear-gradient(to_right,#000_60%,rgb(0_0_0/0.3))_bottom/100%_1lh_no-repeat]',
                    ],
                )}
            >
                {of.text}
            </p>
            {long && (
                <Button
                    ref={button}
                    variant="link"
                    size="sm"
                    className="justify-self-start px-0 text-foreground underline print:hidden"
                    aria-expanded={all}
                    aria-controls={id}
                    onClick={() => {
                        flushSync(() => setAll(!all));
                        // Folding a very long one would leave the reader further down the page. Opened, it stays put.
                        if (all) {
                            button.current?.scrollIntoView({ block: 'nearest' });
                        }
                    }}
                >
                    {t(all ? 'erden:words.show-less' : 'erden:words.show-all')}
                </Button>
            )}
        </>
    );
}

/** The words as they were read, in which save. `saved`: a later one, for each that was changed here since. */
interface Reading extends Partial<ErdenProjectWords> {
    error?: unknown;
    saved?: ReadonlyMap<string, number>;
    /** Those that got a new text here: what language it was saved in, only reading them again says. */
    unread?: ReadonlySet<string>;
}

/**
 * What a project says in words: what each means and the rules it has to keep, then
 * what it has to do with other words, in the phone's order (`wordsRows`). The
 * browser's own search finds all of it, a folded meaning too. `otherwise` shows in its place
 * when the words take too long to read.
 */
export function ProjectWords({
    id,
    revision,
    toFile,
    otherwise,
    write,
}: {
    id: string;
    /** The save whose files the page has: a newer one may be there by now. */
    revision: number;
    /** Where a file opens, at a line of it if one is given; the first one without a name. */
    toFile: (file?: string, line?: number) => To;
    otherwise: ReactNode;
    /** For whoever may change the words: told of each save, and while someone writes. */
    write?:
        | {
              onSaved: (project: ErdenProject) => void;
              onWriting: (writing: boolean) => void;
              /** The project's first word, written just now. */
              first?: string | undefined;
          }
        | undefined;
}) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const [read, setRead] = useState<Reading>({});
    /** What was there when someone began to change a word, until they are done. */
    const [held, setHeld] = useState<Reading>();
    const [tries, setTries] = useState(0);
    useEffect(() => {
        let current = true;
        api<ErdenProjectWords>(`/erden/projects/${encodeURIComponent(id)}/words?revision=${revision}`).then(
            (answer) => current && setRead(answer),
            (error: unknown) => current && setRead({ error }),
        );
        return () => {
            current = false;
        };
    }, [id, revision, tries]);

    const now = held ?? read;
    const { words, error } = now;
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
    return (
        <WordList
            {...words}
            toFile={toFile}
            write={
                write && {
                    project: id,
                    readIn: (iri) => now.saved?.get(iri) ?? now.revision!,
                    unread: (iri) => !!now.unread?.has(iri),
                    onWriting: (writing) => {
                        setHeld(writing ? now : undefined);
                        write.onWriting(writing);
                    },
                    first: write.first,
                    onSaved: (iri, texts, savedIn, project) => {
                        // Shown at once; what else they change, such as who a word is a kind of, is read again.
                        const changed = words.words.map((word) => (word.iri === iri ? { ...word, ...texts } : word));
                        const saved = new Map(now.saved).set(iri, savedIn);
                        const before = words.words.find((word) => word.iri === iri);
                        const isNew = (['label', 'meaning'] as const).some((part) => texts[part] && !before?.[part]);
                        const unread = project && isNew ? new Set(now.unread).add(iri) : now.unread;
                        setRead({ ...now, words: { ...words, words: changed }, saved, ...(unread && { unread }) });
                        if (project) {
                            write.onSaved(project);
                        }
                    },
                    onAdded: (word, project) => {
                        // Last, so that the others keep their places.
                        const saved = new Map(now.saved).set(word.iri!, project.revision);
                        const unread = new Set(now.unread).add(word.iri!);
                        setRead({ ...now, words: { ...words, words: [...words.words, word] }, saved, unread });
                        write.onSaved(project);
                    },
                }
            }
        />
    );
}

function WordList({
    words,
    rules,
    moreWords,
    rest,
    toFile,
    write,
}: ErdenWords & {
    toFile: (file?: string, line?: number) => To;
    write?:
        | {
              project: string;
              /** The save this word was read in. */
              readIn: (iri: string) => number;
              /** Whether it has to be read again before it can be changed: for a moment, after it got a new text. */
              unread: (iri: string) => boolean;
              onWriting: (writing: boolean) => void;
              onSaved: (
                  iri: string,
                  now: Pick<ErdenWord, 'label' | 'meaning'>,
                  revision: number,
                  project?: ErdenProject,
              ) => void;
              onAdded: (word: ErdenWord, project: ErdenProject) => void;
              first: string | undefined;
          }
        | undefined;
}) {
    const { t } = useTranslation(['erden']);
    const page = useId();
    /** The address of the word that is being changed, one at a time, and of the one saved last. */
    const [open, setOpen] = useState<string>();
    const [saved, setSaved] = useState<string>();
    /** The address of the word that was added last. */
    const [added, setAdded] = useState(write?.first);
    /** Opens a word's fields, or a new word's (`''`), or closes what is open. */
    const change = (iri: string | undefined) => {
        flushSync(() => {
            setOpen(iri);
            setSaved(undefined);
            setAdded(undefined);
        });
        if (open !== undefined && iri === undefined) {
            // The button the form was opened with is back.
            document.getElementById(`${page}-change ${open}`)?.focus();
        }
    };
    useWriting(open !== undefined, (writing) => write?.onWriting(writing));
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
            {write && word.iri !== undefined && open === word.iri ? (
                <WordForm
                    project={write.project}
                    revision={write.readIn(word.iri)}
                    word={word}
                    toFile={toFile}
                    onClose={() => change(undefined)}
                    onSaved={(now, revision, project) => {
                        change(undefined);
                        setSaved(word.iri);
                        write.onSaved(word.iri!, now, revision, project);
                    }}
                />
            ) : (
                <>
                    <div className="flex items-start justify-between gap-2">
                        <h3
                            className={
                                word.label
                                    ? 'min-w-0 text-base font-medium'
                                    : 'min-w-0 text-base font-normal text-muted-foreground'
                            }
                        >
                            {word.label ? <Said of={word.label} /> : word.name}
                        </h3>
                        {write && word.iri !== undefined && (
                            <Button
                                id={`${page}-change ${word.iri}`}
                                variant="ghost"
                                size="icon"
                                className="-my-1.5 -mr-2 shrink-0 text-muted-foreground max-[700px]:-my-2.5 max-[700px]:size-11 print:hidden"
                                aria-label={t('erden:write.change', { word: calledOf(word).text })}
                                disabled={open !== undefined}
                                // Not `disabled`: the focus comes back to it.
                                aria-disabled={write.unread(word.iri) || undefined}
                                onClick={() => write.unread(word.iri!) || change(word.iri)}
                            >
                                <Pencil />
                            </Button>
                        )}
                    </div>
                    {word.meaning && <Meaning key={word.meaning.text} of={word.meaning} />}
                    {saved !== undefined && saved === word.iri && (
                        <p role="status" className="text-xs text-muted-foreground">
                            {t('erden:edit.saved')}
                        </p>
                    )}
                </>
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
                        <Meaning key={`${n} ${meaning.text}`} of={meaning} />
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
    const addedAt = added === undefined ? -1 : words.findIndex(({ iri }) => iri === added);

    return (
        <div className="grid min-w-0 gap-4" data-slot="erden-words">
            {!words.length && <p className="text-sm text-muted-foreground">{t('erden:words.none')}</p>}
            {list('class')}
            {write && open === '' && (
                <div className="rounded-xl border p-4">
                    <AddWord
                        project={write.project}
                        words={words}
                        leadTo={leadTo}
                        onClose={() => change(undefined)}
                        onAdded={({ iri, project }, { label, meaning }) => {
                            change(undefined);
                            setAdded(iri);
                            const word: ErdenWord = {
                                kind: 'class',
                                iri,
                                name: label,
                                label: { text: label },
                                meaning: { text: meaning },
                                file: erdenFilesInOrder(project.files)[0]!,
                                also: [],
                                kindOf: [],
                                rules: [],
                                moreRules: 0,
                            };
                            write.onAdded(word, project);
                        }}
                    />
                </div>
            )}
            {write && open !== '' && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 print:hidden">
                    <Button
                        id={`${page}-change `}
                        variant="outline"
                        className="max-[700px]:min-h-11"
                        disabled={open !== undefined}
                        autoFocus={write.first !== undefined}
                        onClick={() => change('')}
                    >
                        <Plus />
                        {t('erden:write.add')}
                    </Button>
                    <p role="status" className="min-w-0 text-sm wrap-anywhere text-muted-foreground empty:hidden">
                        {addedAt >= 0 && (
                            <Trans
                                t={t}
                                i18nKey="erden:write.added"
                                components={{ word: leadTo(addedAt, <Said of={calledOf(words[addedAt]!)} />) }}
                            />
                        )}
                    </p>
                </div>
            )}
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
