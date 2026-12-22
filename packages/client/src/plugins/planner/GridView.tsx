import { useTranslation } from '@socio/i18n/react';
import { formatZonedLabel } from '@socio/shared/planner';

import { accountColor } from './dates';
import type { PlannedPost } from './types';

import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

export function GridView({ posts, onOpen }: { posts: PlannedPost[]; onOpen: (post: PlannedPost) => void }) {
    const { t } = useTranslation(['planner']);
    return (
        <Table>
            <TableHeader>
                <TableRow>
                    <TableHead>{t('planner:grid.when')}</TableHead>
                    <TableHead>{t('planner:grid.account')}</TableHead>
                    <TableHead>{t('planner:grid.status')}</TableHead>
                    <TableHead>{t('planner:grid.tag')}</TableHead>
                    <TableHead>{t('planner:grid.post')}</TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {posts.map((post) => (
                    <TableRow
                        key={post.id}
                        tabIndex={0}
                        className="cursor-pointer"
                        onClick={() => onOpen(post)}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                onOpen(post);
                            }
                        }}
                    >
                        <TableCell className="whitespace-nowrap">{formatZonedLabel(post.plannedAt)}</TableCell>
                        <TableCell>
                            <span className="inline-flex items-center gap-2">
                                <span
                                    className="size-2 rounded-full"
                                    style={{ background: accountColor(post.account) }}
                                    aria-hidden="true"
                                />
                                @{post.account}
                            </span>
                        </TableCell>
                        <TableCell>
                            <Badge variant="outline">{t(`planner:post-status.${post.status}`)}</Badge>
                        </TableCell>
                        <TableCell className="max-w-32 truncate">{post.topic}</TableCell>
                        <TableCell className="max-w-sm whitespace-normal">
                            <span className="line-clamp-2">{post.parts[0]?.text}</span>
                        </TableCell>
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}
