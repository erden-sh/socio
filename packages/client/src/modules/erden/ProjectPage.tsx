import { Check, Copy, Download, Pencil } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import {
    ERDEN_PROJECT_CODES,
    ERDEN_SHAPES_SUFFIX,
    erdenFilesInOrder,
    type ErdenProject,
    type ErdenProjectSave,
    type ErdenSavedFile,
} from '@socio/shared/erden/api';
import { dateTimeFormat, listFormat } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';
import { turtleTokens } from '@socio/shared/text/turtle-tokens';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { CodeLines } from '../../lib/code-lines';
import { saveFile } from '../../lib/files';
import { LocalTime } from '../../lib/local-time';
import { useCrumbTitle } from '../../shell/crumb-title';
import { WorkspacePage } from '../../views/WorkspacePage';

import { FirstWord } from './AddWord';
import { CheckResult, EarlierCheck, NoCheck, useCheck } from './CheckResult';
import { ProjectEditor } from './ProjectEditor';
import { ProjectWords } from './ProjectWords';
import { bringBack } from './save-project';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

const COPIED_MS = 2000;
const moment = (at: number) => dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(at);
const isRules = (file: string) => file.endsWith(ERDEN_SHAPES_SUFFIX);

/**
 * `/erden/:id`: what a project says in words, and its files to read, copy and
 * download, as they are now or as an earlier save left them. `?file=` (none:
 * the words) and `?save=` in the address say which, so a link shows the same,
 * and `?line=` goes to a line of the file.
 */
