import { LayoutDashboard } from 'lucide-react';
import type { ReactNode } from 'react';

import type { DashboardOutlineRow } from '@socio/shared/dashboards/api';

/** The rows a preview draws: the top of the dashboard, as a person first sees it. */
export const PREVIEW_ROWS = 4;

const WIDTH = 120;
const GAP = 3;
/**
 * The least height a drawing fills, about a card's preview box (2.5 wide
 * to 1 tall): a short dashboard (one text block) has its rows stretched to
 * it, so a card never shows one thin row and an empty box under it.
 */
export const PREVIEW_MIN_HEIGHT = 48;
/** Each block type's height in the drawing: figures and text are short, charts and tables tall. */
const HEIGHT: Record<string, number> = {
    tiles: 13,
    status: 10,
    text: 10,
    callout: 10,
    notes: 10,
    bar: 26,
    line: 26,
    table: 26,
    checks: 22,
    unsupported: 13,
};
const heightOf = (type: string) => HEIGHT[type] ?? HEIGHT.unsupported!;

const chart = (n: 1 | 2 | 3 | 4 | 5) => ({ fill: `var(--chart-${n})` });
const muted = { fill: 'var(--muted-foreground)', opacity: 0.35 };

/** One block's schematic in its box: shapes for its type, never its data. */
function BlockShape({ type, x, y, w, h }: { type: string; x: number; y: number; w: number; h: number }) {
    // The padding shrinks with a narrow box (a 1-of-37 width), so no shape is ever drawn negative.
    const padX = Math.min(2.5, w * 0.15);
    const padY = Math.min(2.5, h * 0.15);
    const inner = { x: x + padX, y: y + padY, w: Math.max(0, w - 2 * padX), h: Math.max(0, h - 2 * padY) };
    let shape: ReactNode = null;
    switch (type) {
        case 'tiles': {
            const n = Math.max(1, Math.min(4, Math.floor(inner.w / 14)));
            const tw = (inner.w - (n - 1) * 2) / n;
            shape = Array.from({ length: n }, (_, i) => (
                <g key={i}>
                    <rect x={inner.x + i * (tw + 2)} y={inner.y} width={tw * 0.5} height={1.6} rx={0.8} style={muted} />
                    <rect
                        x={inner.x + i * (tw + 2)}
                        y={inner.y + 3.5}
                        width={tw * 0.75}
                        height={3.6}
                        rx={1}
                        style={chart(i === 0 ? 1 : 5)}
                    />
                </g>
            ));
            break;
        }
        case 'bar': {
            const n = Math.max(3, Math.min(10, Math.floor(inner.w / 4)));
            const bw = inner.w / n;
            shape = Array.from({ length: n }, (_, i) => {
                const share = 0.35 + 0.6 * Math.abs(Math.sin((i + 1) * 1.7));
                const bh = inner.h * share;
                return (
                    <rect
                        key={i}
                        x={inner.x + i * bw + bw * 0.18}
                        y={inner.y + inner.h - bh}
                        width={bw * 0.64}
                        height={bh}
                        rx={0.6}
                        style={chart(i % 2 ? 2 : 1)}
                    />
                );
            });
            break;
        }
        case 'line': {
            const points = (shift: number, scale: number) =>
                Array.from({ length: 7 }, (_, i) => {
                    const px = inner.x + (inner.w * i) / 6;
                    const py = inner.y + inner.h * (0.55 - scale * Math.sin(i * 0.9 + shift) * 0.4);
                    return `${px.toFixed(1)},${py.toFixed(1)}`;
                }).join(' ');
            shape = (
                <>
                    <polyline
                        points={points(0.4, 0.9)}
                        fill="none"
                        strokeWidth={1.4}
                        style={{ stroke: 'var(--chart-1)' }}
                    />
                    <polyline
                        points={points(1.6, 0.6)}
                        fill="none"
                        strokeWidth={1.1}
                        strokeDasharray="2 1.5"
                        style={{ stroke: 'var(--chart-3)' }}
                    />
                </>
            );
            break;
        }
        case 'table': {
            const lines = Math.max(2, Math.floor(inner.h / 4.2));
            shape = Array.from({ length: lines }, (_, i) => (
                <g key={i}>
                    <rect
                        x={inner.x}
                        y={inner.y + i * 4.2}
                        width={inner.w * 0.42}
                        height={1.8}
                        rx={0.9}
                        style={i === 0 ? chart(3) : muted}
                    />
                    <rect
                        x={inner.x + inner.w * 0.7}
                        y={inner.y + i * 4.2}
                        width={inner.w * 0.3}
                        height={1.8}
                        rx={0.9}
                        style={i === 0 ? chart(3) : muted}
                    />
                </g>
            ));
            break;
        }
        case 'checks':
        case 'status': {
            const lines = Math.max(1, Math.floor(inner.h / 4.5));
            shape = Array.from({ length: lines }, (_, i) => (
                <g key={i}>
                    <circle
                        cx={inner.x + Math.min(1.3, inner.w / 2)}
                        cy={inner.y + i * 4.5 + 1.3}
                        r={Math.min(1.3, inner.w / 2)}
                        style={chart(i === 1 ? 2 : 1)}
                    />
                    <rect
                        x={inner.x + Math.min(4, inner.w)}
                        y={inner.y + i * 4.5 + 0.4}
                        width={Math.max(0, Math.min(inner.w * 0.6, inner.w - 4))}
                        height={1.8}
                        rx={0.9}
                        style={muted}
                    />
                </g>
            ));
            break;
        }
        case 'callout':
        case 'text':
        case 'notes':
        case 'unsupported': {
            const lines = Math.max(1, Math.floor(inner.h / 3.6));
            shape = (
                <>
                    {type === 'callout' && <rect x={x} y={y} width={Math.min(1.4, w)} height={h} style={chart(2)} />}
                    {Array.from({ length: lines }, (_, i) => (
                        <rect
                            key={i}
                            x={inner.x}
                            y={inner.y + i * 3.6}
                            width={inner.w * (i === lines - 1 ? 0.55 : 0.9)}
                            height={1.6}
                            rx={0.8}
                            style={muted}
                        />
                    ))}
                </>
            );
            break;
        }
        default:
            break;
    }
    return (
        <g data-block={type}>
            <rect
                x={x}
                y={y}
                width={w}
                height={h}
                rx={2}
                strokeWidth={0.5}
                strokeDasharray={type === 'unsupported' ? '2 1.5' : undefined}
                style={{ fill: 'var(--card)', stroke: 'var(--border)' }}
            />
            {shape}
        </g>
    );
}

