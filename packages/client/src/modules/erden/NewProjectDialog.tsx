import { ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { createErdenProjectBody, ERDEN_PROJECT_CODES, type CreateErdenProjectBody } from '@socio/shared/erden/api';
import { erdenExample, suggestedNamespace } from '@socio/shared/erden/example';

import { useErrorText } from '../../i18n/error-text';
import { ApiError } from '../../lib/api';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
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
const ADDRESS_MAX = 300;

/**
 * New project: its name, the address its words are under (suggested from the
 * name until the person writes one, and kept under "More options") and whether to start with the example. A
 * refusal keeps the dialog open with the reason. It is mounted while open.
 */
export function NewProjectDialog({
    taken,
    onClose,
    onCreate,
}: {
    /** The addresses of the workspace's projects, which the suggestion avoids. */
    taken: readonly string[];
    onClose: () => void;
    onCreate: (body: CreateErdenProjectBody) => Promise<unknown>;
}) {
    const { t } = useTranslation(['erden']);
    const message = useErrorText(['erden']);
    const id = useId();
    const [name, setName] = useState('');
    const [written, setWritten] = useState<string>();
    /** The address shows: it was asked for, or something is wrong with it. */
    const [more, setMore] = useState(false);
    const [example, setExample] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const namespace = written ?? suggestedNamespace(window.location.host, name, taken);
    const create = async () => {
        if (!name.trim() || busy) {
            return;
        }
        if (!createErdenProjectBody.shape.namespace.safeParse(namespace).success) {
            setMore(true);
            setError(t('erden:new.address-wrong'));
            return;
        }
        setBusy(true);
        setError('');
        try {
            await onCreate({ name: name.trim(), namespace, files: example ? erdenExample(namespace) : {} });
            onClose();
        } catch (failure) {
            setBusy(false);
            if (failure instanceof ApiError && failure.code === ERDEN_PROJECT_CODES.namespaceTaken) {
                setMore(true);
            }
            setError(message(failure, t('erden:new.failed')));
        }
    };
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent data-slot="erden-new-dialog" className="sm:max-w-md">
                <form
                    className="grid min-w-0 gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void create();
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>{t('erden:new.title')}</DialogTitle>
                        <DialogDescription>{t('erden:new.description')}</DialogDescription>
                    </DialogHeader>
                    <div className="grid gap-1.5">
                        <label htmlFor={`${id}-name`} className="text-sm font-medium">
                            {t('erden:new.name')}
                        </label>
                        <Input
                            id={`${id}-name`}
                            value={name}
                            maxLength={NAME_MAX}
                            onChange={(event) => setName(event.target.value)}
                            autoComplete="off"
                            autoFocus
                        />
                    </div>
                    <label className="flex items-start gap-2 text-sm">
                        <Checkbox
                            className="mt-0.5"
                            checked={example}
                            onCheckedChange={(checked) => setExample(checked === true)}
                        />
                        {t('erden:new.example')}
                    </label>
                    <Collapsible open={more} onOpenChange={setMore}>
                        <CollapsibleTrigger asChild>
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="-ms-3 text-muted-foreground max-[700px]:min-h-11 [&[data-state=open]>svg]:rotate-90"
                            >
                                <ChevronRight /> {t('erden:new.more')}
                            </Button>
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                            <div className="grid gap-1.5 pt-2">
                                <label htmlFor={`${id}-address`} className="text-sm font-medium">
                                    {t('erden:new.address')}
                                </label>
                                <Input
                                    id={`${id}-address`}
                                    aria-describedby={`${id}-address-help`}
                                    value={namespace}
                                    maxLength={ADDRESS_MAX}
                                    onChange={(event) => setWritten(event.target.value)}
                                    autoComplete="off"
                                    spellCheck={false}
                                />
                                <p id={`${id}-address-help`} className="text-xs text-muted-foreground">
                                    {t('erden:new.address-help')}
                                </p>
                            </div>
                        </CollapsibleContent>
                    </Collapsible>
                    {error && (
                        <p role="alert" className="m-0 text-sm text-destructive">
                            {error}
                        </p>
                    )}
                    <DialogFooter>
                        <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
                            {t('erden:new.cancel')}
                        </Button>
                        <Button type="submit" disabled={busy || !name.trim()}>
                            {t('erden:new.create')}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
