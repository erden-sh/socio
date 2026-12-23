import { Clock3, FilePlus, Phone, PhoneOff } from 'lucide-react';
import { useContext, type ComponentProps, type ReactNode } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { ModelChoice } from '@socio/shared/inference';
import type { Dot } from '@socio/shared/types';

import { onDemand } from '../../i18n/on-demand';
import { ShellContext } from '../../shell/shell-context';

import { ChatIconButton, headerButton, HeaderTip, type ChatPlacement } from './chat-chrome';
import { ModelPicker, useInheritedModelLabel, useModelOptions } from './ModelSelect';

import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/*
 * The chat header's actions: the model, save as a page, schedule, and the
 * call, in that order. Every state of every chat panel shows the same four
 * in the same place (the lead's review of CB-584): the live chat
 * (Chat.tsx), the chat while it loads, and a panel before its first
 * message, where those that need a conversation are disabled and say when
 * they will work.
 */

/** The four, with the tooltips' timing. */
export function HeaderActions({ children }: { children: ReactNode }) {
    return <TooltipProvider delayDuration={300}>{children}</TooltipProvider>;
}

/** The chat's model, under its tooltip; narrower in a side panel. */
export function ModelAction({
    placement,
    ...props
}: Omit<ComponentProps<typeof ModelPicker>, 'className' | 'aria-label' | 'requireAvailable'> & {
    placement?: ChatPlacement;
}) {
    const { t } = useTranslation(['chat']);
    return (
        <HeaderTip label={t('chat:header.model-tip')} className="min-w-0">
            <ModelPicker
                aria-label={t('chat:header.model')}
                className={placement === 'page' ? 'max-w-32' : 'max-w-55 @max-[47.5rem]/chat:max-w-[9.5rem]'}
                requireAvailable
                {...props}
            />
        </HeaderTip>
    );
}

/** Save the conversation as a page. */
export function SavePageAction({
    label,
    disabled,
    onClick,
}: {
    label: string;
    disabled: boolean;
    onClick?: () => void;
}) {
    const { t } = useTranslation(['chat']);
    return (
        <HeaderTip label={label}>
            <ChatIconButton
                className={headerButton}
                aria-label={t('chat:header.save-page')}
                disabled={disabled}
                onClick={onClick}
            >
                <FilePlus size={18} />
            </ChatIconButton>
        </HeaderTip>
    );
}

/** Schedule a task in the conversation. */
export function ScheduleAction({
    label,
    disabled,
    onClick,
}: {
    label: string;
    disabled: boolean;
    onClick?: () => void;
}) {
    const { t } = useTranslation(['chat']);
    return (
        <HeaderTip label={label}>
            <ChatIconButton
                className={headerButton}
                aria-label={t('chat:header.schedule')}
                disabled={disabled}
                onClick={onClick}
            >
                <Clock3 size={18} />
            </ChatIconButton>
        </HeaderTip>
    );
}

/** What the call button's tooltip says when no call can start for want of setup. */
export function useVoiceSetupTip() {
    const { t } = useTranslation(['chat']);
    const shell = useContext(ShellContext);
    return shell?.workspace.setup.voiceBackend === 'self-hosted'
        ? t('chat:header.voice-needs-self-hosted')
        : t('chat:header.voice-needs-cloud');
}

/** Start a voice call, or end one (`inCall`, from connecting on); `live` once it is up. */
export function VoiceAction({
    label,
    inCall,
    live,
    disabled,
    onClick,
}: {
    label: string;
    inCall: boolean;
    live: boolean;
    disabled: boolean;
    onClick?: () => void;
}) {
    const { t } = useTranslation(['chat']);
    return (
        <HeaderTip label={label}>
            <ChatIconButton
                className={cn(
                    headerButton,
                    live &&
                        'bg-brand/15 text-brand hover:bg-brand/20 hover:text-brand dark:text-brand dark:hover:text-brand',
                )}
                aria-label={inCall ? t('chat:header.voice-end') : t('chat:header.voice-start')}
                disabled={disabled}
                onClick={onClick}
            >
                {inCall ? <PhoneOff size={18} /> : <Phone size={18} />}
            </ChatIconButton>
        </HeaderTip>
    );
}

/**
 * The four before there is a chat to act on: while it loads, and in a
 * panel before the first message. The model picker works when `onModel`
 * is given (the choice goes with the first message), else it shows the
 * model, disabled; the rest wait for the conversation. Shown once the
 * chat's words are in.
 */
export const PendingChatActions = onDemand(
    ['chat', 'chat.model'],
    function PendingChatActions({
        placement,
        dot,
        model,
        onModel,
        disabled = false,
    }: {
        placement?: ChatPlacement;
        dot: Pick<Dot, 'inference'>;
        model: ModelChoice | null;
        onModel?: (next: ModelChoice | null) => void;
        disabled?: boolean;
    }) {
        const { t } = useTranslation(['chat']);
        const models = useModelOptions();
        const inheritedModelLabel = useInheritedModelLabel();
        const shell = useContext(ShellContext);
        const voiceSetupTip = useVoiceSetupTip();
        return (
            <HeaderActions>
                <ModelAction
                    placement={placement}
                    value={model}
                    options={models?.options ?? []}
                    disabled={!models || !onModel || disabled}
                    inheritLabel={inheritedModelLabel(dot.inference, models)}
                    onChange={(next) => onModel?.(next)}
                />
                <SavePageAction label={t('chat:header.save-page-before')} disabled />
                <ScheduleAction label={t('chat:header.schedule-before')} disabled />
                <VoiceAction
                    label={shell?.workspace.setup.voice ? t('chat:header.voice-before') : voiceSetupTip}
                    inCall={false}
                    live={false}
                    disabled
                />
            </HeaderActions>
        );
    },
);
