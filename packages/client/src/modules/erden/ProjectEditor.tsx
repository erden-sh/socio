import { ExternalLink, Plus } from 'lucide-react';
import { Suspense, useEffect, useId, useState, type ReactNode } from 'react';
import { Link, useSearchParams, type To } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { ERDEN_FILE_NAME, ERDEN_SHAPES_SUFFIX, erdenFilesInOrder, type ErdenProject } from '@socio/shared/erden/api';
import { dateTimeFormat, listFormat } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { useProblemText } from '../../i18n/problem-text';
import { useCodeEditor } from '../../lib/code-editor/use-code-editor';
import { LocalTime } from '../../lib/local-time';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { drafted, draftKind, startOf, withDraft, type Drafts } from './edits';
import { saveProject, type SaveAnswer, type Theirs } from './save-project';
import { TurtleEditor } from './turtle-editor';

import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

/** The time of day, with the day when it wasn't today. */
const moment = (at: number) =>
    dateTimeFormat({
        ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { dateStyle: 'medium' }),
        timeStyle: 'short',
    }).format(at);
const linkClass = 'underline underline-offset-4 hover:text-foreground';
const fileOf = (problem: SpecProblem) => String(problem.params?.file ?? '');

/**
 * Changing a project's files: all of them are one save. It keeps the project it
 * started from, whatever the page reads meanwhile, and what someone typed until
 * they leave, also when they gave it up for somebody else's.
 */
