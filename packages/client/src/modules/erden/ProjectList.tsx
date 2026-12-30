import { Archive, ArchiveRestore, BookA, MoreHorizontal, Pencil, Plus } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { CreateErdenProjectBody, ErdenProject, ErdenProjectSummary } from '@socio/shared/erden/api';
import { compareText, dateTimeFormat } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';
import { isAdmin } from '@socio/shared/roles';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { useLiveTopic } from '../../lib/change-channel';
import { LocalTime } from '../../lib/local-time';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { CheckLine } from './CheckResult';
import { NewProjectDialog } from './NewProjectDialog';
import { RenameDialog } from './RenameDialog';

import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';

const day = (at: number) => dateTimeFormat({ dateStyle: 'medium' }).format(at);
const read = (archived: boolean) =>
    api<{ projects: ErdenProjectSummary[] }>(`/erden/projects${archived ? '?archived=true' : ''}`).then((answer) =>
        answer.projects.sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id)),
    );

/**
 * `/erden`: the workspace's projects by name, the archived ones after them.
 * Everyone sees them all; admins also start, rename, archive and restore one.
 */
export function ProjectList() {
    const { t } = useTranslation(['erden']);
    const errorText = useErrorText(['erden']);
    const { workspace } = useShell();
    const navigate = useNavigate();
    const admin = isAdmin(workspace.user);
    const [lists, setLists] = useState<{ current: ErdenProjectSummary[]; archived: ErdenProjectSummary[] }>();
    const [error, setError] = useState<unknown>();
    const [starting, setStarting] = useState(false);
    const [renaming, setRenaming] = useState<ErdenProjectSummary>();
    const [changing, setChanging] = useState('');
    // Only the newest read's answer shows; none does once the page is gone.
    const newest = useRef(0);
    const load = useCallback(async (quiet = false) => {
        const mine = ++newest.current;
        try {
            const [current, archived] = await Promise.all([read(false), read(true)]);
            if (mine === newest.current) {
                setLists({ current, archived });
                setError(undefined);
            }
        } catch (failure) {
            if (mine === newest.current && !quiet) {
                setError(failure);
            }
        }
    }, []);
    useEffect(() => {
        const reads = newest;
        void load();
        return () => {
            reads.current++;
        };
    }, [load]);
    // Back in this tab: whatever changed meanwhile shows. With a list to see, a failure says nothing.
    useLiveTopic('erden', () => load(!!lists));

    const create = async (body: CreateErdenProjectBody) => {
        const { id } = await api<ErdenProject>('/erden/projects', 'POST', body);
        await navigate(`/erden/${id}`);
    };
    const move = async (project: ErdenProjectSummary) => {
        setChanging(project.id);
        let failure: unknown;
        try {
            await api(`/erden/projects/${project.id}/${project.archivedAt === null ? 'archive' : 'restore'}`, 'POST', {
                baseRevision: project.revision,
            });
        } catch (refusal) {
            failure = refusal;
        }
        // Read again after a refusal too: someone else may have changed it.
        await load();
        setChanging('');
        if (failure) {
            setError(failure);
        }
    };

    const row = (project: ErdenProjectSummary) => {
        const kept = project.archivedAt === null;
        return (
            <li
                key={project.id}
                data-slot="erden-project"
                className="relative flex min-w-0 items-center gap-3 px-4 py-3 hover:bg-accent/50"
            >
                <div className="min-w-0 flex-1">
                    <Link
                        to={`/erden/${project.id}`}
                        className="font-medium wrap-anywhere outline-none after:absolute after:inset-0 focus-visible:underline"
                    >
                        {project.name}
                    </Link>
                    <p className="text-sm text-muted-foreground">
                        <Trans
                            t={t}
                            i18nKey={kept ? 'erden:list.changed' : 'erden:list.archived-on'}
                            components={{
                                day: <LocalTime value={project.archivedAt ?? project.updatedAt} format={day} />,
                            }}
                        />
                    </p>
                    {kept && <CheckLine project={project} />}
                </div>
                {admin && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                id={`erden-more-${project.id}`}
                                variant="ghost"
                                size="icon"
                                className="relative z-1 shrink-0 text-muted-foreground max-[700px]:size-11"
                                aria-label={t('erden:list.more', { name: project.name })}
                                disabled={changing !== ''}
                            >
                                <MoreHorizontal />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                            {kept && (
                                <DropdownMenuItem
                                    className="max-[700px]:min-h-11"
                                    onSelect={() => setRenaming(project)}
                                >
                                    <Pencil />
                                    {t('erden:rename.rename')}
                                </DropdownMenuItem>
                            )}
                            <DropdownMenuItem className="max-[700px]:min-h-11" onSelect={() => void move(project)}>
                                {kept ? <Archive /> : <ArchiveRestore />}
                                {kept ? t('erden:list.archive') : t('erden:list.restore')}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </li>
        );
    };

    return (
        <WorkspacePage
            slot="erden-page"
            module={MODULE_IDS.erden}
            title={t('erden:title')}
            description={t('erden:subtitle')}
            actions={
                admin &&
                !!lists?.current.length && (
                    <Button onClick={() => setStarting(true)}>
                        <Plus /> {t('erden:list.new')}
                    </Button>
                )
            }
        >
            <div className="grid gap-6">
                {!!error && (
                    <div className="grid justify-items-start gap-3">
                        <p role="alert" className="text-sm text-destructive">
                            {errorText(error, t('erden:list.failed'))}
                        </p>
                        {!lists && (
                            <Button
                                variant="outline"
                                onClick={() => {
                                    setError(undefined);
                                    void load();
                                }}
                            >
                                {t('erden:list.again')}
                            </Button>
                        )}
                    </div>
                )}
                {!lists && !error && <Skeleton className="h-32" />}
                {lists && !lists.current.length && <NoProjects onStart={admin ? () => setStarting(true) : undefined} />}
                {!!lists?.current.length && (
                    <ul className="divide-y rounded-xl border" data-slot="erden-projects">
                        {lists.current.map(row)}
                    </ul>
                )}
                {!!lists?.archived.length && (
                    <section className="grid gap-2" data-slot="erden-archived">
                        <h2 className="text-sm font-medium text-muted-foreground">{t('erden:list.archived')}</h2>
                        <ul className="divide-y rounded-xl border">{lists.archived.map(row)}</ul>
                    </section>
                )}
            </div>
            {renaming && (
                <RenameDialog
                    project={renaming}
                    others={[...(lists?.current ?? []), ...(lists?.archived ?? [])]
                        .filter(({ id }) => id !== renaming.id)
                        .map(({ name }) => name)}
                    onClose={() => setRenaming(undefined)}
                    // The menu it was opened from is gone; its button isn't.
                    onClosed={() => document.getElementById(`erden-more-${renaming.id}`)?.focus()}
                    onRenamed={() => load()}
                />
            )}
            {starting && (
                <NewProjectDialog
                    taken={[...(lists?.current ?? []), ...(lists?.archived ?? [])].map((project) => project.namespace)}
                    onClose={() => setStarting(false)}
                    onCreate={create}
                />
            )}
        </WorkspacePage>
    );
}

/** With no project: what one is for and, for whoever may start one, the way to. */
function NoProjects({ onStart }: { onStart?: () => void }) {
    const { t } = useTranslation(['erden']);
    return (
        <div
            data-slot="erden-empty"
            className="grid justify-items-center gap-3 rounded-xl border border-dashed px-6 py-14 text-center"
        >
            <span
                aria-hidden
                className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"
            >
                <BookA className="size-6" />
            </span>
            <h2 className="text-lg font-medium">{t('erden:empty.title')}</h2>
            <p className="max-w-md text-sm text-muted-foreground">{t('erden:empty.line')}</p>
            {onStart && (
                <Button className="mt-2" onClick={onStart}>
                    {t('erden:list.new')}
                </Button>
            )}
        </div>
    );
}
