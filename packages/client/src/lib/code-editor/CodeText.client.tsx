// The editor's features, all of them. A language may load this module itself, but
// after the first editor is made, too late for the services some of them register.
import 'monaco-editor/internal/common/workers';
import { editor, KeyCode, KeyMod, MarkerSeverity, Range, type Uri } from 'monaco-editor/editor/editor.api';
// oxlint-disable-next-line import/default -- Vite makes the default export: the worker's constructor
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import { useEffect, useEffectEvent, useRef } from 'react';

import { useThemeChoice } from '../../shell/theme';

import { codeTheme } from './theme';

/*
 * Monaco without a language, for the features that edit code: each brings its
 * own in a `.client` module that is loaded on demand, so no other page, and
 * never the server, loads this. Workers are built into Socio's own files
 * (`?worker` makes each a file on this origin, which the page's
 * `script-src 'self'` allows).
 */
/** A language's own worker, by the name Monaco asks for it with. */
export const languageWorkers = new Map<string, () => Worker>();
self.MonacoEnvironment = {
    getWorker: (_id, label) => languageWorkers.get(label)?.() ?? new EditorWorker(),
};
// ⌘K / Ctrl+K stays the workspace's search, not the start of Monaco's two-key shortcuts.
editor.addKeybindingRules([
    { keybinding: KeyMod.CtrlCmd | KeyCode.KeyK, command: null },
    // Tab moves on also inside a suggestion's blanks, where Monaco would go to the next one.
    ...[KeyCode.Tab, KeyMod.Shift | KeyCode.Tab].map((keybinding) => ({
        keybinding,
        command: null,
        when: 'inSnippetMode && !suggestWidgetVisible',
    })),
]);

const THEME = 'socio';

export interface CodeTextProps<Problem> {
    /** What it starts with. A text from elsewhere (someone else's version) needs a new `key`. */
    value: string;
    onChange: (text: string) => void;
    readOnly: boolean;
    label: string;
    /** The id of the line that says which keys do what. */
    describedBy: string;
    slot: string;
    language: string;
    /** Whether an address in the text opens its page: not where it is only a name. */
    links?: boolean;
    /** The text's address, as it is made. */
    uri: () => Uri;
    /** What the language needs of the open text, until the function it returns is called. */
    attach?: (model: editor.ITextModel) => () => void;
    /** The server's problems with the text, where each is in it (offsets, `end` exclusive; none: not marked), and one in the reader's words. */
    problems: readonly Problem[] | undefined;
    locate: (text: string, problems: readonly Problem[]) => ({ start: number; end: number } | undefined)[];
    say: (problem: Problem) => string;
    /** The line to go to; a new object goes there again. */
    seek?: { line: number } | undefined;
    /** Where that line is in the text as it is by then. */
    lineNow?: (text: string, line: number) => number;
}

/**
 * The editor keeps the text while it is open: `value` is what it starts
 * with, so an earlier render can never overwrite what was typed since.
 */
export function CodeText<Problem>(props: CodeTextProps<Problem>) {
    const { readOnly, label, slot, problems, say, seek } = props;
    const host = useRef<HTMLDivElement>(null);
    const instance = useRef<editor.IStandaloneCodeEditor>(null);
    const { resolved, themeId } = useThemeChoice();
    const changed = useEffectEvent((text: string) => props.onChange(text));
    const initial = useEffectEvent(() => props);
    const locate = useEffectEvent((text: string) => props.locate(text, problems ?? []));

    useEffect(() => {
        const {
            value,
            label: ariaLabel,
            describedBy,
            readOnly: locked,
            language,
            links = true,
            uri,
            attach,
        } = initial();
        const model = editor.createModel(value, language, uri());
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
            links,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            // At its ends, the wheel goes on to the page.
            scrollbar: { alwaysConsumeMouseWheel: false },
            quickSuggestions: { strings: true, other: true, comments: false },
            wordBasedSuggestions: 'off',
            wordWrap: 'on',
            tabSize: 2,
            fontSize: 12,
            lineHeight: 20,
            padding: { top: 8, bottom: 8 },
        });
        made.getDomNode()?.querySelector('textarea')?.setAttribute('aria-describedby', describedBy);
        instance.current = made;
        const detach = attach?.(model);
        const typing = model.onDidChangeContent(() => changed(model.getValue()));
        return () => {
            detach?.();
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
    // The server's problems, placed in the text they were found in. From there they move with it:
    // Monaco moves a mark's underline as the text is edited, but F8 goes by the marker, so each
    // edit sets the markers again where their ranges are now.
    useEffect(() => {
        const made = instance.current;
        const model = made?.getModel();
        if (!made || !model) {
            return;
        }
        const told = messages();
        const marks = locate(model.getValue()).flatMap((at, index) => (at ? [{ ...at, message: told[index]! }] : []));
        const tracked = made.createDecorationsCollection(
            marks.map(({ start, end }) => ({
                range: Range.fromPositions(model.getPositionAt(start), model.getPositionAt(end)),
                // What is typed right before or after it isn't part of the problem.
                options: { stickiness: editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges },
            })),
        );
        const mark = () =>
            editor.setModelMarkers(
                model,
                'socio',
                tracked.getRanges().map((range, index) => ({
                    ...range,
                    severity: MarkerSeverity.Error,
                    message: marks[index]!.message,
                })),
            );
        mark();
        const moving = model.onDidChangeContent(mark);
        return () => {
            moving.dispose();
            tracked.clear();
        };
    }, [problems, said]);

    const sought = useEffectEvent((text: string, line: number) => props.lineNow?.(text, line) ?? line);
    useEffect(() => {
        const made = instance.current;
        if (made && seek) {
            const line = sought(made.getValue(), seek.line);
            made.setPosition({ lineNumber: line, column: 1 });
            made.revealLineInCenter(line);
            made.focus();
        }
    }, [seek]);

    return (
        <div
            ref={host}
            data-slot={slot}
            aria-busy={readOnly}
            className="h-[65vh] min-h-96 overflow-hidden rounded-md border border-input focus-within:ring-2 focus-within:ring-ring"
        />
    );
}