export function ProjectEditor({
    project,
    title,
    to,
    onSaved,
}: {
    project: ErdenProject;
    title: ReactNode;
    /** The same page with another file, or without the editor. */
    to: (change: { file?: string; edit?: string; save?: string }) => To;
    onSaved: (project: ErdenProject) => void;
}) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const problemText = useProblemText('erden');
    const [search, setSearch] = useSearchParams();
    const { setDirty } = useShell();
    const inCode = useCodeEditor();
    const hint = useId();
    const [base, setBase] = useState(project);
    const [drafts, setDrafts] = useState<Drafts>({});
    /** Texts given up, to put back: the newest last. */
    const [aside, setAside] = useState<readonly { path: string; text: string }[]>([]);
    const [both, setBoth] = useState<{ paths: string[]; theirs: Theirs }>();
    const [saved, setSaved] = useState<Theirs>();
    const [refused, setRefused] = useState<Extract<SaveAnswer, { status: 'refused' }>>();
    const [busy, setBusy] = useState(false);
    /** Counts the texts that came from outside the editor: each opens it anew. */
    const [opened, setOpened] = useState(0);
    const [adding, setAdding] = useState(false);
    const [leaving, setLeaving] = useState<{ leave: () => void; stay: () => void }>();

    const files = drafted(base.files, drafts);
    const names = erdenFilesInOrder(files);
    const asked = search.get('file') ?? '';
    const file = Object.hasOwn(files, asked) ? asked : names[0];
    const changed = Object.keys(drafts).sort();
    const dirty = changed.length > 0;
    useEffect(() => {
        setDirty(dirty, {
            leaves: ({ search: next }) => {
                const params = new URLSearchParams(next);
                return !params.has('edit') || params.has('save');
            },
            ask: setLeaving,
        });
        return () => setDirty(false);
    }, [dirty, setDirty]);

    const open = (path: string) =>
        setSearch((before) => ({ ...Object.fromEntries(before), file: path }), {
            replace: true,
            preventScrollReset: true,
        });
    const type = (path: string, text: string) => {
        setDrafts((before) => withDraft(base.files, before, path, text));
        setSaved(undefined);
    };
    /** Puts another text for a file, or takes it out. What was typed there is kept aside. */
    const replace = (path: string, text: string | null, from = aside) => {
        const typed = drafts[path];
        setAside(typeof typed === 'string' && typed !== text ? [...from, { path, text: typed }] : from);
        setDrafts(withDraft(base.files, drafts, path, text));
        if (path === file) {
            setOpened((count) => count + 1);
        }
        setSaved(undefined);
    };
    const theirsOf = (path: string) => (Object.hasOwn(base.files, path) ? base.files[path]! : null);
    /** The files still to choose for: typing the same as theirs settles one too. */
    const unsettled = both?.paths.filter((path) => Object.hasOwn(drafts, path)) ?? [];
    /** One file fewer. */
    const chosen = (path: string) =>
        setBoth((before) => before && { ...before, paths: before.paths.filter((other) => other !== path) });
    const undo = (path: string) => {
        replace(path, theirsOf(path));
        chosen(path);
    };

    const save = async () => {
        setBusy(true);
        const answer = await saveProject(base, drafts);
        setBusy(false);
        setRefused(answer.status === 'refused' ? answer : undefined);
        setSaved(undefined);
        if (answer.status === 'refused') {
            return;
        }
        // The text that is open came from outside, unless it is what was typed.
        const now = answer.status === 'both' ? drafted(answer.project.files, answer.drafts) : answer.project.files;
        if (file && now[file] !== files[file]) {
            setOpened((count) => count + 1);
        }
        setBase(answer.project);
        setDrafts(answer.status === 'both' ? answer.drafts : {});
        setBoth(answer.status === 'both' ? { paths: answer.both, theirs: answer.theirs } : undefined);
        if (answer.status === 'saved') {
            setSaved(answer.theirs ?? { revision: answer.project.revision, files: [] });
            onSaved(answer.project);
        }
    };

    const problems = refused?.problems;
    const text = (file && files[file]) ?? '';
    const editor = file && {
        value: text,
        readOnly: busy,
        onChange: (next: string) => type(file, next),
    };
    return (
        <WorkspacePage
            slot="erden-project-editor"
            module={MODULE_IDS.erden}
            title={title}
            actions={
                <>
                    <Button variant="ghost" asChild>
                        <Link to={to({ edit: '' })}>{dirty ? t('erden:edit.cancel') : t('erden:edit.done')}</Link>
                    </Button>
                    <Button disabled={busy || !dirty || unsettled.length > 0} onClick={() => void save()}>
                        {t('erden:edit.save')}
                    </Button>
                </>
            }
        >
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
                <div className="grid min-w-0 gap-3">
                    {both && unsettled.length > 0 && (
                        <Both
                            theirs={both.theirs}
                            paths={unsettled.map((path) => ({
                                path,
                                mine: drafts[path] ?? null,
                                other: theirsOf(path),
                            }))}
                            see={(path) => to({ file: path, edit: '' })}
                            keep={chosen}
                            take={undo}
                        />
                    )}
                    {saved && (
                        <p role="status" data-slot="erden-saved" className="rounded-xl bg-muted px-4 py-3 text-sm">
                            {t('erden:edit.saved')}{' '}
                            {saved.files.length > 0 && (
                                <Trans
                                    t={t}
                                    i18nKey="erden:edit.saved-over"
                                    values={{ files: listFormat().format(saved.files) }}
                                    components={{
                                        who: (
                                            <Link
                                                to={to({
                                                    save: String(saved.revision),
                                                    file: saved.files[0]!,
                                                    edit: '',
                                                })}
                                                target="_blank"
                                                className={linkClass}
                                            >
                                                {saved.name ?? t('erden:edit.someone')}
                                            </Link>
                                        ),
                                    }}
                                />
                            )}
                        </p>
                    )}
                    {refused && (
                        <div role="alert" data-slot="erden-refused" className="grid gap-1 text-sm text-destructive">
                            {problems?.length ? (
                                <ul className="grid gap-1">
                                    {problems.map((problem) => (
                                        <li key={`${problem.path} ${problem.message}`}>
                                            <button
                                                type="button"
                                                className="border-0 bg-transparent p-0 text-left wrap-anywhere text-inherit underline underline-offset-4"
                                                onClick={() => open(fileOf(problem))}
                                            >
                                                {problemText(problem)}
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            ) : (
                                <p>{errorText(refused.error, t('erden:edit.failed'))}</p>
                            )}
                            <p className="text-muted-foreground">{t('erden:edit.not-saved')}</p>
                        </div>
                    )}
                    <nav
                        aria-label={t('erden:project.files')}
                        data-slot="erden-files"
                        className="flex max-h-44 flex-wrap items-center gap-1 overflow-y-auto"
                    >
                        {names.map((name) => (
                            <Link
                                key={name}
                                to={to({ file: name })}
                                replace
                                preventScrollReset
                                aria-current={name === file ? 'true' : undefined}
                                className="flex items-center gap-2 rounded-lg px-3 py-1.5 font-mono text-xs wrap-anywhere text-muted-foreground hover:bg-accent hover:text-foreground aria-[current]:bg-accent aria-[current]:text-foreground max-[700px]:py-3"
                            >
                                {name}
                                {Object.hasOwn(drafts, name) && (
                                    <span
                                        role="img"
                                        aria-label={t(`erden:edit.${draftKind(base.files, name, drafts[name]!)}`)}
                                        className="size-1.5 shrink-0 rounded-full bg-(--status-info)"
                                    />
                                )}
                            </Link>
                        ))}
                        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setAdding(true)}>
                            <Plus /> {t('erden:edit.add')}
                        </Button>
                    </nav>
                    {adding && (
                        <AddFile
                            taken={names}
                            onClose={() => setAdding(false)}
                            onAdd={(name) => {
                                replace(name, startOf(name, base.namespace));
                                open(name);
                                setAdding(false);
                            }}
                        />
                    )}
                    {!file || !editor ? (
                        <p className="rounded-xl border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
                            {t('erden:project.no-files')}
                        </p>
                    ) : (
                        <section aria-label={file} className="grid min-w-0 gap-1">
                            <div className="flex items-center justify-between gap-2">
                                <h2 className="text-sm font-medium">
                                    {file.endsWith(ERDEN_SHAPES_SUFFIX) ? t('erden:file.rules') : t('erden:file.words')}
                                </h2>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    disabled={busy || unsettled.includes(file)}
                                    onClick={() => replace(file, null)}
                                >
                                    {t('erden:edit.remove')}
                                </Button>
                            </div>
                            {inCode ? (
                                <>
                                    <Suspense fallback={<Skeleton className="h-[65vh] min-h-96" />}>
                                        <TurtleEditor
                                            key={`${file} ${opened}`}
                                            {...editor}
                                            file={file}
                                            label={file}
                                            describedBy={hint}
                                            problems={problems?.filter((problem) => fileOf(problem) === file)}
                                            say={problemText}
                                        />
                                    </Suspense>
                                    <p id={hint} className="text-xs text-muted-foreground">
                                        {t('erden:edit.keys')}
                                    </p>
                                </>
                            ) : (
                                <Textarea
                                    aria-label={file}
                                    {...editor}
                                    onChange={(event) => type(file, event.target.value)}
                                    aria-busy={busy}
                                    spellCheck={false}
                                    autoCapitalize="off"
                                    className="min-h-[60vh] font-mono text-xs leading-5"
                                />
                            )}
                        </section>
                    )}
                </div>
                <section className="grid min-w-0 gap-2" data-slot="erden-changes">
                    <h2 className="text-sm font-medium">{t('erden:edit.changes')}</h2>
                    {!dirty && !aside.length ? (
                        <p className="text-sm text-muted-foreground">{t('erden:edit.none')}</p>
                    ) : (
                        <ul className="divide-y rounded-xl border">
                            {changed.map((path) => (
                                <Change
                                    key={path}
                                    path={path}
                                    what={t(`erden:edit.${draftKind(base.files, path, drafts[path]!)}`)}
                                    action={t('erden:edit.undo')}
                                    label={t('erden:edit.undo-file', { file: path })}
                                    disabled={busy}
                                    onAct={() => undo(path)}
                                />
                            ))}
                            {aside.map((one, i) => (
                                <Change
                                    // oxlint-disable-next-line react/no-array-index-key -- one file may be here more than once
                                    key={`${i} ${one.path}`}
                                    path={one.path}
                                    what={t('erden:edit.aside')}
                                    action={t('erden:edit.back')}
                                    label={t('erden:edit.back-file', { file: one.path })}
                                    disabled={busy}
                                    onAct={() => {
                                        replace(
                                            one.path,
                                            one.text,
                                            aside.filter((other) => other !== one),
                                        );
                                        open(one.path);
                                    }}
                                />
                            ))}
                        </ul>
                    )}
                </section>
            </div>
            <AlertDialog
                open={!!leaving}
                onOpenChange={(shown) => {
                    if (!shown) {
                        leaving?.stay();
                        setLeaving(undefined);
                    }
                }}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>{t('erden:leave.title')}</AlertDialogTitle>
                        <AlertDialogDescription className="wrap-anywhere">
                            {t('erden:leave.line', { files: listFormat().format(changed) })}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <Button variant="outline" onClick={() => leaving?.leave()}>
                            {t('erden:leave.leave')}
                        </Button>
                        <AlertDialogAction autoFocus>{t('erden:leave.stay')}</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </WorkspacePage>
    );
}

/** What somebody else saved meanwhile, and the files to choose for: whole ones, theirs or mine. */
function Both({
    theirs: { name, savedAt, files },
    paths,
    see,
    keep,
    take,
}: {
    theirs: Theirs;
    /** Each file's two texts, `null` for one that was taken out. */
    paths: { path: string; mine: string | null; other: string | null }[];
    see: (path: string) => To;
    keep: (path: string) => void;
    take: (path: string) => void;
}) {
    const { t } = useTranslation(['erden']);
    const who = name ?? t('erden:edit.someone');
    return (
        <div
            role="alert"
            data-slot="erden-both"
            className="grid gap-3 rounded-xl border border-(--status-warning)/50 bg-(--status-warning)/10 px-4 py-3 text-sm"
        >
            <p className="font-medium">
                {savedAt ? (
                    <Trans
                        t={t}
                        i18nKey="erden:both.title-at"
                        values={{ who }}
                        components={{ time: <LocalTime value={savedAt} format={moment} /> }}
                    />
                ) : (
                    t('erden:both.title', { who })
                )}
            </p>
            <ul className="grid gap-3">
                {paths.map(({ path, mine, other }) => (
                    <li key={path} className="grid gap-2">
                        <span className="wrap-anywhere">
                            {mine === null
                                ? t('erden:both.mine-removed', { who, file: path })
                                : other === null
                                  ? t('erden:both.theirs-removed', { who, file: path })
                                  : t('erden:both.changed', { file: path })}
                        </span>
                        <span className="flex flex-wrap items-center gap-2">
                            <Button size="sm" variant="outline" onClick={() => keep(path)}>
                                {t('erden:both.keep')}
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => take(path)}>
                                {name ? t('erden:both.take', { name }) : t('erden:both.take-theirs')}
                            </Button>
                            {other !== null && (
                                <Button size="sm" variant="ghost" asChild>
                                    <Link to={see(path)} target="_blank">
                                        {name ? t('erden:both.see', { name }) : t('erden:both.see-theirs')}
                                        <ExternalLink />
                                    </Link>
                                </Button>
                            )}
                        </span>
                    </li>
                ))}
            </ul>
            {files.length > 0 && (
                <p className="text-muted-foreground">
                    {t('erden:both.others', { files: listFormat().format(files), count: files.length })}
                </p>
            )}
        </div>
    );
}

