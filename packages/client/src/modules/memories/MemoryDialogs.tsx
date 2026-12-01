import { X } from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import {
    MEMORY_TEXT_MAX,
    PROFILE_FIELD_MAX,
    PROFILE_FIELDS,
    type MemoryItem,
    type ProfileField,
    type ProfileFields,
    type UserProfile,
} from '@socio/shared/memory';
import { ianaTimeZone } from '@socio/shared/time-zone';

import { onDemand, useOnDemand } from '../../i18n/on-demand';

import { PermissionRow } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

// The shell's dialogs' type scale (WorkspaceDialog): 11 px labels and
// notes, 16 px fields below md so iOS doesn't zoom in.
const label = 'mt-[23px] mb-2 block text-[11px] font-medium text-muted-foreground';
const note = 'text-[11px] leading-[1.7] text-muted-foreground';
const field = 'h-10 rounded-[9px] px-3 md:text-xs';
const area = 'min-h-26 rounded-[9px] p-3 leading-[1.65] md:text-xs';
/** The dialogs' type scale, for other dialogs in their look (CB-181). */
export const memoryDialogStyles = { label, note, field, area };

const LONG = new Set<ProfileField>(['style', 'instructions']);

/** A profile field's name ("Preferred name"), as the page and the profile's dialog show it (`memories`). */
export function useProfileLabel() {
    const { t } = useTranslation(['memories']);
    return (field: ProfileField) => t(`memories:profile.fields.${field}`);
}

/** A profile field's example, in its empty box (`memories.dialogs`). */
function usePlaceholder() {
    const { t } = useTranslation(['memories.dialogs']);
    return (field: ProfileField) => t(`memories.dialogs:profile.placeholders.${field}`);
}

/**
 * A dialog in the shell's look: eyebrow, title, the form and Save. Its
 * words load on demand (`memories.dialogs`); it shows once they're in.
 */
export function MemoryDialog({
    title,
    slot,
    onClose,
    onSave,
    children,
}: {
    title: string;
    slot: string;
    onClose: () => void;
    /** Resolves to an error to show, or nothing once saved. */
    onSave: () => Promise<string | undefined>;
    children: ReactNode;
}) {
    const worded = useOnDemand(['memories.dialogs']);
    const { t } = useTranslation(['memories.dialogs', 'common']);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const submit = async (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        const failed = await onSave();
        setBusy(false);
        if (failed) {
            setError(failed);
        } else {
            onClose();
        }
    };
    if (!worded) {
        return null;
    }
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent
                data-slot={slot}
                showCloseButton={false}
                aria-describedby={undefined}
                overlayClassName="bg-black/20 backdrop-blur-[4px] dark:bg-black/45"
                className="block max-h-[calc(100dvh-48px)] overflow-y-auto rounded-[13px] bg-card px-[23px] py-7.5 text-sm shadow-2xl sm:max-w-115 sm:rounded-[17px] sm:p-9"
            >
                <DialogClose asChild>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="absolute top-[15px] right-[15px] size-7.5 text-muted-foreground"
                        aria-label={t('memories.dialogs:close')}
                    >
                        <X className="size-4.5" />
                    </Button>
                </DialogClose>
                <span className="text-xs font-semibold tracking-[1.7px] text-muted-foreground uppercase">
                    {t('common:product')}
                </span>
                <DialogTitle className="mt-[13px] mb-2 text-[25px] leading-tight font-[550] tracking-[-0.04em] sm:text-[27px]">
                    {title}
                </DialogTitle>
                <form onSubmit={submit}>
                    {children}
                    {error && (
                        <p
                            className="mt-4 rounded-lg bg-destructive/10 p-3 text-[11px] leading-[1.8] text-destructive"
                            role="alert"
                        >
                            {error}
                        </p>
                    )}
                    <Button className="mt-[15px] w-full text-xs" disabled={busy}>
                        {busy ? t('memories.dialogs:saving') : t('memories.dialogs:save')}
                    </Button>
                </form>
            </DialogContent>
        </Dialog>
    );
}

