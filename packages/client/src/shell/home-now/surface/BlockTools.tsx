import { GripVertical, MoreHorizontal, X } from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';

import { LISTS, NATURAL, rowsFit } from './blocks';
import { COLUMNS } from './geometry';
import type { Edge } from './use-gesture';

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export interface Nudge {
    order?: -1 | 1;
    column?: -1 | 1;
    span?: number;
    rows?: number;
    /** A step taller or shorter, for a block that isn't a list. */
    taller?: -1 | 1;
    x?: number;
    y?: number;
}

/**
 * A block's handle and menu: shown on hover, on keyboard focus, and once a
 * finger has held the block. The menu does everything a drag does.
 */
export function BlockToolbar({
    type,
    name,
    selected,
    hidden,
    canvas,
    phone,
    index,
    count,
    onGrip,
    onNudge,
    onRemove,
    onChoose,
}: {
    type: string;
    name: string;
    selected: boolean;
    hidden: boolean;
    canvas: boolean;
    phone: boolean;
    /** Its place in the page's order, of `count`. */
    index: number;
    count: number;
    onGrip: (event: React.PointerEvent) => void;
    onNudge: (change: Nudge) => void;
    onRemove: () => void;
    /** Shortcuts: which of them show. */
    onChoose?: () => void;
}) {
    const { t } = useTranslation(['shell.home']);
    const widths = [
        [4, t('shell.home:now.menu.third')],
        [6, t('shell.home:now.menu.half')],
        [8, t('shell.home:now.menu.two-thirds')],
        [COLUMNS, t('shell.home:now.menu.full')],
    ] as const;
    return (
        <div
            data-nodrag
            hidden={hidden}
            className={cn(
                'absolute -top-3 right-2 flex [&[hidden]]:hidden items-center rounded-full border bg-popover p-0.5 text-popover-foreground opacity-0 shadow-md transition-opacity group-hover/block:opacity-100 focus-within:opacity-100 pointer-coarse:pointer-events-none',
                selected && 'opacity-100 pointer-coarse:pointer-events-auto',
            )}
        >
            <span
                aria-hidden
                className="flex size-6 cursor-grab items-center justify-center text-muted-foreground"
                onPointerDown={(event) => {
                    event.stopPropagation();
                    onGrip(event);
                }}
            >
                <GripVertical className="size-3.5" />
            </span>
            <DropdownMenu>
                <DropdownMenuTrigger
                    aria-label={t('shell.home:now.menu.options', { name })}
                    className="flex size-6 items-center justify-center rounded-full hover:bg-accent pointer-coarse:size-9"
                >
                    <MoreHorizontal className="size-3.5" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-48">
                    {onChoose && (
                        <>
                            <DropdownMenuItem onSelect={onChoose}>
                                {t('shell.home:now.menu.choose-shortcuts')}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                        </>
                    )}
                    {canvas ? (
                        <>
                            <DropdownMenuItem onSelect={() => onNudge({ x: -40 })}>
                                {t('shell.home:now.menu.left')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onNudge({ x: 40 })}>
                                {t('shell.home:now.menu.right')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onNudge({ y: -40 })}>
                                {t('shell.home:now.menu.up')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onNudge({ y: 40 })}>
                                {t('shell.home:now.menu.down')}
                            </DropdownMenuItem>
                        </>
                    ) : (
                        <>
                            <DropdownMenuItem disabled={index <= 0} onSelect={() => onNudge({ order: -1 })}>
                                {t('shell.home:now.menu.earlier')}
                            </DropdownMenuItem>
                            <DropdownMenuItem disabled={index === count - 1} onSelect={() => onNudge({ order: 1 })}>
                                {t('shell.home:now.menu.later')}
                            </DropdownMenuItem>
                            {!phone && (
                                <>
                                    <DropdownMenuItem onSelect={() => onNudge({ column: -1 })}>
                                        {t('shell.home:now.menu.left')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => onNudge({ column: 1 })}>
                                        {t('shell.home:now.menu.right')}
                                    </DropdownMenuItem>
                                </>
                            )}
                        </>
                    )}
                    {!phone && (
                        <>
                            <DropdownMenuSeparator />
                            {widths.map(([span, label]) => (
                                <DropdownMenuItem key={span} onSelect={() => onNudge({ span })}>
                                    {label}
                                </DropdownMenuItem>
                            ))}
                        </>
                    )}
                    {!LISTS.has(type) && !NATURAL.has(type) && (
                        <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => onNudge({ taller: 1 })}>
                                {t('shell.home:now.menu.taller')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => onNudge({ taller: -1 })}>
                                {t('shell.home:now.menu.shorter')}
                            </DropdownMenuItem>
                        </>
                    )}
                    {LISTS.has(type) && (
                        <>
                            <DropdownMenuSeparator />
                            {[1, 3, 5, 10, 20].map((rows) => (
                                <DropdownMenuItem key={rows} onSelect={() => onNudge({ rows })}>
                                    {t('shell.home:now.menu.rows', { count: rows })}
                                </DropdownMenuItem>
                            ))}
                        </>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem variant="destructive" onSelect={onRemove}>
                        {t('shell.home:now.menu.remove')}
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
            <button
                data-slot="home-control"
                type="button"
                aria-label={t('shell.home:now.menu.remove-named', { name })}
                className="flex size-6 items-center justify-center rounded-full hover:bg-accent pointer-coarse:size-9"
                onClick={onRemove}
            >
                <X className="size-3.5" />
            </button>
        </div>
    );
}

const HANDLES: Record<Edge, string> = {
    e: 'absolute top-4 -right-2 bottom-4 flex w-4 cursor-ew-resize touch-none items-center justify-center',
    w: 'absolute top-4 -left-2 bottom-4 flex w-4 cursor-ew-resize touch-none items-center justify-center',
    s: 'absolute right-4 -bottom-2 left-4 flex h-4 cursor-ns-resize touch-none items-center justify-center',
    se: 'absolute -right-2 -bottom-2 flex size-5 cursor-nwse-resize touch-none items-center justify-center',
    sw: 'absolute -bottom-2 -left-2 flex size-5 cursor-nesw-resize touch-none items-center justify-center',
};
const PILLS: Record<Edge, string> = {
    e: 'h-10 w-1.5',
    w: 'h-10 w-1.5',
    s: 'h-1.5 w-10',
    se: 'size-2.5',
    sw: 'size-2.5',
};

/** The edges a block is stretched by, and while it is, what it will come to. */
export function ResizeHandles({
    type,
    resizing,
    onStretch,
}: {
    type: string;
    /** The size it will take: its height and its columns (or its width on the canvas). */
    resizing?: { height: number; span?: number; width: number };
    onStretch: (event: React.PointerEvent, edge: Edge) => void;
}) {
    const { t } = useTranslation(['shell.home']);
    const edges: readonly Edge[] = NATURAL.has(type) ? ['w', 'e'] : ['w', 'e', 's', 'se', 'sw'];
    return (
        <>
            {edges.map((edge) => (
                <div
                    key={edge}
                    aria-hidden
                    data-nodrag
                    data-resize={edge}
                    onPointerDown={(event) => onStretch(event, edge)}
                    className={HANDLES[edge]}
                >
                    <span
                        className={cn(
                            'rounded-full bg-primary/70 opacity-0 transition-opacity group-hover/block:opacity-100',
                            PILLS[edge],
                            resizing && 'opacity-100',
                        )}
                    />
                </div>
            ))}
            {resizing && (
                <span className="pointer-events-none absolute right-3 -bottom-7 rounded-full bg-foreground px-2 py-0.5 text-xs whitespace-nowrap text-background">
                    {LISTS.has(type) &&
                        `${t('shell.home:now.size.rows', { count: Math.min(rowsFit(resizing.height), 20) })} · `}
                    {resizing.span === undefined
                        ? t('shell.home:now.size.width', { width: Math.round(resizing.width) })
                        : t('shell.home:now.size.columns', { columns: resizing.span })}
                </span>
            )}
        </>
    );
}
