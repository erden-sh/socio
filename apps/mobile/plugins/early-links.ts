import { type ConfigPlugin, withMainActivity } from 'expo/config-plugins';

// A link that reaches the running activity while React Native still starts (a cold start from the
// launcher, then a link within its first second or so) was lost on Android: Expo's
// ReactActivityDelegateWrapper ignores a new intent until the app has loaded, and once it passes
// them on, React Native sends the `url` event before root-navigation.tsx listens. The activity's
// own intent, which `Linking.getInitialURL` reads, stayed the launcher's. So MainActivity puts a
// new intent's link on its own intent as well, keeping that intent's extras (socio-push reads a
// tap's token off it), and root-navigation.tsx reads the launch URL after it listens, skipping a
// link the listener already took. A marked block, so a rerun of prebuild replaces it.

export const EARLY_LINKS_MARK = '// socio: early links (plugins/early-links.ts)';

export const EARLY_LINKS_BLOCK = `  ${EARLY_LINKS_MARK}
  // A link that comes while React Native starts is dropped on its way to JavaScript; on the
  // activity's own intent, Linking.getInitialURL finds it once the app is up. Its extras stay.
  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    val link = intent.data
    if (intent.action == Intent.ACTION_VIEW && link != null) {
      this.intent?.apply {
        action = Intent.ACTION_VIEW
        data = link
      }
    }
  }
  ${EARLY_LINKS_MARK} (end)
`;

const CLASS_OPENING = /class MainActivity\s*:\s*ReactActivity\(\)\s*\{\n/;

/** MainActivity.kt with the block once, first in the class, and `android.content.Intent` imported. */
export function withEarlyLinks(contents: string): string {
    const start = contents.indexOf(`  ${EARLY_LINKS_MARK}\n`);
    const endMark = `  ${EARLY_LINKS_MARK} (end)\n`;
    const end = contents.indexOf(endMark);
    // The block and the blank line written after it.
    const after = end + endMark.length + (contents.startsWith('\n', end + endMark.length) ? 1 : 0);
    let kept = start === -1 || end === -1 ? contents : contents.slice(0, start) + contents.slice(after);
    if (!CLASS_OPENING.test(kept)) {
        throw new Error('plugins/early-links.ts: no `class MainActivity : ReactActivity() {` in MainActivity.kt');
    }
    if (!/^import android\.content\.Intent$/m.test(kept)) {
        kept = kept.replace(/^(package [^\n]+\n)/m, '$1\nimport android.content.Intent\n');
    }
    const at = CLASS_OPENING.exec(kept)!;
    const index = at.index + at[0].length;
    return `${kept.slice(0, index)}${EARLY_LINKS_BLOCK}\n${kept.slice(index)}`;
}

const earlyLinks: ConfigPlugin = (config) =>
    withMainActivity(config, (mod) => {
        if (mod.modResults.language !== 'kt') {
            throw new Error('plugins/early-links.ts: MainActivity is not Kotlin');
        }
        mod.modResults.contents = withEarlyLinks(mod.modResults.contents);
        return mod;
    });

export default earlyLinks;
