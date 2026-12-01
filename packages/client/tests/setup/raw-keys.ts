import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Raw i18n keys in rendered output: what a page shows when a component
 * reads a namespace that isn't in (not inlined, not loaded, a failed load)
 * or a key the dictionary lacks. i18next prints the key without its
 * namespace ("offer.title"), so this looks for every en-US key path with a
 * dot in it (plural suffixes taken off), as text or in an attribute a
 * person reads. Single-word keys ("retry") read like words and aren't
 * looked for; the missing-key listener (raw-key-guard.ts) catches those.
 */

const PLURAL = /_(zero|one|two|few|many|other)$/;

function collect(value: unknown, path: string, into: Set<string>) {
    if (typeof value === 'object' && value !== null) {
        for (const [key, child] of Object.entries(value)) {
            collect(child, path ? `${path}.${key}` : key, into);
        }
    } else if (path.includes('.')) {
        into.add(path.replace(PLURAL, ''));
    }
}

let known: { keys: Set<string>; namespaces: Set<string> } | undefined;

/** Every en-US key path with a dot, and every namespace's name. */
export function knownKeys() {
    if (!known) {
        const dir = join(import.meta.dirname, '../../../i18n/locales/en-US');
        const keys = new Set<string>();
        const namespaces = new Set<string>();
        for (const name of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
            namespaces.add(name.slice(0, -'.json'.length));
            collect(JSON.parse(readFileSync(join(dir, name), 'utf8')), '', keys);
        }
        known = { keys, namespaces };
    }
    return known;
}

const TOKEN = /[A-Za-z][\w-]*(?::[\w-]+)?(?:\.[\w-]+)+/g;
const ATTRIBUTES = ['aria-label', 'aria-description', 'title', 'placeholder', 'alt'];

/** The raw keys in `text`: bare key paths, or `ns:key` with a known namespace. */
export function rawKeysInText(text: string): string[] {
    const { keys, namespaces } = knownKeys();
    const found: string[] = [];
    for (const [token] of text.matchAll(TOKEN)) {
        const colon = token.indexOf(':');
        const key = colon < 0 ? token : token.slice(colon + 1);
        if (keys.has(key.replace(PLURAL, '')) && (colon < 0 || namespaces.has(token.slice(0, colon)))) {
            found.push(token);
        }
    }
    return found;
}

/** The raw keys `node` shows: its text, and the attributes a person reads. */
export function rawKeysIn(node: Node): string[] {
    const found: string[] = [];
    const walk = (n: Node) => {
        if (n.nodeType === 3) {
            found.push(...rawKeysInText(n.textContent ?? ''));
        } else if (n.nodeType === 1) {
            const element = n as Element;
            // A <script> or <style> isn't read (JSON in a script names keys freely).
            if (element.tagName === 'SCRIPT' || element.tagName === 'STYLE') {
                return;
            }
            for (const name of ATTRIBUTES) {
                const value = element.getAttribute(name);
                if (value) {
                    found.push(...rawKeysInText(value));
                }
            }
        }
        n.childNodes.forEach(walk);
    };
    walk(node);
    return found;
}
