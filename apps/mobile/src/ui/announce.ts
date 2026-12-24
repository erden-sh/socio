import { AccessibilityInfo, Platform } from 'react-native';

import { appCover } from '../shell/cover-state';

// The one way the app tells a screen reader something (`useAnnouncement`, and
// every handler that says what it did): nothing else in src/ calls
// AccessibilityInfo's announcements (tests/ui/announce.test.ts). An
// announcement is global, so the app lock's cover, which hides the screens
// from VoiceOver and TalkBack, can't stop one a screen behind it makes: this
// drops it while the lock covers (`appCover`). Dropped, not kept for later:
// what it said still shows once unlocked (a notice's card waits for that).
// The cover's own words (`cover`: its Remove question, screens/app-lock.tsx)
// are said while it covers.

/**
 * Says `text` to the screen reader, unless the app lock covers the app. `queue`: behind what
 * VoiceOver is saying (iOS only). `cover`: the cover's own words, said while it covers too.
 * Resolves whether it was said.
 */
export function announce(
    text: string,
    { queue = false, cover = false }: { readonly queue?: boolean; readonly cover?: boolean } = {},
): boolean {
    if (appCover.covered() && !cover) {
        return false;
    }
    if (queue && Platform.OS === 'ios') {
        AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
    } else {
        AccessibilityInfo.announceForAccessibility(text);
    }
    return true;
}
