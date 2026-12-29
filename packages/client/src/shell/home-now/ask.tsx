import { Link } from 'react-router';

import { useTranslation } from '@socio/i18n/react';

import { StarterComposer } from '../../modules/chat/StarterComposer';
import { SETTINGS_HOME } from '../../modules/settings/sections';
import { useShell } from '../shell-context';

import { useHome } from './home-context';
import { suggestForNewPerson } from './suggest';

/** Ideas for someone with no chats or schedules yet, under the ask box. */
function Suggestions() {
    const { t } = useTranslation(['shell.home']);
    const { workspace, state, configured } = useShell();
    const { cards, setPrompt, boxRef } = useHome();
    const { prompts, space } = suggestForNewPerson({
        canAsk: configured && !state.settings.paused,
        spaces: workspace.spaces,
        reachable: new Set(cards.map((card) => card.id)),
    });
    if (!prompts.length) {
        return null;
    }
    return (
        <section
            aria-label={t('shell.home:now.suggestions')}
            data-slot="home-suggestions"
            data-nodrag
            className="mt-4 grid grid-cols-1 gap-2 @lg:grid-cols-2"
        >
            {prompts.map((key) => {
                const text = t(`shell.home:now.suggest.${key}`, { space: space ?? '' });
                return (
                    <button
                        key={key}
                        type="button"
                        data-slot="home-suggestion"
                        onClick={() => {
                            setPrompt(text);
                            boxRef.current?.focus();
                        }}
                        className="min-h-11 rounded-xl border bg-card px-4 py-3 text-left text-sm text-card-foreground shadow-xs outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50"
                    >
                        {text}
                    </button>
                );
            })}
        </section>
    );
}

/** The box that starts a chat with the person's main socio. */
export function AskBlock() {
    const { t } = useTranslation(['shell.home']);
    const shell = useShell();
    const { state, configured, busy, homeDot, admin } = shell;
    const { prompt, setPrompt, boxRef, hero } = useHome();
    return (
        <div data-tour="socios">
            <StarterComposer
                id="home-ask"
                boxRef={boxRef}
                label={t('shell.home:now.ask-label', { socio: homeDot.name })}
                placeholder={t('shell.home:now.ask-placeholder', { socio: homeDot.name })}
                sendLabel={t('shell.home:now.ask-send')}
                value={prompt}
                onChange={setPrompt}
                // The shell's banner says why while socios are paused.
                disabled={!configured || state.settings.paused}
                sending={busy}
                onSend={(text, attachments) => shell.newConversation(homeDot, text, null, attachments)}
            />
            {!configured &&
                (admin ? (
                    <Link to={SETTINGS_HOME} className="mt-1.5 inline-block text-xs text-muted-foreground underline">
                        {t('shell.home:now.setup')}
                    </Link>
                ) : (
                    <p className="mt-1.5 text-xs text-muted-foreground">{t('shell.home:now.setup-member')}</p>
                ))}
            {hero && <Suggestions />}
        </div>
    );
}
