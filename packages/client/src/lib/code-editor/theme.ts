import type { editor } from 'monaco-editor/editor/editor.api';

/**
 * Monaco's theme from the page's own tokens (globals.css), read as they are
 * now: the caller asks again when the palette or the light or dark choice
 * changes. Monaco takes only hex colors, so each token is painted on one
 * pixel and read back, whatever notation it uses.
 */
export function codeTheme(dark: boolean): editor.IStandaloneThemeData {
    const style = getComputedStyle(document.documentElement);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const paint = canvas.getContext('2d', { willReadFrequently: true });
    const hex = (token: string) => {
        if (!paint) {
            return dark ? '#ffffff' : '#000000';
        }
        paint.clearRect(0, 0, 1, 1);
        paint.fillStyle = style.getPropertyValue(token).trim();
        paint.fillRect(0, 0, 1, 1);
        return `#${[...paint.getImageData(0, 0, 1, 1).data].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
    };
    /** A token's color at part strength, over what is behind it. */
    const faint = (token: string, alpha: string) => `${hex(token).slice(0, 7)}${alpha}`;
    const ink = (token: string) => hex(token).slice(1, 7);
    const surface = {
        background: hex('--popover'),
        foreground: hex('--popover-foreground'),
        border: hex('--border'),
    };
    return {
        base: dark ? 'vs-dark' : 'vs',
        inherit: true,
        rules: [
            { token: '', foreground: ink('--foreground') },
            { token: 'delimiter', foreground: ink('--muted-foreground') },
            { token: 'string.key.json', foreground: ink('--status-info') },
            { token: 'string.value.json', foreground: ink('--status-passed') },
            { token: 'number', foreground: ink('--status-warning') },
            { token: 'keyword.json', foreground: ink('--status-warning') },
        ],
        colors: {
            'editor.background': hex('--background'),
            'editor.foreground': hex('--foreground'),
            'editorCursor.foreground': hex('--foreground'),
            'editorLineNumber.foreground': hex('--muted-foreground'),
            'editorLineNumber.activeForeground': hex('--foreground'),
            'editor.lineHighlightBorder': '#00000000',
            'editor.lineHighlightBackground': faint('--muted-foreground', '14'),
            'editor.selectionBackground': faint('--status-info', '40'),
            'editor.inactiveSelectionBackground': faint('--status-info', '26'),
            'editorIndentGuide.background1': hex('--border'),
            'editorError.foreground': hex('--status-failed'),
            'editorWarning.foreground': hex('--status-warning'),
            ...Object.fromEntries(
                [1, 2, 3, 4, 5, 6].map((depth) => [
                    `editorBracketHighlight.foreground${depth}`,
                    hex('--muted-foreground'),
                ]),
            ),
            'editorOverviewRuler.errorForeground': hex('--status-failed'),
            'editorOverviewRuler.warningForeground': hex('--status-warning'),
            'editorOverviewRuler.border': '#00000000',
            'editorWidget.background': surface.background,
            'editorWidget.foreground': surface.foreground,
            'editorWidget.border': surface.border,
            'editorHoverWidget.background': surface.background,
            'editorHoverWidget.foreground': surface.foreground,
            'editorHoverWidget.border': surface.border,
            'editorSuggestWidget.background': surface.background,
            'editorSuggestWidget.foreground': surface.foreground,
            'editorSuggestWidget.border': surface.border,
            'editorSuggestWidget.selectedBackground': hex('--accent'),
            'editorSuggestWidget.selectedForeground': hex('--accent-foreground'),
            'editorSuggestWidget.highlightForeground': hex('--status-info'),
            'editorSuggestWidget.focusHighlightForeground': hex('--status-info'),
            'input.background': hex('--background'),
            'input.foreground': hex('--foreground'),
            'input.border': hex('--input'),
            focusBorder: hex('--ring'),
        },
    };
}
