import {
    AppWindow,
    BookOpen,
    CalendarClock,
    ChartColumn,
    CircleDot,
    Copy,
    Database,
    FileCheck,
    FileCode,
    FilePen,
    FilePlus,
    FileText,
    FileUp,
    Files,
    FolderInput,
    FolderOpen,
    FolderPlus,
    Globe,
    Keyboard,
    KeyRound,
    Library,
    Lightbulb,
    ListChecks,
    MessageSquare,
    Monitor,
    MousePointerClick,
    Paperclip,
    Play,
    ScrollText,
    Search,
    SquarePen,
    Table,
    Target,
    Terminal,
    ThumbsUp,
    Wrench,
    type LucideIcon,
} from 'lucide-react';

import { useTranslation } from '@socio/i18n/react';
import {
    sayToolLine,
    toolLabel as labelOf,
    type Args,
    type ToolIcon,
    type ToolLine,
    type ToolTranslate,
    type ToolWords,
} from '@socio/shared/runs/tool-labels';

export type { Args };

/** Shared's icon names as lucide-react's icons. */
const ICONS: Record<ToolIcon, LucideIcon> = {
    'app-window': AppWindow,
    'book-open': BookOpen,
    'calendar-clock': CalendarClock,
    'chart-column': ChartColumn,
    'circle-dot': CircleDot,
    copy: Copy,
    database: Database,
    'file-check': FileCheck,
    'file-code': FileCode,
    'file-pen': FilePen,
    'file-plus': FilePlus,
    'file-text': FileText,
    'file-up': FileUp,
    files: Files,
    'folder-input': FolderInput,
    'folder-open': FolderOpen,
    'folder-plus': FolderPlus,
    globe: Globe,
    'key-round': KeyRound,
    keyboard: Keyboard,
    library: Library,
    lightbulb: Lightbulb,
    'list-checks': ListChecks,
    'message-square': MessageSquare,
    monitor: Monitor,
    'mouse-pointer-click': MousePointerClick,
    paperclip: Paperclip,
    play: Play,
    'scroll-text': ScrollText,
    search: Search,
    'square-pen': SquarePen,
    table: Table,
    target: Target,
    terminal: Terminal,
    'thumbs-up': ThumbsUp,
    wrench: Wrench,
};

/**
 * A step's icon and sentence (shared's label, CB-72), split as it shows:
 * the verb, then what it acted on (muted). `done` picks the past tense.
 * The words are `chat.tools` keys with their values; `useToolWords` says them.
 */
export function toolLabel(
    name: string,
    args: Args,
    result: Args,
    done: boolean,
): { icon: LucideIcon; verb: ToolWords; detail?: ToolLine; code?: boolean } {
    const label = labelOf(name, args, result, done);
    return { ...label, icon: ICONS[label.icon] };
}

/**
 * Says a step's words in the reader's language (`chat.tools`, falling
 * back to en-US key by key), and data (a path, a command) as it is.
 */
export function useToolWords(): (line: ToolLine) => string {
    const { t } = useTranslation(['chat.tools']);
    // The keys are built from a tool's name, so they aren't literal types: shared's tests hold each to en-US.
    const say = t as unknown as ToolTranslate;
    return (line) => sayToolLine(say, line);
}
