import 'monaco-editor/features/bracketMatching/register';
import 'monaco-editor/features/caretOperations/register';
import 'monaco-editor/features/clipboard/register';
import 'monaco-editor/features/codeEditor/register';
import 'monaco-editor/features/codicon/register';
import 'monaco-editor/features/cursorUndo/register';
import 'monaco-editor/features/find/register';
import 'monaco-editor/features/folding/register';
import 'monaco-editor/features/format/register';
import 'monaco-editor/features/gotoError/register';
import 'monaco-editor/features/hover/register';
import 'monaco-editor/features/indentation/register';
import 'monaco-editor/features/linesOperations/register';
import 'monaco-editor/features/readOnlyMessage/register';
import 'monaco-editor/features/snippet/register';
import 'monaco-editor/features/suggest/register';
import 'monaco-editor/features/tokenization/register';
import 'monaco-editor/features/wordOperations/register';
import { editor, KeyCode, KeyMod, MarkerSeverity, Uri } from 'monaco-editor/editor/editor.api';
// oxlint-disable-next-line import/default -- Vite makes the default export: the worker's constructor
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
// oxlint-disable-next-line import/default -- Vite makes the default export: the worker's constructor
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register';
import { useEffect, useEffectEvent, useRef } from 'react';

import { DASHBOARD_SCHEMA_PATH } from '@socio/shared/dashboards/definition';

import { api } from '../../lib/api';
import { useThemeChoice } from '../../shell/theme';

import type { CodeEditorProps } from './code-editor';
import { codeTheme } from './code-theme';
import { locatePaths } from './json-ranges';

/*
 * Monaco with the JSON language alone, the features imported above and its
 * two workers, all built into Socio's own files (`?worker` makes each a file
 * on this origin, which the page's `script-src 'self'` allows). In a
 * `.client` module and loaded on demand: no other page, and never the
 * server, loads it.
 */
self.MonacoEnvironment = {
    getWorker: (_id, label) => (label === 'json' ? new JsonWorker() : new EditorWorker()),
};
// ⌘K / Ctrl+K stays the workspace's search, not the start of Monaco's two-key shortcuts.
editor.addKeybindingRules([{ keybinding: KeyMod.CtrlCmd | KeyCode.KeyK, command: null }]);

const THEME = 'socio';
/** The definition's address: a `$schema` path in it resolves on this origin. */
const modelUri = () => Uri.parse(`${location.origin}/dashboards/definition.json`);

let schema: Promise<unknown> | undefined;
/** The served JSON Schema, once per page; a failed load is asked again by the next editor. */
const servedSchema = () =>
    (schema ??= api<unknown>(DASHBOARD_SCHEMA_PATH.replace(/^\/api/, '')).catch((failure: unknown) => {
        schema = undefined;
        throw failure;
    }));

/** The `$schema` a text declares when it is this schema on another origin (a tool may have expanded it). */
export function declaredSchema(text: string): string | undefined {
    const ref = /"\$schema"\s*:\s*"(https?:\/\/[^"\\]+)"/.exec(text)?.[1];
    return ref && URL.canParse(ref) && new URL(ref).pathname === DASHBOARD_SCHEMA_PATH ? ref : undefined;
}

/**
 * The editor keeps the text while it is open: `value` is what it starts
 * with. A text from elsewhere (someone else's version) needs a new `key`,
 * so an earlier render can never overwrite what was typed since.
 */
export default function CodeEditor({ value, onChange, readOnly, label, describedBy, problems, say }: CodeEditorProps) {
    const host = useRef<HTMLDivElement>(null);
    const instance = useRef<editor.IStandaloneCodeEditor>(null);
    const { resolved, themeId } = useThemeChoice();
    const changed = useEffectEvent((text: string) => onChange(text));
    const initial = useEffectEvent(() => ({ value, readOnly, label, describedBy }));

    useEffect(() => {
        const { value: text, label: ariaLabel, describedBy: hint, readOnly: locked } = initial();
        const model = editor.createModel(text, 'json', modelUri());
        const made = editor.create(host.current!, {
            model,
            theme: THEME,
            ariaLabel,
            readOnly: locked,
            // Tab moves on, as in any other field; it still accepts an open suggestion.
            tabFocusMode: true,
            // A real textarea takes the typing, so the workspace's one-key shortcuts know to stay out of it.
            editContext: false,
            automaticLayout: true,
            fixedOverflowWidgets: true,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            // At its ends, the wheel goes on to the page.
            scrollbar: { alwaysConsumeMouseWheel: false },
            quickSuggestions: { strings: true, other: true, comments: false },
            wordWrap: 'on',
            tabSize: 2,
            fontSize: 12,
            lineHeight: 20,
            padding: { top: 8, bottom: 8 },
        });
        made.getDomNode()?.querySelector('textarea')?.setAttribute('aria-describedby', hint);
        instance.current = made;

        let served: unknown;
        let declared: string | undefined;
        let gone = false;
        const applySchema = () => {
            const uris = [`${location.origin}${DASHBOARD_SCHEMA_PATH}`, ...(declared ? [declared] : [])];
            jsonDefaults.setDiagnosticsOptions({
                validate: true,
                allowComments: false,
                enableSchemaRequest: false,
                // An address that isn't this schema's is the server's to refuse.
                schemaRequest: 'ignore',
                schemas: served
                    ? uris.map((uri, index) => ({ uri, schema: served, ...(index ? {} : { fileMatch: ['*'] }) }))
                    : [],
            });
        };
        const declare = () => {
            const next = declaredSchema(model.getValue());
            if (next !== declared) {
                declared = next;
                applySchema();
            }
        };
        applySchema();
        declare();
        servedSchema().then(
            (answer) => {
                if (!gone) {
                    served = answer;
                    applySchema();
                }
            },
            // Without it the text still edits, and the server still checks it.
            () => {},
        );
        const typing = model.onDidChangeContent(() => {
            declare();
            changed(model.getValue());
        });
        return () => {
            gone = true;
            typing.dispose();
            made.dispose();
            model.dispose();
            instance.current = null;
        };
    }, []);

    useEffect(() => {
        editor.defineTheme(THEME, codeTheme(resolved === 'dark'));
        editor.setTheme(THEME);
    }, [resolved, themeId]);

    useEffect(() => {
        instance.current?.updateOptions({ readOnly, domReadOnly: readOnly, ariaLabel: label });
    }, [readOnly, label]);

    // Words that load after the problems came (another namespace) are put in too.
    const words = (problems ?? []).map(say);
    const said = words.join('\n');
    const messages = useEffectEvent(() => words);
    // The server's problems, placed in the text they were found in; from there they move with it.
    useEffect(() => {
        const model = instance.current?.getModel();
        if (!model) {
            return;
        }
        const found = problems ?? [];
        const told = messages();
        const ranges = locatePaths(
            model.getValue(),
            found.map((problem) => problem.path),
        );
        editor.setModelMarkers(
            model,
            'socio',
            ranges.map((range, index) => {
                const start = model.getPositionAt(range.start);
                const end = model.getPositionAt(range.end);
                return {
                    severity: MarkerSeverity.Error,
                    message: told[index]!,
                    startLineNumber: start.lineNumber,
                    startColumn: start.column,
                    endLineNumber: end.lineNumber,
                    endColumn: end.column,
                };
            }),
        );
    }, [problems, said]);

    return (
        <div
            ref={host}
            data-slot="dashboard-code"
            aria-busy={readOnly}
            className="h-[65vh] min-h-96 overflow-hidden rounded-md border border-input focus-within:ring-2 focus-within:ring-ring"
        />
    );
}
