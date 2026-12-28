import { Suspense, useEffect, useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import { DASHBOARD_ROUTE_CODES, type DashboardResponse, type DashboardValidation } from '@socio/shared/dashboards/api';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { useProblemText } from '../../i18n/problem-text';
import { api, ApiError } from '../../lib/api';
import { useCrumbTitle } from '../../shell/crumb-title';
import { useShell } from '../../shell/shell-context';
import { WorkspacePage } from '../../views/WorkspacePage';

import { CodeEditor, useCodeEditor } from './code-editor';

import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';

/** A new dashboard's starting text: the smallest definition that saves. */
const STARTER = `{
  "$schema": "/api/dashboards/schema/1.json",
  "schema": 1,
  "title": "New dashboard",
  "sources": {},
  "layout": { "rows": [{ "blocks": ["intro"] }] },
  "blocks": {
    "intro": { "type": "text", "title": "About", "markdown": "What this dashboard is for." }
  }
}
`;
const PERSONAL = '__personal';

const pretty = (definition: unknown) => `${JSON.stringify(definition, null, 2)}\n`;

/**
 * A save or check the server refused with more than words: a definition's
 * problems (`dashboards.invalid`) or, on a conflict, the dashboard now.
 * `api()` keeps only the code and words, so these two read the body.
 */
async function send<T>(path: string, method: string, body: unknown) {
    let response: Response;
    try {
        response = await fetch(`/api${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
    } catch (failure) {
        // Offline or the server down: said as any other failure, and the buttons work again.
        return { ok: false as const, error: failure as Error, problems: undefined, current: undefined };
    }
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.ok) {
        return { ok: true as const, data: data as T };
    }
    return {
        ok: false as const,
        error: new ApiError(
            typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`,
            response.status,
            typeof data.code === 'string' ? data.code : undefined,
        ),
        problems: Array.isArray(data.problems) ? (data.problems as SpecProblem[]) : undefined,
        current: data.current as DashboardResponse['dashboard'] | undefined,
    };
}

/**
 * The dashboard editor (internal deployments, as the `dashboards` flag
 * is): the definition as JSON, checked against its sources on Check and
 * on save, with each problem at its JSON path. A save names the version
 * it started from; when someone saved since, it shows theirs and lets
 * the person load it or save over it.
 */
export function DashboardEditor({ id }: { id?: string }) {
    const { t } = useTranslation(['dashboards']);
    const errorText = useErrorText(['dashboards']);
    const problemWords = useProblemText('dashboards');
    const navigate = useNavigate();
    const { workspace } = useShell();
    const spaces = workspace.spaces.filter((space) => space.access === 'editor');
    const [loaded, setLoaded] = useState<DashboardResponse['dashboard']>();
    const [loadError, setLoadError] = useState<unknown>();
    const [text, setText] = useState(id ? '' : STARTER);
    const [where, setWhere] = useState(PERSONAL);
    const [problems, setProblems] = useState<SpecProblem[]>();
    const [error, setError] = useState<string>();
    const [conflict, setConflict] = useState<DashboardResponse['dashboard']>();
    const [busy, setBusy] = useState(false);
    const inCode = useCodeEditor();
    // Counts the texts put in from outside: each opens the code editor anew.
    const [opened, setOpened] = useState(0);
    const hint = useId();
    /** A problem in the reader's words, for the list and for its place in the text. */
    const say = (problem: SpecProblem) =>
        problem.code?.includes('.')
            ? errorText(new ApiError(problem.message, 400, problem.code, problem.params), problem.message)
            : problemWords(problem);

    useEffect(() => {
        if (!id) {
            return;
        }
        api<DashboardResponse>(`/dashboards/${encodeURIComponent(id)}`).then(
            (answer) => {
                setLoaded(answer.dashboard);
                setText(pretty(answer.dashboard.definition));
            },
            (failure: unknown) => setLoadError(failure),
        );
    }, [id]);

    // The header's last crumb: the saved title, nothing while it loads.
    useCrumbTitle(id ?? '', loaded?.title ?? '');

    /** The text as a definition, or why it isn't one. */
    const parsed = (): { definition: unknown } | null => {
        try {
            return { definition: JSON.parse(text) as unknown };
        } catch (failure) {
            setProblems(undefined);
            setError(t('dashboards:editor.not-json', { message: (failure as Error).message }));
            return null;
        }
    };
    const refused = (answer: { error: Error; problems?: SpecProblem[] | undefined }) => {
        setProblems(answer.problems);
        setError(answer.problems ? undefined : errorText(answer.error, t('dashboards:page.error')));
    };

    const check = async () => {
        const body = parsed();
        if (!body) {
            return;
        }
        setBusy(true);
        const answer = await send<DashboardValidation>('/dashboards/validate', 'POST', body);
        setBusy(false);
        if (answer.ok) {
            setError(undefined);
            setProblems(answer.data.problems);
        } else {
            refused(answer);
        }
    };
    const save = async (baseVersion?: number) => {
        const body = parsed();
        if (!body) {
            return;
        }
        setBusy(true);
        const answer = id
            ? await send<DashboardResponse>(`/dashboards/${encodeURIComponent(id)}`, 'PUT', {
                  baseVersion: baseVersion ?? loaded?.version ?? 1,
                  definition: body.definition,
              })
            : await send<DashboardResponse>('/dashboards', 'POST', {
                  ...(where === PERSONAL ? {} : { spaceId: where }),
                  definition: body.definition,
              });
        setBusy(false);
        if (answer.ok) {
            setConflict(undefined);
            setProblems(undefined);
            setError(undefined);
            setLoaded(answer.data.dashboard);
            toast.success(t('dashboards:editor.saved'));
            if (!id) {
                void navigate(`/dashboards/${encodeURIComponent(answer.data.dashboard.id)}/edit`, { replace: true });
            }
            return;
        }
        if (
            answer.error instanceof ApiError &&
            answer.error.code === DASHBOARD_ROUTE_CODES.conflict &&
            answer.current
        ) {
            setConflict(answer.current);
            setError(undefined);
            return;
        }
        refused(answer);
    };

    if (id && !loaded) {
        return (
            <WorkspacePage slot="dashboard-editor" module={MODULE_IDS.dashboards} title={t('dashboards:title')}>
                {loadError ? (
                    <p role="alert" className="text-sm text-destructive">
                        {errorText(loadError, t('dashboards:page.error'))}
                    </p>
                ) : (
                    <Skeleton className="h-96" />
                )}
            </WorkspacePage>
        );
    }
    return (
        <WorkspacePage
            slot="dashboard-editor"
            module={MODULE_IDS.dashboards}
            measure="form"
            title={loaded ? t('dashboards:editor.title', { title: loaded.title }) : t('dashboards:editor.title-new')}
            description={t('dashboards:editor.subtitle')}
            actions={
                <>
                    {id && (
                        <Button variant="ghost" asChild>
                            <Link to={`/dashboards/${encodeURIComponent(id)}`}>{t('dashboards:editor.cancel')}</Link>
                        </Button>
                    )}
                    <Button variant="outline" disabled={busy} onClick={() => void check()}>
                        {t('dashboards:editor.check')}
                    </Button>
                    <Button disabled={busy} onClick={() => void save()}>
                        {id ? t('dashboards:editor.save') : t('dashboards:editor.create')}
                    </Button>
                </>
            }
        >
            <div className="grid gap-4">
                {!id && (
                    <label className="grid w-fit gap-1 text-sm">
                        <span className="text-xs text-muted-foreground">{t('dashboards:editor.where')}</span>
                        <Select value={where} onValueChange={setWhere}>
                            <SelectTrigger size="sm" className="w-64">
                                <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value={PERSONAL}>{t('dashboards:editor.personal')}</SelectItem>
                                {spaces.map((space) => (
                                    <SelectItem key={space.id} value={space.id}>
                                        {space.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </label>
                )}
                {conflict && (
                    <div
                        role="alert"
                        data-slot="dashboard-conflict"
                        className="grid gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm"
                    >
                        <p>{t('dashboards:editor.conflict', { version: conflict.version })}</p>
                        <div className="flex flex-wrap gap-2">
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                    setText(pretty(conflict.definition));
                                    setOpened((count) => count + 1);
                                    // The last check was of the text this replaces.
                                    setProblems(undefined);
                                    setLoaded(conflict);
                                    setConflict(undefined);
                                }}
                            >
                                {t('dashboards:editor.take-theirs')}
                            </Button>
                            <Button size="sm" variant="destructive" onClick={() => void save(conflict.version)}>
                                {t('dashboards:editor.keep-mine')}
                            </Button>
                        </div>
                    </div>
                )}
                {error && (
                    <p role="alert" className="text-sm text-destructive">
                        {error}
                    </p>
                )}
                {problems && (
                    <div data-slot="dashboard-problems" role="status" className="grid gap-1 text-sm">
                        {problems.length ? (
                            <>
                                <p className="font-medium">
                                    {t('dashboards:editor.problems', { count: problems.length })}
                                </p>
                                <ul className="grid gap-1">
                                    {problems.map((problem) => (
                                        <li key={`${problem.path} ${problem.code ?? ''} ${problem.message}`}>
                                            <code className="rounded bg-muted px-1 text-xs">{problem.path}</code>{' '}
                                            {say(problem)}
                                        </li>
                                    ))}
                                </ul>
                            </>
                        ) : (
                            <p className="text-muted-foreground">{t('dashboards:editor.no-problems')}</p>
                        )}
                    </div>
                )}
                {inCode ? (
                    <div className="grid gap-1">
                        <span className="text-xs text-muted-foreground">{t('dashboards:editor.json')}</span>
                        <Suspense fallback={<Skeleton className="h-[65vh] min-h-96" />}>
                            <CodeEditor
                                key={opened}
                                value={text}
                                onChange={setText}
                                // As the text box below: read-only while a save is out.
                                readOnly={busy}
                                label={t('dashboards:editor.json')}
                                describedBy={hint}
                                problems={problems}
                                say={say}
                            />
                        </Suspense>
                        <p id={hint} className="text-xs text-muted-foreground">
                            {t('dashboards:editor.keys')}
                        </p>
                    </div>
                ) : (
                    <label className="grid gap-1">
                        <span className="text-xs text-muted-foreground">{t('dashboards:editor.json')}</span>
                        <Textarea
                            data-slot="dashboard-json"
                            value={text}
                            // Read-only while a save is out: a new dashboard opens on its own
                            // route once created, with the text that was saved.
                            readOnly={busy}
                            aria-busy={busy}
                            spellCheck={false}
                            onChange={(e) => setText(e.target.value)}
                            className="min-h-[60vh] font-mono text-xs leading-5"
                        />
                    </label>
                )}
            </div>
        </WorkspacePage>
    );
}
