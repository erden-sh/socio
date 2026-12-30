import { Uri, type editor } from 'monaco-editor/editor/editor.api';
// oxlint-disable-next-line import/default -- Vite makes the default export: the worker's constructor
import JsonWorker from 'monaco-editor/languages/features/json/json.worker?worker';
import { jsonDefaults } from 'monaco-editor/languages/features/json/register';

import { DASHBOARD_SCHEMA_PATH } from '@socio/shared/dashboards/definition';

import { api } from '../../lib/api';
import { CodeText, languageWorkers } from '../../lib/code-editor/CodeText.client';

import type { CodeEditorProps } from './code-editor';
import { locatePaths } from './json-ranges';

/* The shared editor with the JSON language alone, checked against the dashboards' schema as someone types. */
languageWorkers.set('json', () => new JsonWorker());

/** The definition's address. The schema is this editor's own setting (`fileMatch`): the text needn't name it. */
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

/** Checks the open text against the served schema. */
function checkSchema(model: editor.ITextModel) {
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
    const typing = model.onDidChangeContent(declare);
    return () => {
        gone = true;
        typing.dispose();
    };
}

export default function CodeEditor(props: CodeEditorProps) {
    return (
        <CodeText
            {...props}
            slot="dashboard-code"
            language="json"
            uri={modelUri}
            attach={checkSchema}
            locate={(text, problems) =>
                locatePaths(
                    text,
                    problems.map(({ path }) => path),
                )
            }
        />
    );
}
