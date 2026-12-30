import { useId, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { ERDEN_PROJECT_CODES, type ErdenProject, type ErdenProjectSummary } from '@socio/shared/erden/api';
import { lowerText } from '@socio/shared/locale';

import { useErrorText } from '../../i18n/error-text';
import { api, ApiError } from '../../lib/api';

import { Button } from '@/components/ui/button';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

const NAME_MAX = 120;
/** Saves of others' in a row that a rename goes on top of by itself. */
const TRIES = 3;

type Named = Pick<ErdenProjectSummary, 'id' | 'name' | 'revision'>;
const plain = (name: string) => lowerText(name.trim());

/**
 * Renames a project, on top of whatever changed in its files meanwhile. If
 * someone else renamed it, nothing is written: it says so, and the person
 * decides. It is mounted while open.
 */
export function RenameDialog({
    project,
    others,
    onClose,
    onClosed,
    onRenamed,
}: {
    project: Named;
    /** The names of the other projects: two may be called the same. */
    others: readonly string[];
    onClose: () => void;
    /** Gone from the screen: the focus goes back to where it came from. */
    onClosed: () => void;
    /** It has another name now, given here or by someone else. */
    onRenamed: () => Promise<unknown>;
}) {
    const { t } = useTranslation(['erden']);
    const message = useErrorText(['erden']);
    const id = useId();
    const [name, setName] = useState(project.name);
    /** What the new name replaces, as the person knows it. */
    const [from, setFrom] = useState(project);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const wanted = name.trim();

    /** False: someone renamed it meanwhile, and nothing was written. */
    const rename = async () => {
        const path = `/erden/projects/${encodeURIComponent(project.id)}`;
        for (let [base, tries] = [from, 1]; base.name !== wanted; tries++) {
            try {
                await api(path, 'PUT', { baseRevision: base.revision, name: wanted });
                break;
            } catch (failure) {
                const changed = failure instanceof ApiError && failure.code === ERDEN_PROJECT_CODES.conflict;
                if (!changed || tries === TRIES) {
                    throw failure;
                }
            }
            const now = await api<ErdenProject>(path);
            if (now.name !== base.name && now.name !== wanted) {
                setFrom(now);
                void onRenamed();
                return false;
            }
            base = now;
        }
        return true;
    };
    const submit = async () => {
        if (!wanted || busy) {
            return;
        }
        setBusy(true);
        setError('');
        try {
            if (await rename()) {
                await onRenamed();
                onClose();
                return;
            }
        } catch (failure) {
            setError(message(failure, t('erden:rename.failed')));
        }
        setBusy(false);
    };
    const hint = !wanted
        ? t('erden:rename.empty')
        : others.some((other) => plain(other) === plain(wanted))
          ? t('erden:rename.same', { name: wanted })
          : '';
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent
                data-slot="erden-rename-dialog"
                className="sm:max-w-md"
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    onClosed();
                }}
            >
                <form
                    className="grid min-w-0 gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>{t('erden:rename.title')}</DialogTitle>
                        <DialogDescription>{t('erden:rename.description')}</DialogDescription>
                    </DialogHeader>
                    {from !== project && (
                        <p role="alert" className="rounded-xl bg-muted px-4 py-3 text-sm wrap-anywhere">
                            {t('erden:rename.changed', { name: from.name })}
                        </p>
                    )}
                    <div className="grid gap-1.5">
                        <label htmlFor={id} className="text-sm font-medium">
                            {t('erden:new.name')}
                        </label>
                        <Input
                            id={id}
                            aria-describedby={`${id}-hint`}
                            value={name}
                            maxLength={NAME_MAX}
                            onChange={(event) => setName(event.target.value)}
                            onFocus={(event) => event.target.select()}
                            autoComplete="off"
                            autoFocus
                        />
                        <p id={`${id}-hint`} role="status" className="text-xs wrap-anywhere text-muted-foreground">
                            {hint}
                        </p>
                    </div>
                    {error && (
                        <p role="alert" className="m-0 text-sm text-destructive">
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                            {t('erden:new.cancel')}
                        </Button>
                        <Button type="submit" disabled={busy || !wanted}>
                            {t('erden:rename.rename')}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