export function ProjectPage({ id }: { id: string }) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const [search] = useSearchParams();
    const check = useCheck(id);
    const { key } = useLocation();
    const line = /^[1-9]\d{0,6}$/.exec(search.get('line') ?? '')?.[0];
    // The same link again has another `key`, and goes there again.
    const seek = useMemo(() => (line && key ? { line: Number(line) } : undefined), [line, key]);
    const save = /^[1-9]\d{0,8}$/.exec(search.get('save') ?? '')?.[0] ?? '';
    const [shown, setShown] = useState<{ save: string; project?: ErdenProject; error?: unknown }>();
    const [saves, setSaves] = useState<ErdenProjectSave[] | 'failed'>();
    /** Counts the readings: each more reads again, and leaves what is shown when that fails. */
    const [round, setRound] = useState(0);
    const again = () => setRound((before) => before + 1);
    /** The revision the editor knows of last. */
    const [savedAs, setSavedAs] = useState(0);
    const navigate = useNavigate();
    /** An earlier save's time, once it is back as this newest one. */
    const [back, setBack] = useState<{ revision: number; savedAt: number | undefined }>();
    /** What someone who edits started from. */
    const [started, setStarted] = useState<ErdenProject>();
    const editing = !save && search.has('edit');
    /** The first word of a project, once it is written here, for as long as this part of the page shows. */
    const [first, setFirst] = useState<{ iri: string; key: string }>();
    /** What the page showed when someone began to change a word: whatever is read meanwhile waits until they are done. */
    const [held, setHeld] = useState<{ save: string; shown: typeof shown }>();
    // Back in this tab: whatever changed meanwhile shows; to who edits, once they are done.
    useLiveTopic('erden', () => {
        if (!editing && !held) {
            again();
        }
    });
    useEffect(() => {
        let current = true;
        api<ErdenProject>(`/erden/projects/${encodeURIComponent(id)}${save && `?revision=${save}`}`).then(
            (project) => current && setShown({ save, project }),
            (error: unknown) =>
                current && setShown((before) => (before?.save === save && before.project ? before : { save, error })),
        );
        return () => {
            current = false;
        };
    }, [id, save, round, editing]);
    useEffect(() => {
        let current = true;
        api<{ saves: ErdenProjectSave[] }>(`/erden/projects/${encodeURIComponent(id)}/saves`).then(
            (answer) => current && setSaves(answer.saves),
            () => current && setSaves((before) => before ?? 'failed'),
        );
        return () => {
            current = false;
        };
    }, [id, round, savedAs, editing]);

    // The name stays while another save is read; its files don't.
    const now = held?.save === save ? held.shown : shown;
    const known = now?.project;
    const { project, error } = now?.save === save ? now : {};
    useCrumbTitle(id, known?.name ?? '');
    const result = project && check.of(project);
    const onWriting = (writing: boolean) => {
        setHeld(writing ? { save, shown: now } : undefined);
        if (!writing) {
            again();
        }
    };
    const files = project ? erdenFilesInOrder(project.files) : [];
    // The first word shows as one, also where the address still names a file that was there.
    const asked = first?.key === key ? '' : (search.get('file') ?? '');
    const file = files.includes(asked) ? asked : files[0];
    /** The same page with another file or save, the rest of the address as it is. */
    const to = (change: { file?: string; save?: string; edit?: string; line?: string }) => {
        const next = new URLSearchParams(search);
        // A line is of the file it came with.
        next.delete('line');
        for (const [key, value] of Object.entries(change)) {
            if (value) {
                next.set(key, value);
            } else {
                next.delete(key);
            }
        }
        return { search: next.toString() };
    };
    const listed = Array.isArray(saves) ? saves : [];
    const earlier =
        save && save !== String(listed[0]?.revision) ? listed.find((s) => String(s.revision) === save) : undefined;

    const reading = project && file && (
        <>
            <nav
                aria-label={t('erden:project.files')}
                data-slot="erden-files"
                className="flex max-h-44 flex-wrap gap-1 overflow-y-auto"
            >
                {files.map((name) => (
                    <Link
                        key={name}
                        to={to({ file: name })}
                        replace
                        preventScrollReset
                        aria-current={name === file ? 'true' : undefined}
                        className="rounded-lg px-3 py-1.5 font-mono text-xs wrap-anywhere text-muted-foreground hover:bg-accent hover:text-foreground aria-[current]:bg-accent aria-[current]:text-foreground max-[700px]:py-3"
                    >
                        {name}
                    </Link>
                ))}
            </nav>
            <ProjectFile
                key={`${project.revision}:${file}`}
                name={file}
                text={project.files[file]!}
                seek={file === asked ? seek : undefined}
            />
        </>
    );

    const title = (
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 wrap-anywhere">{known?.name ?? t('erden:title')}</span>
            {known?.archivedAt != null && <Badge variant="secondary">{t('erden:list.archived')}</Badge>}
        </span>
    );
    const editable = !save && project?.canEdit && project.archivedAt === null;
    // Whatever is read meanwhile, also that the project is archived, the editor stays with what is
    // typed in it until they leave: saving says what changed.
    if (editing ? !started && editable : started) {
        setStarted(editing ? project : undefined);
    }
    if (editing && started) {
        return (
            <ProjectEditor
                project={started}
                title={title}
                to={to}
                seek={seek}
                check={check}
                onNewest={(now) => {
                    setShown({ save, project: now });
                    setSavedAs(now.revision);
                }}
            />
        );
    }
    return (
        <WorkspacePage
            slot="erden-project-page"
            module={MODULE_IDS.erden}
            title={title}
            actions={
                <>
                    {project?.canCheck && files.length > 0 && (
                        <Button
                            variant="outline"
                            disabled={check.busy}
                            onClick={() => void check.run(project).then(again)}
                        >
                            {t('erden:check.check')}
                        </Button>
                    )}
                    {editable && (
                        <Button variant="outline" asChild>
                            <Link to={to({ edit: '1', file: file ?? '' })}>
                                <Pencil />{' '}
                                {/* Over the words, each has a pencil of its own; with none yet, one can be added. */}
                                {asked && file ? t('erden:edit.edit') : t('erden:edit.edit-files')}
                            </Link>
                        </Button>
                    )}
                </>
            }
        >
            {error ? (
                <div className="grid justify-items-start gap-3">
                    <p role="alert" className="text-sm text-destructive">
                        {errorText(error, t('erden:project.failed'))}
                    </p>
                    <div className="flex flex-wrap gap-2">
                        <Button
                            variant="outline"
                            onClick={() => {
                                setShown(undefined);
                                again();
                            }}
                        >
                            {t('erden:list.again')}
                        </Button>
                        <Button asChild variant="ghost">
                            <Link to="/erden">{t('erden:project.back')}</Link>
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
                    <div className="grid min-w-0 gap-3">
                        {save && project && project.revision < project.latestRevision && (
                            <EarlierSave
                                key={`${project.id} ${save}`}
                                project={project}
                                save={earlier}
                                toNewest={to({ save: '' })}
                                onSaved={again}
                                onBack={({ revision }) => {
                                    setBack({ revision, savedAt: earlier?.savedAt });
                                    setSavedAs(revision);
                                    void navigate(to({ save: '' }), { preventScrollReset: true });
                                }}
                            />
                        )}
                        {back && !save && project?.revision === back.revision && (
                            <p role="status" data-slot="erden-back" className="rounded-xl bg-muted px-4 py-3 text-sm">
                                {back.savedAt ? (
                                    <Trans
                                        t={t}
                                        i18nKey="erden:earlier.is-back"
                                        components={{ time: <LocalTime value={back.savedAt} format={moment} /> }}
                                    />
                                ) : (
                                    t('erden:edit.saved')
                                )}
                            </p>
                        )}
                        <NoCheck project={project} />
                        <CheckResult asked={result} toLine={(name, at) => to({ file: name, line: String(at) })} />
                        {(!result || (!!result.error && !result.answer)) &&
                            project?.lastCheck &&
                            project.revision === project.latestRevision && (
                                <EarlierCheck
                                    check={project.lastCheck}
                                    toSave={to({ save: String(project.lastCheck.revision) })}
                                />
                            )}
                        {!project ? (
                            <Skeleton className="h-72" />
                        ) : !file && editable ? (
                            <FirstWord
                                project={id}
                                onWriting={onWriting}
                                onAdded={({ iri, project: added }) => {
                                    setFirst({ iri, key });
                                    setHeld(undefined);
                                    setShown({ save, project: added });
                                    setSavedAs(added.revision);
                                }}
                            />
                        ) : !file ? (
                            <p className="rounded-xl border border-dashed px-6 py-10 text-center text-sm text-muted-foreground">
                                {t('erden:project.no-files')}
                            </p>
                        ) : (
                            <>
                                <nav aria-label={t('erden:project.views')} className="flex gap-4 border-b text-sm">
                                    {(
                                        [
                                            [t('erden:project.words'), to({ file: '' }), !asked],
                                            [t('erden:project.files'), to({ file }), !!asked],
                                        ] as const
                                    ).map(([name, target, open]) => (
                                        <Link
                                            key={name}
                                            to={target}
                                            preventScrollReset
                                            aria-current={open ? 'page' : undefined}
                                            className="-mb-px border-b-2 border-transparent py-2 text-muted-foreground hover:text-foreground aria-[current]:border-primary aria-[current]:font-medium aria-[current]:text-foreground max-[700px]:py-3"
                                        >
                                            {name}
                                        </Link>
                                    ))}
                                </nav>
                                {asked ? (
                                    reading
                                ) : (
                                    <ProjectWords
                                        // The words stay in view while those of a newer save are read.
                                        key={save}
                                        id={id}
                                        revision={project.revision}
                                        toFile={(name = file, at) => to({ file: name, line: at ? String(at) : '' })}
                                        otherwise={reading}
                                        write={
                                            editable
                                                ? {
                                                      first: first?.key === key ? first.iri : undefined,
                                                      onWriting,
                                                      onSaved: (now) => {
                                                          setShown({ save, project: now });
                                                          setSavedAs(now.revision);
                                                      },
                                                  }
                                                : undefined
                                        }
                                    />
                                )}
                            </>
                        )}
                        {known && asked && (
                            <p className="text-xs text-muted-foreground">
                                {t('erden:project.address')}{' '}
                                <span className="font-mono wrap-anywhere">{known.namespace}</span>
                            </p>
                        )}
                    </div>
                    <section className="grid min-w-0 gap-2" data-slot="erden-saves">
                        <h2 className="text-sm font-medium">{t('erden:saves.title')}</h2>
                        {saves === 'failed' ? (
                            <p className="text-sm text-muted-foreground">{t('erden:saves.failed')}</p>
                        ) : !saves ? (
                            <Skeleton className="h-24" />
                        ) : (
                            <ul className="grid max-h-[60vh] gap-0.5 overflow-y-auto">
                                {saves.map((each, i) => {
                                    const { revision, savedByName, savedAt } = each;
                                    const open = save ? save === String(revision) : i === 0;
                                    return (
                                        <li key={revision}>
                                            <Link
                                                to={to({ save: i ? String(revision) : '' })}
                                                preventScrollReset
                                                aria-current={open ? 'true' : undefined}
                                                className="grid gap-0.5 rounded-lg px-3 py-2 text-sm hover:bg-accent aria-[current]:bg-accent"
                                            >
                                                <span className="flex flex-wrap justify-between gap-x-2">
                                                    <LocalTime value={savedAt} format={moment} />
                                                    {i === 0 && (
                                                        <span className="text-muted-foreground">
                                                            {t('erden:saves.newest')}
                                                        </span>
                                                    )}
                                                </span>
                                                <span className="text-xs wrap-anywhere text-muted-foreground">
                                                    {savedByName ?? t('erden:saves.someone')}
                                                </span>
                                                <SaveFiles save={each} />
                                            </Link>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>
                </div>
            )}
        </WorkspacePage>
    );
}

/** What a save was about, a line for each kind of change. */
function SaveFiles({ save: { revision, files, moreFiles = 0, did } }: { save: ErdenProjectSave }) {
    const { t } = useTranslation(['erden']);
    if (!files) {
        return null;
    }
    const named = (change?: ErdenSavedFile['change']) =>
        listFormat({ type: 'unit' }).format(
            files.filter((file) => !change || file.change === change).map(({ name }) => name),
        );
    const lines = files.length
        ? [
              ...(revision === 1
                  ? [t('erden:saves.first', { files: named() })]
                  : (['removed', 'added', 'changed'] as const).map(
                        (change) => named(change) && t(`erden:saves.${change}`, { files: named(change) }),
                    )),
              moreFiles > 0 && t('erden:saves.more', { count: moreFiles }),
          ]
        : [revision > 1 && t(`erden:saves.${did ?? 'no-file'}`)];
    return lines.map(
        (line) =>
            line && (
                <span key={line} className="text-xs wrap-anywhere text-muted-foreground">
                    {line}
                </span>
            ),
    );
}

/** Says that what follows isn't how the project is now, leads to that, and brings this save back for who may change it. */
function EarlierSave({
    project,
    save,
    toNewest,
    onSaved,
    onBack,
}: {
    project: ErdenProject;
    save: ErdenProjectSave | undefined;
    toNewest: { search: string };
    /** There is a save that the page hasn't read. */
    onSaved: () => void;
    /** It is back, and they still look at it. */
    onBack: (now: ErdenProject) => void;
}) {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState('');
    /** Undefined once they went elsewhere: then nothing leads them away from there. */
    const back = useRef<typeof onBack>(undefined);
    useEffect(() => {
        back.current = onBack;
        return () => {
            back.current = undefined;
        };
    }, [onBack]);
    const bring = async () => {
        setBusy(true);
        setSaid('');
        try {
            const now = await bringBack(project);
            if (now) {
                (back.current ?? onSaved)(now);
                return;
            }
            setSaid(t('erden:earlier.same'));
        } catch (error) {
            const changed = error instanceof ApiError && error.code === ERDEN_PROJECT_CODES.conflict;
            setSaid(changed ? t('erden:earlier.changed') : errorText(error, t('erden:earlier.failed')));
            if (changed) {
                onSaved();
            }
        }
        setBusy(false);
    };
    return (
        <div
            role="status"
            data-slot="erden-earlier"
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-xl bg-muted px-4 py-3 text-sm"
        >
            <span>
                {save ? (
                    <Trans
                        t={t}
                        i18nKey="erden:earlier.line-of"
                        components={{ time: <LocalTime value={save.savedAt} format={moment} /> }}
                    />
                ) : (
                    t('erden:earlier.line')
                )}
            </span>
            <span className="flex flex-wrap gap-2">
                {project.canEdit && project.archivedAt === null && (
                    <Button
                        variant="outline"
                        size="sm"
                        className="max-[700px]:h-11"
                        disabled={busy}
                        onClick={() => void bring()}
                    >
                        {t('erden:earlier.bring-back')}
                    </Button>
                )}
                <Button asChild variant="outline" size="sm" className="max-[700px]:h-11">
                    <Link to={toNewest} preventScrollReset>
                        {t('erden:earlier.back')}
                    </Link>
                </Button>
            </span>
            {said && <span className="basis-full">{said}</span>}
        </div>
    );
}

/** One file, with what can be done with it. */
function ProjectFile({ name, text, seek }: { name: string; text: string; seek: { line: number } | undefined }) {
    const { t } = useTranslation(['erden']);
    const [copied, setCopied] = useState<'copied' | 'failed'>();
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    useEffect(() => () => clearTimeout(timer.current), []);
    const copy = async () => {
        clearTimeout(timer.current);
        try {
            await navigator.clipboard.writeText(text);
            setCopied('copied');
        } catch {
            setCopied('failed');
        }
        timer.current = setTimeout(() => setCopied(undefined), COPIED_MS);
    };
    return (
        <section aria-label={name} className="min-w-0 overflow-hidden rounded-xl border" data-slot="erden-file">
            <header className="flex flex-wrap items-center gap-2 border-b py-1.5 pr-1.5 pl-3">
                <h2 className="mr-auto min-w-0 text-sm font-medium">
                    {isRules(name) ? t('erden:file.rules') : t('erden:file.words')}
                </h2>
                <Button variant="ghost" size="sm" className="max-[700px]:h-11" onClick={() => void copy()}>
                    {copied === 'copied' ? <Check /> : <Copy />}
                    <span aria-live="polite">
                        {copied === 'copied'
                            ? t('erden:file.copied')
                            : copied === 'failed'
                              ? t('erden:file.copy-failed')
                              : t('erden:file.copy')}
                    </span>
                </Button>
                <Button
                    variant="ghost"
                    size="sm"
                    className="max-[700px]:h-11"
                    onClick={() => saveFile(new Blob([text], { type: 'text/turtle;charset=utf-8' }), name)}
                >
                    <Download /> {t('erden:file.download')}
                </Button>
            </header>
            <CodeLines text={text} tokens={turtleTokens} label={name} seek={seek} />
        </section>
    );
}