/** One line of what is changed or kept aside. */
function Change({
    path,
    what,
    action,
    label,
    disabled,
    onAct,
}: {
    path: string;
    what: string;
    action: string;
    label: string;
    disabled: boolean;
    onAct: () => void;
}) {
    return (
        <li className="flex items-center justify-between gap-2 py-1.5 pr-1.5 pl-3">
            <span className="grid min-w-0">
                <span className="font-mono text-xs wrap-anywhere">{path}</span>
                <span className="text-xs text-muted-foreground">{what}</span>
            </span>
            <Button variant="ghost" size="sm" aria-label={label} disabled={disabled} onClick={onAct}>
                {action}
            </Button>
        </li>
    );
}

/** The name of a new file. */
function AddFile({
    taken,
    onAdd,
    onClose,
}: {
    taken: readonly string[];
    onAdd: (name: string) => void;
    onClose: () => void;
}) {
    const { t } = useTranslation(['erden']);
    const id = useId();
    const [written, setWritten] = useState('');
    const [error, setError] = useState('');
    return (
        <form
            className="grid gap-1.5 rounded-xl border p-3"
            onSubmit={(event) => {
                event.preventDefault();
                const plain = written.trim().toLowerCase().replace(/\s+/g, '-');
                const name = plain.endsWith('.ttl') ? plain : `${plain}.ttl`;
                if (!ERDEN_FILE_NAME.test(name)) {
                    setError(t('erden:add.wrong'));
                } else if (taken.includes(name)) {
                    setError(t('erden:add.taken', { file: name }));
                } else {
                    onAdd(name);
                }
            }}
        >
            <label htmlFor={id} className="text-sm font-medium">
                {t('erden:add.name')}
            </label>
            <div className="flex flex-wrap gap-2">
                <Input
                    id={id}
                    className="w-64 max-w-full"
                    aria-describedby={`${id}-help`}
                    aria-invalid={!!error}
                    placeholder="products.ttl"
                    value={written}
                    onChange={(event) => setWritten(event.target.value)}
                    autoComplete="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    autoFocus
                />
                <Button type="submit" variant="outline" disabled={!written.trim()}>
                    {t('erden:add.add')}
                </Button>
                <Button type="button" variant="ghost" onClick={onClose}>
                    {t('erden:add.cancel')}
                </Button>
            </div>
            <p id={`${id}-help`} role={error ? 'alert' : undefined} className="text-xs text-muted-foreground">
                {error || t('erden:add.help')}
            </p>
        </form>
    );
}
