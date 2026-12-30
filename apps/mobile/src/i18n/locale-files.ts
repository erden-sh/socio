/// <reference types="expo/types/metro-require" />

// Every file of the app's namespaces under packages/i18n/locales, found by Metro as it bundles
// (`require.context`, which Expo's Metro config allows), so a locale's file is in the next build as
// soon as it is on main: a translation export's pull request changes only files under
// packages/i18n/locales (the i18n guard), so it can't add an import here.
//
// Metro reads the call's arguments as written, so the directory and the filter are literals. The
// filter names APP_NAMESPACES' files; tests/i18n/bundled.test.ts holds the two to each other. Under
// Node, which has no require.context, the tests alias this file to
// tests/helpers/locale-files.ts, which reads the same directory with this filter.

/** The files, by Metro's keys: `./<locale>/<namespace>.json`. */
export const LOCALE_FILES = require.context(
    '../../../../packages/i18n/locales',
    true,
    /^\.\/[A-Za-z0-9-]+\/(common|app\.getting-in|app\.settings|app\.shell|app\.spaces|app\.chat|app\.datasets|app\.dashboards|app\.inbox|modules|app\.rooms|app\.approvals|settings\.shared|rooms|approvals\.card|approvals\.capabilities|approvals|coding\.card|rooms\.dialogs|rooms\.members|app\.home|shell\.dot-state|shell\.home|shell|issues\.slots|chat\.composer|app\.pages|pages|pages\.dialogs|pages\.review|pages\.editor|chat|app\.search|shell\.palette|modules\.details|issues\.terms|app\.socio|chat\.dot-home|schedules\.plans|app\.unsent|dashboards|blocks|dataspace\.views|dataspace\.fields|errors\.dataspace|issues\.detail|issues\.form|settings\.devices|settings\.account|settings|spaces\.settings|spaces\.memory|errors\.spaces|errors\.memory|settings\.people|settings\.person|settings\.person-dialogs|errors\.auth|errors\.access|app\.media|media|media\.dialogs|errors\.media|chat\.tools|app\.erden|erden|errors\.erden)\.json$/,
);