/** Add a memory, or edit one (a proposal too, before approving it). */
function WordedMemoryEditor({
    memory,
    onClose,
    onSave,
}: {
    memory?: MemoryItem;
    onClose: () => void;
    onSave: (body: { text: string; shareable: boolean }) => Promise<string | undefined>;
}) {
    const { t } = useTranslation(['memories.dialogs']);
    const [text, setText] = useState(memory?.text ?? '');
    const [shareable, setShareable] = useState(memory?.shareable ?? false);
    return (
        <MemoryDialog
            title={memory ? t('memories.dialogs:memory.title-edit') : t('memories.dialogs:memory.title')}
            slot="memory-editor"
            onClose={onClose}
            onSave={() => onSave({ text: text.trim(), shareable })}
        >
            <label className={label} htmlFor="memory-text">
                {t('memories.dialogs:memory.label')}
            </label>
            <Textarea
                id="memory-text"
                className={area}
                rows={4}
                maxLength={MEMORY_TEXT_MAX}
                required
                value={text}
                onChange={(event) => setText(event.target.value)}
            />
            <PermissionRow
                compact
                title={t('memories.dialogs:team.title')}
                checked={shareable}
                onCheckedChange={setShareable}
            >
                {t('memories.dialogs:team.note')}
            </PermissionRow>
            <p className={cn(note, 'mt-2')}>{t('memories.dialogs:memory.note')}</p>
        </MemoryDialog>
    );
}

/**
 * The profile's time zone (CB-159): a time zone name, with the browser's
 * zones to pick from, and whether it was detected from their browser.
 * Socios give the person times in it.
 */
function TimeZoneField({ detected, ...props }: Parameters<typeof Input>[0] & { detected: boolean }) {
    const { t } = useTranslation(['memories.dialogs']);
    const [zones] = useState(() => Intl.supportedValuesOf('timeZone'));
    return (
        <>
            <Input className={field} list="profile-timezones" {...props} />
            <datalist id="profile-timezones">
                {zones.map((zone) => (
                    <option key={zone} value={zone} />
                ))}
            </datalist>
            <p className={cn(note, 'mt-2')} data-slot="profile-timezone-note">
                {detected
                    ? t('memories.dialogs:profile.time-zone.detected')
                    : props.value && !ianaTimeZone(props.value)
                      ? t('memories.dialogs:profile.time-zone.invalid')
                      : t('memories.dialogs:profile.time-zone.note')}
            </p>
        </>
    );
}

/** The person's profile: how socios address them and work with them. */
function WordedProfileEditor({
    profile,
    onClose,
    onSave,
}: {
    profile: UserProfile | null;
    onClose: () => void;
    onSave: (body: { fields: ProfileFields; shareable: boolean }) => Promise<string | undefined>;
}) {
    const { t } = useTranslation(['memories.dialogs']);
    const profileLabel = useProfileLabel();
    const placeholder = usePlaceholder();
    const [fields, setFields] = useState<ProfileFields>(profile?.fields ?? {});
    const [shareable, setShareable] = useState(profile?.shareable ?? false);
    return (
        <MemoryDialog
            title={t('memories.dialogs:profile.title')}
            slot="profile-editor"
            onClose={onClose}
            onSave={() => onSave({ fields, shareable })}
        >
            <p className={note}>{t('memories.dialogs:profile.intro')}</p>
            {PROFILE_FIELDS.map((name) => {
                const props = {
                    id: `profile-${name}`,
                    maxLength: PROFILE_FIELD_MAX[name],
                    placeholder: placeholder(name),
                    value: fields[name] ?? '',
                    onChange: (event: { target: { value: string } }) =>
                        setFields((current) => ({
                            ...current,
                            [name]: event.target.value,
                        })),
                };
                return (
                    <div key={name}>
                        <label className={label} htmlFor={props.id}>
                            {profileLabel(name)}
                        </label>
                        {LONG.has(name) ? (
                            <Textarea className={area} rows={3} {...props} />
                        ) : name === 'timezone' ? (
                            <TimeZoneField
                                {...props}
                                detected={!!profile?.timezoneDetected && fields.timezone === profile.fields.timezone}
                            />
                        ) : (
                            <Input className={field} {...props} />
                        )}
                    </div>
                );
            })}
            <PermissionRow
                compact
                title={t('memories.dialogs:team.title')}
                checked={shareable}
                onCheckedChange={setShareable}
            >
                {t('memories.dialogs:team.note')}
            </PermissionRow>
            <p className={cn(note, 'mt-2')}>{t('memories.dialogs:profile.note')}</p>
        </MemoryDialog>
    );
}

/**
 * The editors, once `memories.dialogs` is in (on demand): their title,
 * fields and notes are its words, read as they render.
 */
export const MemoryEditor = onDemand(['memories.dialogs'], WordedMemoryEditor);
export const ProfileEditor = onDemand(['memories.dialogs'], WordedProfileEditor);
