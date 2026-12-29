import { Check, Expand, LayoutGrid, Maximize, Pencil, Plus, RotateCcw, Shrink, Undo2 } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import { arrangeHome, HOME_ADDABLE, type HomeOp } from '@socio/shared/home/arrange';
import { HOME_WIDGET_LIMIT } from '@socio/shared/home/layout';
import { sameHome } from '@socio/shared/home/rebase';
import { MODULE_IDS } from '@socio/shared/modules';
import { roomsOn, shownChats } from '@socio/shared/rooms/room-view';

import { Mascot } from '../../locals/Mascot';
import { isAskShortcut, OPEN_ASK } from '../../modules/ask/ask-context';
import { useModuleContext, useModules } from '../../modules/context';
import { launcherCards } from '../../modules/derive';
import { useRoomInvites } from '../../modules/rooms/use-room';
import { useShell } from '../shell-context';

import { assembleHome } from './assemble';
import { HomeContext, type HomeState } from './home-context';
import { ShortcutsDialog } from './shortcuts-dialog';
import { BlockData, LISTS, PLACES } from './surface/blocks';
import { Gallery } from './surface/Gallery';
import { drawnLayout, useLayoutDoc, without } from './surface/model';
import { usePlaceText } from './surface/place-text';
import { Say } from './surface/Say';
import { Surface, type SurfaceHandle } from './surface/Surface';
import { useHomeData, type HomeSource } from './use-home-data';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const SOURCES: Record<string, readonly HomeSource[]> = {
    waiting: ['approvals', 'invites'],
    resume: ['turns', 'pages', 'approvals'],
    'assigned-issues': ['issues'],
    'issue-chart': ['issues'],
    upcoming: [],
};

/** Places that stand on an area of the app: without it they aren't drawn or offered. */
const NEEDS: Record<string, string> = { 'assigned-issues': MODULE_IDS.issues, 'issue-chart': MODULE_IDS.issues };

/** Narrow enough that Home is one column and a finger does the work. */
function usePhone() {
    const [phone, setPhone] = useState(false);
    useEffect(() => {
        const query = window.matchMedia?.('(max-width: 640px)');
        if (!query) {
            return undefined;
        }
        const read = () => setPhone(query.matches);
        read();
        query.addEventListener('change', read);
        return () => query.removeEventListener('change', read);
    }, []);
    return phone;
}

/** A gesture, a menu or a dialog has Escape first. */
const escapeTaken = () =>
    document.body.hasAttribute('data-home-gesture') || !!document.querySelector('[role="dialog"], [role="menu"]');

/**
 * The canvas over the whole window, the browser's chrome included where it
 * allows that. Esc leaves it, after a gesture, a menu or a dialog had it. So
 * does asking for the Ask panel (the box's "Open this chat", or its shortcut),
 * which is beside the view and would open underneath.
 */
function useFullScreen(canvas: boolean) {
    const [wanted, setWanted] = useState(false);
    const full = wanted && canvas;
    useEffect(() => {
        if (!full) {
            return undefined;
        }
        void document.documentElement.requestFullscreen?.().catch(() => {});
        // In the browser's own full screen it keeps Escape to itself: the page only hears
        // that it left. What had Escape first gets it now, and the canvas stays over the window.
        const left = () => {
            if (document.fullscreenElement) {
                return;
            }
            if (escapeTaken()) {
                (document.activeElement ?? document.body).dispatchEvent(
                    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
                );
            } else {
                setWanted(false);
            }
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !event.defaultPrevented && !escapeTaken()) {
                setWanted(false);
            }
        };
        const aside = () => setWanted(false);
        const shortcut = (event: KeyboardEvent) => isAskShortcut(event) && aside();
        document.addEventListener('fullscreenchange', left);
        window.addEventListener('keydown', escape);
        // Before the panel's own listener, which takes the key (`preventDefault`).
        window.addEventListener('keydown', shortcut, true);
        window.addEventListener(OPEN_ASK, aside);
        return () => {
            document.removeEventListener('fullscreenchange', left);
            window.removeEventListener('keydown', escape);
            window.removeEventListener('keydown', shortcut, true);
            window.removeEventListener(OPEN_ASK, aside);
            if (document.fullscreenElement) {
                void document.exitFullscreen?.().catch(() => {});
            }
        };
    }, [full]);
    useEffect(() => {
        if (!canvas) {
            setWanted(false);
        }
    }, [canvas]);
    return [full, setWanted] as const;
}

