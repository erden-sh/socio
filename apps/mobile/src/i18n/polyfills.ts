// Intl for Hermes, which lacks PluralRules, RelativeTimeFormat, ListFormat and
// Locale, and whose NumberFormat on iOS ignores compact notation and
// signDisplay, converts time units and has no formatToParts (the Socio Mobile
// device check of 2026-11-27, docs/I18N.md "Intl used by the formatters").
// i18next's plurals and Socio's formatters (`@socio/i18n`'s format.ts) need
// them. index.ts imports this right after react-native-get-random-values,
// before any module that formats.
//
// - Locale data only for the shipped languages: en, es (with es-419 and es-US,
//   whose numbers and words differ from Spain's) and pt (Brazil's). en comes
//   first: the polyfills answer a locale they have no data for in it.
// - NumberFormat is replaced on both platforms (polyfill-force), so they agree;
//   the others fill in only what is missing (polyfill), which is all of them
//   on Hermes today.
// - DateTimeFormat and Collator stay Hermes' own (they work on both), and
//   DateTimeFormat's formatRange stays missing: shared's daysText does without it.
// - en-XA formats as en-US (`intlLocale`): the words are its pseudo transform.
// Exact versions in package.json; tests/i18n/polyfills.test.ts runs this
// file with the four constructors taken away, as on Hermes.
import '@formatjs/intl-locale/polyfill.js';
import '@formatjs/intl-pluralrules/polyfill.js';
import '@formatjs/intl-pluralrules/locale-data/en.js';
import '@formatjs/intl-pluralrules/locale-data/es.js';
import '@formatjs/intl-pluralrules/locale-data/pt.js';
import '@formatjs/intl-numberformat/polyfill-force.js';
import '@formatjs/intl-numberformat/locale-data/en.js';
import '@formatjs/intl-numberformat/locale-data/es.js';
import '@formatjs/intl-numberformat/locale-data/es-419.js';
import '@formatjs/intl-numberformat/locale-data/es-US.js';
import '@formatjs/intl-numberformat/locale-data/pt.js';
import '@formatjs/intl-relativetimeformat/polyfill.js';
import '@formatjs/intl-relativetimeformat/locale-data/en.js';
import '@formatjs/intl-relativetimeformat/locale-data/es.js';
import '@formatjs/intl-relativetimeformat/locale-data/es-419.js';
import '@formatjs/intl-relativetimeformat/locale-data/es-US.js';
import '@formatjs/intl-relativetimeformat/locale-data/pt.js';
import '@formatjs/intl-listformat/polyfill.js';
import '@formatjs/intl-listformat/locale-data/en.js';
import '@formatjs/intl-listformat/locale-data/es.js';
import '@formatjs/intl-listformat/locale-data/es-419.js';
import '@formatjs/intl-listformat/locale-data/es-US.js';
import '@formatjs/intl-listformat/locale-data/pt.js';
