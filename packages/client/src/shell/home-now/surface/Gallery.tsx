import { Link2, Plus, X } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { useState, type FormEvent } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { HomeWidgetType } from '@socio/shared/home/layout';
import { linkUrlSchema } from '@socio/shared/home/layout';

import { useShell } from '../../shell-context';

import { BlockBody, PLACES } from './blocks';
import { usePlaceText } from './place-text';
import type { NewBlock } from './use-gesture';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

/** A block as it would look, small: the real component with the person's own data, seen but not used. */
function Preview({
    block,
    onBring,
    onAdd,
}: {
    block: NewBlock;
    onBring: (event: React.PointerEvent) => void;
    onAdd: () => void;
}) {
    const { t } = useTranslation(['shell.home']);
    const placeText = usePlaceText();
    const text = placeText(block.type);
    const place = PLACES[block.type]!;
    const height = Math.min(place.h, 216);
    const scale = 0.66;
    return (
        <li>
            <div
                data-slot="home-gallery-item"
                data-place={block.type}
                onPointerDown={onBring}
                className="group relative cursor-grab touch-pan-y overflow-hidden rounded-xl border bg-muted/40 p-2 select-none hover:border-primary/50"
            >
                <div style={{ height: height * scale }} className="overflow-hidden">
                    <div
                        inert
                        className="pointer-events-none origin-top-left"
                        style={{ width: `${100 / scale}%`, height, transform: `scale(${scale})` }}
                    >
                        {block.type === 'ask' ? (
                            <div
                                className="rounded-xl border bg-card p-4 text-sm text-muted-foreground"
                                style={{ height: 100 }}
                            >
                                {text.about}
                            </div>
                        ) : (
                            <BlockBody id="" type={block.type} config={block.config} height={height} />
                        )}
                    </div>
                </div>
                <button
                    data-slot="home-control"
                    type="button"
                    data-nodrag
                    aria-label={t('shell.home:now.gallery.add-named', { name: text.title })}
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={onAdd}
                    className="absolute top-2 right-2 flex size-7 items-center justify-center rounded-full border bg-popover shadow-sm hover:bg-accent pointer-coarse:size-10"
                >
                    <Plus className="size-4" />
                </button>
            </div>
            <p className="px-1 pt-1 text-xs text-muted-foreground">{text.about}</p>
        </li>
    );
}

export function Gallery({
    full,
    available,
    placed,
    pages,
    phone,
    underBar,
    onBring,
    onAdd,
    onClose,
}: {
    /** Home holds as many blocks as it can. */
    full: boolean;
    /** The places they may have. */
    available: readonly HomeWidgetType[];
    /** The types already on Home. */
    placed: ReadonlySet<string>;
    pages: readonly { id: string; spaceId: string; title: string }[];
    phone: boolean;
    /** The canvas's controls float at the top of the view: start below them. */
    underBar?: boolean;
    onBring: (event: React.PointerEvent, block: NewBlock) => void;
    onAdd: (block: NewBlock) => void;
    onClose: () => void;
}) {
    const reduced = useReducedMotion();
    const { workspace } = useShell();
    const { t } = useTranslation(['shell.home']);
    const [url, setUrl] = useState('');
    const [bad, setBad] = useState(false);
    const places = available.filter((type) => !placed.has(type));
    const things: NewBlock[] = [
        ...pages
            .slice(0, 2)
            .map((page): NewBlock => ({ type: 'page', config: { spaceId: page.spaceId, pageId: page.id } })),
        ...workspace.conversations
            .slice(0, 1)
            .map((chat): NewBlock => ({ type: 'chat', config: { threadId: chat.id } })),
        ...workspace.spaces.slice(0, 1).map((space): NewBlock => ({ type: 'space', config: { spaceId: space.id } })),
    ];
    const addLink = (event: FormEvent) => {
        event.preventDefault();
        const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
        if (linkUrlSchema.safeParse(full).success) {
            onAdd({ type: 'link', config: { url: full, title: '' } });
            setUrl('');
            setBad(false);
        } else {
            setBad(true);
        }
    };
    const group = (title: string, blocks: readonly NewBlock[]) =>
        !!blocks.length && (
            <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
                <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
                    {blocks.map((block) => (
                        <Preview
                            key={`${block.type}${JSON.stringify(block.config)}`}
                            block={block}
                            // On a phone a finger on the list scrolls it: adding is the + button.
                            onBring={(event) => !phone && onBring(event, block)}
                            onAdd={() => onAdd(block)}
                        />
                    ))}
                </ul>
            </section>
        );
    return (
        <motion.aside
            data-gallery
            data-nodrag
            data-covers={phone ? undefined : 'right'}
            aria-label={t('shell.home:now.gallery.title')}
            initial={reduced ? false : phone ? { y: '100%' } : { x: '105%' }}
            animate={{ x: 0, y: 0 }}
            exit={reduced ? { opacity: 0 } : phone ? { y: '100%' } : { x: '105%' }}
            transition={{ type: 'spring', stiffness: 380, damping: 38 }}
            className={
                phone
                    ? 'fixed inset-x-0 bottom-0 z-40 flex h-[55dvh] flex-col rounded-t-2xl border-t bg-background shadow-2xl'
                    : cn(
                          'fixed right-3 bottom-3 z-40 flex w-72 flex-col rounded-2xl border bg-background shadow-2xl',
                          underBar ? 'top-36' : 'top-16',
                      )
            }
        >
            <header className="flex items-center justify-between border-b px-3 py-2">
                <div>
                    <h2 className="text-sm font-medium">{t('shell.home:now.gallery.title')}</h2>
                    <p className="text-xs text-muted-foreground">
                        {phone ? t('shell.home:now.gallery.tap') : t('shell.home:now.gallery.drag')}
                    </p>
                </div>
                <Button variant="ghost" size="icon" aria-label={t('shell.home:now.gallery.close')} onClick={onClose}>
                    <X />
                </Button>
            </header>
            <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-x-hidden overflow-y-auto p-3">
                {full && (
                    <p role="alert" className="text-sm text-muted-foreground">
                        {t('shell.home:now.gallery.full')}
                    </p>
                )}
                {group(
                    t('shell.home:now.gallery.places'),
                    places.map((type) => ({ type })),
                )}
                {group(t('shell.home:now.gallery.things'), things)}
                <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
                    <h3 className="text-xs font-medium text-muted-foreground">{t('shell.home:now.gallery.link')}</h3>
                    <form onSubmit={addLink} className="flex items-center gap-2">
                        <Link2 aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                        <Input
                            value={url}
                            onChange={(event) => setUrl(event.target.value)}
                            placeholder={t('shell.home:now.gallery.link-placeholder')}
                            aria-label={t('shell.home:now.gallery.link-address')}
                        />
                        <Button type="submit" variant="outline" size="sm">
                            {t('shell.home:now.gallery.link-add')}
                        </Button>
                    </form>
                    {bad && (
                        <p role="alert" className="text-xs text-destructive">
                            {t('shell.home:now.gallery.link-bad')}
                        </p>
                    )}
                </section>
            </div>
        </motion.aside>
    );
}
