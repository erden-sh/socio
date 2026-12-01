import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { Trans, useTranslation } from '@socio/i18n/react';
import type { DotActivity, DotAdminDetail, DotAdminRow } from '@socio/shared/dot-admin-types';
import { dateTimeFormat } from '@socio/shared/locale';
import { MODULE_IDS } from '@socio/shared/modules';

import { useErrorText } from '../../i18n/error-text';
import { api } from '../../lib/api';
import { WorkspacePage } from '../../views/WorkspacePage';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

/** `toast.error` of a failed request, in the reader's language (`useErrorText`). */
function useFailed() {
    const errorText = useErrorText(['dots', 'workspace']);
    return useCallback((error: unknown, fallback: string) => toast.error(errorText(error, fallback)), [errorText]);
}
// The lists load in the browser, so these read the reader's locale and time zone.
const dateTime = dateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' });

/** A time as the tables show it, or the "none" mark. */
function useWhen() {
    const { t } = useTranslation(['dots']);
    return (at: number | null) => (at ? dateTime.format(at) : t('dots:none'));
}

function Status({ row }: { row: DotAdminRow }) {
    const { t } = useTranslation(['dots']);
    return row.dot.archivedAt ? (
        <Badge variant="secondary">{t('dots:status.archived')}</Badge>
    ) : (
        <Badge variant="outline">{t('dots:status.active')}</Badge>
    );
}