/**
 * `/` with the `home-now` flag (socio-196): the person's blocks, to use. Edit
 * turns them into things to move and stretch where they are: every gesture
 * saves and can be undone, a gallery adds more, and a sentence to the socio
 * proposes changes. A canvas places them freely.
 */
export default function HomeNow() {
    // Keyed by the person: after an account switch nothing of the last one's page is left.
    return <PersonHome key={useShell().workspace.user.id} />;
}

function PersonHome() {
    const { t } = useTranslation(['shell.home']);
    const placeText = usePlaceText();
    const shell = useShell();
    const { workspace, state, homeDot } = shell;
    const modules = useModules();
    const context = useModuleContext();
    const cards = launcherCards(modules, context);
    const reachable = new Set<string>(cards.map((card) => card.id));
    const allowed = (type: string) => !NEEDS[type] || reachable.has(NEEDS[type]);
    const phone = usePhone();
    const layout = useLayoutDoc(workspace.preferences?.home, () => void shell.refresh());
    const { commit } = layout;
    /** What a socio proposed: shown, and not saved until kept. */
    const [proposal, setProposal] = useState<HomeOp[]>();
    const arranged = proposal && arrangeHome(layout.doc, proposal);
    const doc = arranged ? arranged.layout : layout.doc;
    const [editing, setEditing] = useState(false);
    const [adding, setAdding] = useState(false);
    const [choosing, setChoosing] = useState<string>();
    const surface = useRef<SurfaceHandle>(null);

    // Someone with nothing yet starts with the box and the places to go.
    const fresh =
        !layout.saved && !workspace.conversations.length && !workspace.archived?.length && !state.tasks.length;
    // Kinds this page has no block for stay in the document, undrawn.
    const known = doc.widgets.filter((widget) => Object.hasOwn(PLACES, widget.type) && allowed(widget.type));

    const readable = (source: HomeSource) =>
        (source !== 'approvals' || reachable.has('approvals')) && (source !== 'issues' || reachable.has('issues'));
    /** What the blocks on the page read; the gallery's previews ask for more, and the page doesn't wait for that. */
    const own = [...new Set(known.flatMap((widget) => SOURCES[widget.type] ?? []))].filter(readable);
    const needs = new Set<HomeSource>([...own, ...(adding ? Object.values(SOURCES).flat().filter(readable) : [])]);
    const {
        invites,
        loaded: invitesLoaded,
        failed: invitesFailed,
        reload: reloadInvites,
    } = useRoomInvites(needs.has('invites') && roomsOn(state), workspace);
    const data = useHomeData(workspace.user.id, needs, { loaded: invitesLoaded, failed: invitesFailed });
    const [prompt, setPrompt] = useState('');
    const boxRef = useRef<HTMLTextAreaElement>(null);
    const sections = assembleHome({
        approvals: data.approvals,
        invites,
        issues: data.issues,
        latestTurns: data.latestTurns,
        pages: data.pages,
        conversations: shownChats(workspace.conversations, state),
        tasks: state.tasks,
        paused: state.settings.paused,
        waitingShown: known.some((widget) => widget.type === 'waiting'),
    });
    const totals = {
        waiting: sections.waiting.approvals.length + sections.waiting.invites.length,
        resume: sections.resume.length,
        'assigned-issues': sections.assigned.length,
        upcoming: sections.upcoming.length,
    };
    // A new person's page leaves out the lists with nothing in them.
    const visible = new Set(
        known
            .filter((widget) => !fresh || !LISTS.has(widget.type) || totals[widget.type as keyof typeof totals] > 0)
            .map((widget) => widget.type),
    );
    const value: HomeState = {
        sections,
        hero: fresh,
        cards,
        prompt,
        setPrompt,
        boxRef,
        invites,
        reloadInvites,
    };
    const settled = data.settled(own);
    const failed = data.failed(own);
    const canvas = doc.mode === 'canvas' && !phone;
    // Lists take their height from what they hold: wait for it, so nothing jumps.
    const ready = settled || known.every((widget) => !LISTS.has(widget.type));

    /** A gesture while a proposal shows keeps the proposal with it: what is seen is what is saved. */
    const save: typeof commit = (next, label, from, touched, moved = [], seen = layout.stored) => {
        commit(
            next,
            label,
            // With a proposal on show, what changed is measured from the page under it.
            arranged ? drawnLayout(seen) : from,
            [...(arranged?.touched ?? []), ...touched],
            [...(arranged?.moved ?? []), ...moved],
            seen,
        );
        setProposal(undefined);
    };

    // ⌘Z / Ctrl+Z takes the last change back.
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            const typing = (event.target as HTMLElement).closest?.('textarea, input, select');
            if ((event.metaKey || event.ctrlKey) && event.key === 'z' && !typing) {
                event.preventDefault();
                layout.takeBack();
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    });
    useEffect(() => {
        if (!layout.undo) {
            return undefined;
        }
        const timer = setTimeout(layout.clearUndo, 5000);
        return () => clearTimeout(timer);
    }, [layout.undo, layout.clearUndo]);

    const done = () => {
        setEditing(false);
        setAdding(false);
        setChoosing(undefined);
        setProposal(undefined);
    };
    const setMode = (mode: 'boxed' | 'canvas') => {
        if (mode !== doc.mode) {
            const label = mode === 'canvas' ? t('shell.home:now.did.canvas') : t('shell.home:now.did.page-mode');
            save({ ...doc, mode }, label, doc, []);
        }
    };
    const [full, setFull] = useFullScreen(canvas);
    const newer = layout.state === 'newer';
    const chooser = doc.widgets.find((widget) => widget.id === choosing);

    return (
        <HomeContext.Provider value={value}>
            <BlockData.Provider
                value={{
                    issues: data.issues,
                    failed: (type) => data.failed((SOURCES[type] ?? []).filter((source) => needs.has(source))),
                    remove: editing
                        ? (id) => {
                              const type = doc.widgets.find((widget) => widget.id === id)?.type ?? '';
                              const name = placeText(type).title;
                              save(without(doc, id), t('shell.home:now.did.removed', { name }), doc, [id]);
                          }
                        : undefined,
                }}
            >
                <main
                    data-slot="home"
                    data-variant="now"
                    data-hero={fresh || undefined}
                    data-tour="home"
                    data-full={full || undefined}
                    className={cn(
                        'relative mx-auto flex w-full flex-col',
                        // The canvas is the page: it takes the view's height and nothing scrolls.
                        canvas
                            ? // A window too short for the canvas's least height scrolls to the rest.
                              'min-h-0 max-w-none shrink basis-0 grow overflow-y-auto'
                            : cn('gap-5 px-4 pt-(--page-top) pb-4 md:px-8', fresh ? 'max-w-3xl' : 'max-w-5xl'),
                        // Over the whole window; menus and dialogs still open above it.
                        full && 'fixed inset-0 z-40 bg-background',
                        // Padding, so the page narrows beside the gallery rather than running under it.
                        adding && !phone && !canvas && '!max-w-none !pr-80',
                    )}
                >
                    {/* On the canvas the controls float over this: it has a least height, so
                        that they never close over it, and a shorter window scrolls. */}
                    <div
                        data-slot="home-frame"
                        className={canvas ? 'relative flex min-h-[26rem] grow flex-col' : 'contents'}
                    >
                        <div
                            data-offer-clear
                            data-slot="home-bar"
                            data-covers={canvas ? 'top' : undefined}
                            className={cn(
                                'z-20 flex flex-wrap items-center gap-2',
                                canvas
                                    ? 'pointer-events-none absolute inset-x-0 top-0 p-3 [&>*]:pointer-events-auto'
                                    : cn('-my-2 bg-background py-2', fresh ? 'justify-end' : 'sticky top-0'),
                            )}
                        >
                            {!fresh && (
                                <h1
                                    data-slot="home-title"
                                    className={cn(
                                        'mr-auto min-w-0 text-2xl font-medium tracking-tight break-words',
                                        canvas && 'rounded-full bg-background/80 px-3 py-0.5 backdrop-blur',
                                    )}
                                >
                                    {t('shell.home:now.greeting', { name: workspace.user.name })}
                                </h1>
                            )}
                            {!phone && (
                                <div
                                    role="group"
                                    aria-label={t('shell.home:now.mode.group')}
                                    className={cn(
                                        'flex rounded-full border p-0.5 text-sm',
                                        canvas && 'bg-popover shadow-md',
                                    )}
                                >
                                    {(
                                        [
                                            ['boxed', t('shell.home:now.mode.page'), LayoutGrid],
                                            ['canvas', t('shell.home:now.mode.canvas'), Maximize],
                                        ] as const
                                    ).map(([mode, label, Icon]) => (
                                        <button
                                            data-slot="home-control"
                                            key={mode}
                                            type="button"
                                            data-mode={mode}
                                            aria-pressed={doc.mode === mode}
                                            onClick={() => setMode(mode)}
                                            className="relative flex items-center gap-1.5 rounded-full px-3 py-1 text-muted-foreground aria-pressed:text-foreground"
                                        >
                                            {doc.mode === mode && (
                                                <motion.span
                                                    layoutId="home-mode"
                                                    className="absolute inset-0 rounded-full bg-accent"
                                                />
                                            )}
                                            <Icon className="relative size-3.5" />
                                            <span className="relative">{label}</span>
                                        </button>
                                    ))}
                                </div>
                            )}
                            {canvas && (
                                <Button
                                    variant="outline"
                                    size="icon"
                                    className="rounded-full bg-popover shadow-md"
                                    data-action="full-screen"
                                    aria-pressed={full}
                                    aria-label={t(
                                        full ? 'shell.home:now.canvas.leave-full' : 'shell.home:now.canvas.full',
                                    )}
                                    title={t(full ? 'shell.home:now.canvas.leave-full' : 'shell.home:now.canvas.full')}
                                    onClick={() => setFull(!full)}
                                >
                                    {full ? <Shrink /> : <Expand />}
                                </Button>
                            )}
                            {editing ? (
                                <>
                                    <Button
                                        variant="outline"
                                        className="rounded-full pointer-coarse:h-10"
                                        data-action="add"
                                        aria-pressed={adding}
                                        disabled={newer}
                                        onClick={() => setAdding(!adding)}
                                    >
                                        <Plus />
                                        {t('shell.home:now.add')}
                                    </Button>
                                    {layout.saved && (
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            aria-label={t('shell.home:now.reset')}
                                            title={t('shell.home:now.reset')}
                                            data-action="reset"
                                            onClick={() => save(null, t('shell.home:now.did.reset'), doc, [])}
                                        >
                                            <RotateCcw />
                                        </Button>
                                    )}
                                    <Button
                                        className="rounded-full pointer-coarse:h-10"
                                        data-action="done"
                                        onClick={done}
                                    >
                                        <Check />
                                        {t('shell.home:now.done')}
                                    </Button>
                                </>
                            ) : (
                                <Button
                                    variant="outline"
                                    className="rounded-full pointer-coarse:h-10"
                                    data-action="edit"
                                    disabled={newer}
                                    onClick={() => setEditing(true)}
                                >
                                    <Pencil />
                                    {t('shell.home:now.edit')}
                                </Button>
                            )}
                        </div>

                        {fresh && (
                            <div className="grid justify-items-center gap-3 pt-[4vh] text-center">
                                <Mascot
                                    identity={homeDot.id}
                                    character={homeDot.character}
                                    name={homeDot.name}
                                    decorative
                                    className="size-28!"
                                />
                                <h1
                                    data-slot="home-title"
                                    className="min-w-0 text-2xl font-medium tracking-tight break-words"
                                >
                                    {t('shell.home:now.greeting', { name: workspace.user.name })}
                                </h1>
                            </div>
                        )}

                        <div
                            data-covers={canvas ? 'top' : undefined}
                            className={cn(
                                'contents',
                                canvas &&
                                    'absolute inset-x-3 top-16 z-20 grid justify-items-start gap-2 *:rounded-lg *:bg-popover *:px-3 *:py-1.5 *:shadow-md',
                            )}
                        >
                            {newer && (
                                <p role="alert" className="text-sm text-destructive">
                                    {t('shell.home:now.newer')}
                                </p>
                            )}
                            {layout.dropped && (
                                <p role="alert" className="text-sm text-muted-foreground">
                                    {t('shell.home:now.did-not-fit')}
                                </p>
                            )}
                            {layout.state === 'failed' && (
                                <div
                                    role="alert"
                                    className="flex flex-wrap items-center gap-3 text-sm text-destructive"
                                >
                                    <p>{t('shell.home:now.save-failed')}</p>
                                    <Button variant="outline" size="sm" data-action="retry-save" onClick={layout.retry}>
                                        {t('shell.home:now.retry')}
                                    </Button>
                                </div>
                            )}
                            {failed && (
                                <div
                                    role="alert"
                                    className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"
                                >
                                    <p>{t('shell.home:now.failed')}</p>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => {
                                            data.retry();
                                            void reloadInvites();
                                        }}
                                    >
                                        {t('shell.home:now.retry')}
                                    </Button>
                                </div>
                            )}
                        </div>

                        {ready && (
                            <Surface
                                ref={surface}
                                doc={doc}
                                visible={visible}
                                totals={totals}
                                commit={save}
                                stored={layout.stored}
                                phone={phone}
                                showing={proposal}
                                editing={editing}
                                onChooseShortcuts={setChoosing}
                            />
                        )}

                        {!known.length && (
                            <button
                                data-slot="home-control"
                                type="button"
                                disabled={newer}
                                onClick={() => {
                                    setEditing(true);
                                    setAdding(true);
                                }}
                                className="flex min-h-48 flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed text-sm text-muted-foreground hover:border-primary/50 hover:text-foreground"
                            >
                                <Plus className="size-6" />
                                {t('shell.home:now.empty-home')}
                            </button>
                        )}

                        <AnimatePresence>
                            {layout.undo && (
                                <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, y: 10 }}
                                    data-slot="home-undo"
                                    className={cn(
                                        'fixed left-4',
                                        canvas ? 'bottom-36 z-40' : 'bottom-20 z-30',
                                        'flex items-center gap-2 rounded-full border bg-popover py-1 pr-1 pl-4 text-sm shadow-lg [[data-home-gesture]_&]:hidden md:left-[calc(var(--sidebar-width,0px)+1rem)]',
                                        full && 'md:left-4',
                                    )}
                                >
                                    {layout.undo.label}
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        className="rounded-full"
                                        data-action="take-back"
                                        onClick={layout.takeBack}
                                    >
                                        <Undo2 /> {t('shell.home:now.say.undo')}
                                    </Button>
                                </motion.div>
                            )}
                        </AnimatePresence>

                        {editing && !fresh && !newer && (
                            <Say
                                floating={canvas}
                                onPropose={(operations) => {
                                    const changes = !sameHome(arrangeHome(layout.doc, operations).layout, layout.doc);
                                    if (changes) {
                                        setProposal(operations);
                                    }
                                    return changes;
                                }}
                                onKeep={() => save(doc, t('shell.home:now.did.kept'), layout.doc, [])}
                                onDrop={() => setProposal(undefined)}
                            />
                        )}

                        <AnimatePresence>
                            {adding && (
                                <Gallery
                                    available={HOME_ADDABLE.filter(allowed)}
                                    placed={new Set(doc.widgets.map((widget) => widget.type))}
                                    full={doc.widgets.length >= HOME_WIDGET_LIMIT}
                                    pages={data.pages}
                                    phone={phone}
                                    underBar={canvas && !full}
                                    onBring={(event, block) => surface.current?.bring(event, block)}
                                    onAdd={(block) => {
                                        surface.current?.add(block);
                                        if (phone) {
                                            setAdding(false);
                                        }
                                    }}
                                    onClose={() => setAdding(false)}
                                />
                            )}
                        </AnimatePresence>

                        {chooser && (
                            <ShortcutsDialog
                                open
                                onOpenChange={(open) => !open && setChoosing(undefined)}
                                config={chooser.config}
                                cards={cards}
                                apps={workspace.workspaceApps ?? []}
                                onChange={(config) =>
                                    save(
                                        {
                                            ...doc,
                                            widgets: doc.widgets.map((widget) =>
                                                widget.id === chooser.id ? { ...widget, config } : widget,
                                            ),
                                        },
                                        t('shell.home:now.did.changed', { name: placeText('shortcuts').title }),
                                        doc,
                                        [chooser.id],
                                    )
                                }
                            />
                        )}
                    </div>
                </main>
            </BlockData.Provider>
        </HomeContext.Provider>
    );
}
