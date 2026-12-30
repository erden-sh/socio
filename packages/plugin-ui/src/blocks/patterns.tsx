import { useId } from 'react';

/**
 * Series colors and fill patterns (CB-452). Series 1 to 4 take the
 * theme's `--chart-1` to `--chart-4`; `--chart-5` is the comparison gray.
 * Each series also has a pattern (solid, hatched, dotted, crossed), in the
 * chart and in the legend, so series are told apart without color.
 * Series 5 and 6 reuse the first two colors with patterns of their own.
 */
export const SERIES_SLOTS = 6;

const COLORS = [1, 2, 3, 4, 1, 2];
/** What each slot draws over its color, in the card's color. */
const MARKS: ('solid' | 'hatch' | 'dots' | 'cross' | 'back-hatch' | 'rings')[] = [
    'solid',
    'hatch',
    'dots',
    'cross',
    'back-hatch',
    'rings',
];

export const seriesStroke = (slot: number) => `var(--chart-${COLORS[slot % SERIES_SLOTS]})`;
/** Several values together ("Other values"): a gray that is no series' color. */
export const REST_COLOR = 'var(--chart-rest)';
/** `rest`: of several values together, in their gray with the series' own pattern. */
export const seriesFill = (id: string, slot: number, rest = false) =>
    `url(#${id}-${rest ? 'r' : 's'}${slot % SERIES_SLOTS})`;
/** Lines are told apart by dashes: solid, dashed, dotted, dash-dot, … */
export const lineDash = (slot: number) => [undefined, '6 3', '1.5 3', '8 3 2 3', '3 3', '10 4'][slot % SERIES_SLOTS];
/** A comparison line's dash: gray and dashed, so it recedes and isn't told apart by color alone. */
export const COMPARISON_DASH = '4 4';

/** The `<defs>` a chart's (or a swatch's) fills refer to, under `id`; `rest`: those of several values together too. */
export function PatternDefs({ id, rest = false }: { id: string; rest?: boolean }) {
    const surface = { fill: 'var(--card)' };
    return (
        <defs>
            {[
                ...MARKS.map((mark, slot) => ({ key: `s${slot}`, mark, color: seriesStroke(slot) })),
                ...(rest ? MARKS.map((mark, slot) => ({ key: `r${slot}`, mark, color: REST_COLOR })) : []),
            ].map(({ key, mark, color }) => (
                <pattern
                    key={key}
                    id={`${id}-${key}`}
                    width={6}
                    height={6}
                    patternUnits="userSpaceOnUse"
                    patternTransform={
                        mark === 'hatch'
                            ? 'rotate(45)'
                            : mark === 'cross' || mark === 'back-hatch'
                              ? 'rotate(-45)'
                              : undefined
                    }
                >
                    <rect width={6} height={6} style={{ fill: color }} />
                    {(mark === 'hatch' || mark === 'back-hatch' || mark === 'cross') && (
                        <rect width={1.2} height={6} style={surface} opacity={0.4} />
                    )}
                    {mark === 'cross' && <rect width={6} height={1.2} style={surface} opacity={0.4} />}
                    {mark === 'dots' && <circle cx={3} cy={3} r={1} style={surface} opacity={0.45} />}
                    {mark === 'rings' && (
                        <circle cx={3} cy={3} r={1.6} fill="none" style={{ stroke: 'var(--card)' }} opacity={0.45} />
                    )}
                </pattern>
            ))}
            <pattern
                id={`${id}-partial`}
                width={5}
                height={5}
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
            >
                <rect width={2.2} height={5} style={surface} opacity={0.75} />
            </pattern>
        </defs>
    );
}

/** A legend's key for a series: its pattern on a square, or its line's dash. */
export function SeriesSwatch({ slot, kind }: { slot: number | 'comparison' | 'rest'; kind: 'bar' | 'line' }) {
    const id = useId().replace(/:/g, '');
    if (slot === 'rest') {
        // A line stops before them: they are a dot.
        return (
            <svg className="series-swatch" viewBox="0 0 14 14" aria-hidden="true">
                {kind === 'line' ? (
                    <circle cx={7} cy={7} r={3.5} style={{ fill: REST_COLOR }} />
                ) : (
                    <rect width={14} height={14} rx={3} style={{ fill: REST_COLOR }} />
                )}
            </svg>
        );
    }
    if (kind === 'line') {
        return (
            <svg className="series-swatch" data-kind="line" viewBox="0 0 16 14" aria-hidden="true">
                <line
                    x1={0}
                    x2={16}
                    y1={7}
                    y2={7}
                    style={{
                        stroke: slot === 'comparison' ? 'var(--chart-5)' : seriesStroke(slot),
                        strokeDasharray: slot === 'comparison' ? COMPARISON_DASH : lineDash(slot),
                    }}
                />
            </svg>
        );
    }
    return (
        <svg className="series-swatch" viewBox="0 0 14 14" aria-hidden="true">
            {slot !== 'comparison' && <PatternDefs id={id} />}
            {slot === 'comparison' ? (
                <rect className="comparison" x={0.75} y={0.75} width={12.5} height={12.5} rx={2.5} />
            ) : (
                <rect width={14} height={14} rx={3} style={{ fill: seriesFill(id, slot) }} />
            )}
        </svg>
    );
}