/**
 * A small schematic of a dashboard's layout (CB-404): its first rows,
 * each block as a shape for its type at the row's widths, in the chart
 * colors. Drawn from the list's outline alone: no query runs for it.
 * Decorative: the card around it says what the dashboard is.
 */
export function DashboardPreview({ outline, className }: { outline?: DashboardOutlineRow[]; className?: string }) {
    const rows = (outline ?? []).filter((row) => row.blocks.length > 0).slice(0, PREVIEW_ROWS);
    if (!rows.length) {
        return (
            <div
                aria-hidden
                data-slot="dashboard-preview"
                data-empty=""
                className={`flex items-center justify-center ${className ?? ''}`}
            >
                <span className="flex rounded-lg border bg-card p-2 text-muted-foreground/70 shadow-xs">
                    <LayoutDashboard className="size-5" />
                </span>
            </div>
        );
    }
    const heights = rows.map((row) => Math.max(...row.blocks.map(heightOf)));
    const natural = heights.reduce((sum, h) => sum + h, 0);
    const tall = PREVIEW_MIN_HEIGHT - GAP * (rows.length + 1);
    // Too short to fill the box: every row grows by the same share.
    const stretch = natural < tall ? tall / natural : 1;
    let y = GAP;
    const drawn = rows.map((row, r) => {
        const h = heights[r]! * stretch;
        const widths = row.widths?.length === row.blocks.length ? row.widths : row.blocks.map(() => 1);
        const total = widths.reduce((sum, w) => sum + w, 0);
        const room = WIDTH - GAP * 2 - GAP * (row.blocks.length - 1);
        let x = GAP;
        const blocks = row.blocks.map((type, b) => {
            const w = (room * widths[b]!) / total;
            const shape = <BlockShape key={b} type={type} x={x} y={y} w={w} h={h} />;
            x += w + GAP;
            return shape;
        });
        y += h + GAP;
        return <g key={r}>{blocks}</g>;
    });
    return (
        <svg
            aria-hidden
            data-slot="dashboard-preview"
            viewBox={`0 0 ${WIDTH} ${Math.max(y, PREVIEW_MIN_HEIGHT)}`}
            preserveAspectRatio="xMidYMin slice"
            className={className}
        >
            {drawn}
        </svg>
    );
}
