import { ExternalLink } from 'lucide-react';
import { Link, type To } from 'react-router';

import { Trans, useTranslation } from '@socio/i18n/react';
import { dateTimeFormat, listFormat } from '@socio/shared/locale';

import { LocalTime } from '../../lib/local-time';

import type { Theirs } from './save-project';

import { Button } from '@/components/ui/button';

/** The time of day, with the day when it wasn't today. */
const moment = (at: number) =>
    dateTimeFormat({
        ...(new Date(at).toDateString() === new Date().toDateString() ? {} : { dateStyle: 'medium' }),
        timeStyle: 'short',
    }).format(at);

/** What somebody else saved meanwhile, and the files to choose for: whole ones, theirs or mine. */
export function BothChanged({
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
