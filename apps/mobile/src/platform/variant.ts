import Constants from 'expo-constants';

import { socioVariant } from '../../variant';
import { variantFromConfig } from '../navigation/linking';

// This build's variant, from the config embedded in it (navigation/linking.ts reads `extra.variant`).
// `BUILD_VARIANT` is the Socio variant whose rules Socio's own code follows (the factory build reads as
// production there); `IS_FACTORY_BUILD` says it is the private factory app.
const NAMED_VARIANT = variantFromConfig(Constants.expoConfig);
export const BUILD_VARIANT = socioVariant(NAMED_VARIANT);
export const IS_FACTORY_BUILD = NAMED_VARIANT === 'factory';
