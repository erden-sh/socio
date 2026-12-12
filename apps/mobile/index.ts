// crypto.getRandomValues for Hermes, first, before any other module runs: the
// store's keys come from it (src/platform/crypto.ts), and TanStack DB (the
// workspace scope's collections and live queries, src/sync and src/live)
// makes ids with it.
import 'react-native-get-random-values';
// Intl's missing parts for Hermes, before anything formats (src/i18n/polyfills.ts).
import './src/i18n/polyfills';
import { registerRootComponent } from 'expo';

import { Root } from './src/entry';

registerRootComponent(Root);