/** `/admin/dots`: every Dot, company Dots first, then everyone's own. */
export function DotsAdminPage() {
    const { t } = useTranslation(['dots']);
    const failed = useFailed();
    const latestT = useRef(t);
    latestT.current = t;
    const when = useWhen();
    const [rows, setRows] = useState<DotAdminRow[]>();
    useEffect(() => {
        api<{ dots: DotAdminRow[] }>('/admin/dots')
            .then((answer) => setRows(answer.dots))
            .catch((e) => failed(e, latestT.current('dots:load-failed')));
    }, [failed]);
    return (
        <WorkspacePage
            slot="admin-dots"
            module={MODULE_IDS.dots}
            title={t('dots:title')}
            description={t('dots:description')}
        >
            {!rows ? (
                <Skeleton className="h-32" />
            ) : (
                <Table data-slot="admin-dot-list">
                    <TableHeader>
                        <TableRow>
                            <TableHead>{t('dots:list.socio')}</TableHead>
                            <TableHead>{t('dots:list.owner')}</TableHead>
                            <TableHead>{t('dots:list.chats')}</TableHead>
                            <TableHead>{t('dots:list.people')}</TableHead>
                            <TableHead>{t('dots:list.last-activity')}</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {rows.map((row) => (
                            <TableRow key={row.dot.id} data-dot={row.dot.id}>
                                <TableCell>
                                    <Link to={`/admin/dots/${encodeURIComponent(row.dot.id)}`}>{row.dot.name}</Link>{' '}
                                    <Status row={row} />
                                </TableCell>
                                <TableCell>{row.ownerName ?? t('dots:list.company')}</TableCell>
                                <TableCell>{t('dots:count', { n: row.conversations })}</TableCell>
                                <TableCell>{t('dots:count', { n: row.people })}</TableCell>
                                <TableCell>{when(row.lastActivityAt)}</TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            )}
        </WorkspacePage>
    );
}

/** `/admin/dots/:dotId`: one Dot's settings, use and audit. */
export function DotAdminDetailPage({ dotId }: { dotId: string }) {
    const { t } = useTranslation(['dots']);
    const failed = useFailed();
    const latestT = useRef(t);
    latestT.current = t;
    const when = useWhen();
    const [detail, setDetail] = useState<DotAdminDetail>();
    // Older pages: their lines, names and the cursor after the last one.
    const [more, setMore] = useState<DotActivity[]>([]);
    const [names, setNames] = useState<Record<string, string>>({});
    const [next, setNext] = useState<DotAdminDetail['next']>(null);
    const [busy, setBusy] = useState(false);
    const [loading, setLoading] = useState(false);
    const path = `/admin/dots/${encodeURIComponent(dotId)}`;
    const load = useCallback(() => {
        api<DotAdminDetail>(path)
            .then((answer) => {
                setDetail(answer);
                setMore([]);
                setNames({});
                setNext(answer.next);
            })
            .catch((e) => failed(e, latestT.current('dots:detail.load-failed')));
    }, [path, failed]);
    useEffect(load, [load]);
    if (!detail) {
        return <Skeleton className="m-6 h-32" />;
    }
    const { row } = detail;
    const users = { ...detail.users, ...names };
    const dot = row.dot;
    const activity = [...detail.activity, ...more];
    const name = (id: string | null) => (id ? (users[id] ?? id) : t('dots:none'));
    const on = (value: unknown) => (value ? t('dots:detail.on') : t('dots:detail.off'));
    const spaces = detail.spaces.map((space) => space.name);
    const archive = async () => {
        setBusy(true);
        try {
            await api(`/dots/${encodeURIComponent(dot.id)}/${dot.archivedAt ? 'unarchive' : 'archive'}`, 'POST');
            load();
        } catch (e) {
            failed(e, t('dots:detail.change-failed'));
        } finally {
            setBusy(false);
        }
    };
    const older = async () => {
        if (!next || loading) {
            return;
        }
        setLoading(true);
        try {
            const page = await api<DotAdminDetail>(`${path}?before=${next.before}&skip=${next.skip}`);
            setMore((lines) => [...lines, ...page.activity]);
            setNames((known) => ({ ...known, ...page.users }));
            setNext(page.next);
        } catch (e) {
            failed(e, t('dots:detail.more-failed'));
        } finally {
            setLoading(false);
        }
    };
    return (
        <WorkspacePage
            slot="admin-dot"
            module={MODULE_IDS.dots}
            bodyClassName="grid grid-cols-1 gap-4"
            title={dot.name}
            description={
                dot.archivedAt
                    ? t('dots:detail.summary-archived', {
                          owner: row.ownerName
                              ? t('dots:detail.own', { name: row.ownerName })
                              : t('dots:detail.company'),
                          made: when(dot.createdAt),
                          archived: when(dot.archivedAt),
                          by: name(dot.archivedBy ?? null),
                      })
                    : t('dots:detail.summary', {
                          owner: row.ownerName
                              ? t('dots:detail.own', { name: row.ownerName })
                              : t('dots:detail.company'),
                          made: when(dot.createdAt),
                      })
            }
        >
            <Card>
                <CardHeader>
                    <CardTitle>{t('dots:detail.settings')}</CardTitle>
                    <CardDescription>
                        {t('dots:detail.usage', {
                            chats: t('dots:detail.chats', { count: row.conversations }),
                            people: t('dots:detail.people', { count: row.people }),
                            filings: t('dots:detail.filings', { count: detail.filings }),
                            goals: t('dots:detail.goals', { count: detail.goals.active, total: detail.goals.total }),
                        })}
                    </CardDescription>
                </CardHeader>
                <CardContent className="grid gap-2 text-sm">
                    <p className="whitespace-pre-wrap">{dot.instructions}</p>
                    <p className="text-muted-foreground">
                        <Trans
                            t={t}
                            i18nKey={dot.soul ? 'dots:detail.soul-version' : 'dots:detail.soul'}
                            values={{ version: dot.soul?.version ?? 0 }}
                            components={{
                                soul: (
                                    <Link
                                        className="underline underline-offset-2 hover:text-foreground"
                                        to={`/dots/${encodeURIComponent(dot.id)}/soul`}
                                    />
                                ),
                            }}
                        />
                    </p>
                    <p className="text-muted-foreground">
                        {t('dots:detail.switches', {
                            research: on(dot.researchAllowed),
                            memories: on(dot.memoryAllowed),
                            filing: on(dot.issuesAllowed),
                            spaces: spaces.length ? t('dots:detail.spaces', { spaces }) : t('dots:detail.no-spaces'),
                        })}
                    </p>
                    <div>
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => void archive()}>
                            {dot.archivedAt ? t('dots:detail.unarchive') : t('dots:detail.archive')}
                        </Button>
                    </div>
                </CardContent>
            </Card>
            <Card>
                <CardHeader>
                    <CardTitle>{t('dots:audit.title')}</CardTitle>
                    <CardDescription>{t('dots:audit.description')}</CardDescription>
                </CardHeader>
                <CardContent>
                    {!activity.length ? (
                        <p className="text-sm text-muted-foreground">{t('dots:audit.empty')}</p>
                    ) : (
                        <Table data-slot="admin-dot-audit">
                            <TableHeader>
                                <TableRow>
                                    <TableHead>{t('dots:audit.when')}</TableHead>
                                    <TableHead>{t('dots:audit.what')}</TableHead>
                                    <TableHead>{t('dots:audit.by')}</TableHead>
                                    <TableHead>{t('dots:audit.for')}</TableHead>
                                    <TableHead>{t('dots:audit.detail')}</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {activity.map((line, index) => (
                                    <TableRow key={`${line.at}:${index}`} data-kind={line.kind}>
                                        <TableCell className="whitespace-nowrap">{when(line.at)}</TableCell>
                                        <TableCell>
                                            <Badge variant="outline">
                                                {t(`dots:kind.${line.kind}` as 'dots:kind.turn', {
                                                    defaultValue: line.kind,
                                                })}
                                            </Badge>
                                        </TableCell>
                                        <TableCell>{name(line.actor)}</TableCell>
                                        <TableCell>{name(line.onBehalfOf)}</TableCell>
                                        <TableCell className="max-w-96 whitespace-normal [overflow-wrap:anywhere]">
                                            {line.summary}
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                    )}
                    {next && (
                        <Button variant="ghost" size="sm" disabled={loading} onClick={() => void older()}>
                            {t('dots:audit.older')}
                        </Button>
                    )}
                </CardContent>
            </Card>
            <Card>
                <CardHeader>
                    <CardTitle>{t('dots:chats.title')}</CardTitle>
                    <CardDescription>{t('dots:chats.description')}</CardDescription>
                </CardHeader>
                <CardContent className="grid gap-1 text-sm">
                    {detail.conversations.map((thread) => (
                        <span key={thread.id}>
                            {name(thread.ownerId)}{' '}
                            <span className="text-muted-foreground">
                                {t('dots:chats.started', { when: when(thread.createdAt) })}
                            </span>
                        </span>
                    ))}
                    {!detail.conversations.length && (
                        <span className="text-muted-foreground">{t('dots:chats.empty')}</span>
                    )}
                    <Link to="/admin/dots" className="mt-2">
                        {t('dots:chats.all')}
                    </Link>
                </CardContent>
            </Card>
        </WorkspacePage>
    );
}
