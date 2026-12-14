import { useTranslation } from '@socio/i18n/react';
import { capabilityWordsKey, lowerStart, upperStart } from '@socio/shared/approvals-view';

/**
 * What a capability lets a socio do, in the reader's language: its words by id
 * (`approvals.capabilities`), which a locale that lacks one takes from en-US. An id with no words
 * (a plugin's, or a newer server's) says the server's label, as before. `phrase` reads inside a
 * sentence, lowered at its start ("Ada asks to create datasets"); `title` stands alone, its first
 * letter capitalized ("Create datasets": a card's heading, a policy's name). The namespace is the
 * card's (APPROVAL_CARD_NAMESPACES), so it is in before a card or bar renders.
 */
export function useCapabilityWords() {
    const { t, i18n } = useTranslation(['approvals.capabilities']);
    const words = (id: string) => {
        const key = capabilityWordsKey(id);
        // The id is the server's, so the key is checked at run time, not by tsc.
        return i18n.exists(key) ? (t as (key: string) => string)(key) : undefined;
    };
    return {
        phrase: (id: string, label: string) => words(id) ?? lowerStart(label),
        title: (id: string, label: string) => {
            const said = words(id);
            return said === undefined ? label : upperStart(said);
        },
    };
}
