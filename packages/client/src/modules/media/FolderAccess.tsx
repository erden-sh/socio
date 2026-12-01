import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';

import { useTranslation } from '@socio/i18n/react';
import type { GrantAccess, GrantView } from '@socio/shared/data-types';
import type { Dot } from '@socio/shared/types';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';

import { dotFolderId, fieldClass, listGrants, revokeGrant, saveGrant } from './media-api';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

/**
 * "Dot access" for a folder: the data space's folder grants on it (and on
 * the folders above it, which reach it too), changed through
 * `/api/data/grants` like on the Data page. Its words load on demand
 * (media.dialogs).
 */
export const FolderAccess = onDemand(
    ['media.dialogs'],
    function FolderAccess({ folder, dots, onClose }: { folder: string; dots: readonly Dot[]; onClose: () => void }) {
        const { t } = useTranslation(['media.dialogs']);
        const message = useErrorText(['media']);
        // The latest t and wording, for callbacks and effects that shouldn't run again when the language changes.
        const latestT = useRef(t);
        latestT.current = t;
        const latestMessage = useRef(message);
        latestMessage.current = message;
        const [grants, setGrants] = useState<GrantView[]>();
        const load = useCallback(
            () =>
                listGrants()
                    .then(setGrants)
                    .catch((e) =>
                        toast.error(latestMessage.current(e, latestT.current('media.dialogs:access.load-failed'))),
                    ),
            [],
        );
        useEffect(() => void load(), [load]);
        const here = grants?.filter((grant) => grant.folder === folder) ?? [];
        const above =
            grants?.filter((grant) => grant.folder && grant.folder !== folder && folder.startsWith(grant.folder)) ?? [];
        const owner = dotFolderId(folder);
        const ownerName = owner && dots.find((dot) => dot.id === owner)?.name;
        const save = async (dotId: string, access: GrantAccess) => {
            try {
                await saveGrant(dotId, folder, access);
                await load();
            } catch (e) {
                toast.error(message(e, latestT.current('media.dialogs:access.save-failed')));
            }
        };
        const revoke = async (id: string) => {
            try {
                await revokeGrant(id);
                await load();
            } catch (e) {
                toast.error(message(e, latestT.current('media.dialogs:access.remove-failed')));
            }
        };
        return (
            <Dialog open onOpenChange={(open) => !open && onClose()}>
                <DialogContent data-slot="media-folder-access">
                    <DialogHeader>
                        <DialogTitle>{t('media.dialogs:access.title', { folder })}</DialogTitle>
                        <DialogDescription>{t('media.dialogs:access.description')}</DialogDescription>
                    </DialogHeader>
                    {!grants ? (
                        <Skeleton className="h-24" />
                    ) : (
                        <div className="grid gap-3 text-sm">
                            {owner && (
                                <p className="text-muted-foreground">
                                    {ownerName
                                        ? t('media.dialogs:access.owner', { socio: ownerName })
                                        : t('media.dialogs:access.owner-unknown')}
                                </p>
                            )}
                            {here.map((grant) => (
                                <div
                                    key={grant.id}
                                    className="flex flex-wrap items-center gap-2"
                                    data-grant={grant.dotName}
                                >
                                    <span className="min-w-32 font-medium">{grant.dotName}</span>
                                    <select
                                        data-slot="grant-access"
                                        aria-label={t('media.dialogs:access.access-for', { socio: grant.dotName })}
                                        className={fieldClass}
                                        value={grant.access}
                                        onChange={(event) => void save(grant.dotId, event.target.value as GrantAccess)}
                                    >
                                        <option value="read">{t('media.dialogs:access.read')}</option>
                                        <option value="write">{t('media.dialogs:access.write')}</option>
                                    </select>
                                    <Button variant="ghost" size="sm" onClick={() => void revoke(grant.id)}>
                                        {t('media.dialogs:access.remove')}
                                    </Button>
                                </div>
                            ))}
                            {!here.length && !owner && (
                                <p className="text-muted-foreground">{t('media.dialogs:access.none')}</p>
                            )}
                            {above.map((grant) => (
                                <p key={grant.id} className="text-muted-foreground">
                                    {t('media.dialogs:access.above', {
                                        socio: grant.dotName,
                                        folder: grant.folder ?? '',
                                        context: grant.access === 'write' ? 'write' : undefined,
                                    })}
                                </p>
                            ))}
                            <GrantForm
                                dots={dots.filter(
                                    (dot) => dot.id !== owner && !here.some((grant) => grant.dotId === dot.id),
                                )}
                                onSave={save}
                            />
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        );
    },
);

function GrantForm({
    dots,
    onSave,
}: {
    dots: readonly Dot[];
    onSave: (dotId: string, access: GrantAccess) => Promise<void>;
}) {
    const { t } = useTranslation(['media.dialogs']);
    const [dotId, setDotId] = useState('');
    const [access, setAccess] = useState<GrantAccess>('read');
    if (!dots.length) {
        return null;
    }
    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (!dotId) {
            return;
        }
        void onSave(dotId, access).then(() => setDotId(''));
    };
    return (
        <form className="flex flex-wrap items-center gap-2" onSubmit={submit}>
            <select
                data-slot="grant-dot"
                aria-label={t('media.dialogs:access.socio')}
                className={fieldClass}
                value={dotId}
                onChange={(event) => setDotId(event.target.value)}
            >
                <option value="">{t('media.dialogs:access.pick')}</option>
                {dots.map((dot) => (
                    <option key={dot.id} value={dot.id}>
                        {dot.name}
                    </option>
                ))}
            </select>
            <select
                data-slot="grant-new-access"
                aria-label={t('media.dialogs:access.access')}
                className={fieldClass}
                value={access}
                onChange={(event) => setAccess(event.target.value as GrantAccess)}
            >
                <option value="read">{t('media.dialogs:access.read')}</option>
                <option value="write">{t('media.dialogs:access.write')}</option>
            </select>
            <Button type="submit" size="sm" disabled={!dotId}>
                {t('media.dialogs:access.grant')}
            </Button>
        </form>
    );
}
