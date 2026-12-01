import { afterEach, beforeEach, expect } from 'vitest';

import { setMissingKeyListener } from '@socio/i18n/missing-keys';

import { rawKeysIn, rawKeysInText } from './raw-keys';

// Every client test fails when its page shows a raw i18n key: a key `t`
// had no words for (the missing-key listener, @socio/i18n), or a key path
// that shows up in the DOM, as text or a label, while the test runs (a
// MutationObserver, so it sees what a test unmounts before its own
// afterEach). A component that renders nothing until its words are in
// (on-demand.tsx) never trips it. A test that means to show keys calls
// `allowRawKeys()`.

let seen: string[] = [];
let allowed = false;

/** For a test that shows raw keys on purpose (one checking what a missing key looks like). */
export function allowRawKeys() {
    allowed = true;
}

setMissingKeyListener((key, { language }) => {
    // A key has no spaces: text a test hands `t` as is (a fixture module's
    // title) reads as text, not as a key.
    if (/\s/.test(key)) {
        return;
    }
    // SOCIO_RAW_KEY_TRACE=<part of a key>: where the miss happens.
    const trace = process.env.SOCIO_RAW_KEY_TRACE;
    if (trace && key.includes(trace)) {
        console.log(`raw key "${key}"`, new Error().stack);
    }
    seen.push(`t() found no words for "${key}"${language ? ` (${language})` : ''}`);
});

const observe = (nodes: Iterable<Node>) => {
    for (const node of nodes) {
        for (const key of rawKeysIn(node)) {
            seen.push(`the DOM shows "${key}"`);
        }
    }
};

if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    const observer = new MutationObserver((records) => {
        for (const record of records) {
            if (record.type === 'childList') {
                observe(record.addedNodes);
            } else if (record.type === 'characterData') {
                for (const key of rawKeysInText(record.target.textContent ?? '')) {
                    seen.push(`the DOM shows "${key}"`);
                }
            } else if (record.type === 'attributes') {
                const value = (record.target as Element).getAttribute(record.attributeName!);
                for (const key of value ? rawKeysInText(value) : []) {
                    seen.push(`the DOM shows "${key}" in ${record.attributeName}`);
                }
            }
        }
    });
    observer.observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['aria-label', 'aria-description', 'title', 'placeholder', 'alt'],
    });
}

beforeEach(() => {
    seen = [];
    allowed = false;
});

afterEach(() => {
    const found = [...new Set(seen)];
    seen = [];
    if (!allowed && found.length) {
        expect.fail(`Raw i18n keys reached the page (tests/setup/raw-key-guard.ts):\n- ${found.join('\n- ')}`);
    }
});
