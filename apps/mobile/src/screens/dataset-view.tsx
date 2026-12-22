import { type StaticScreenProps, useNavigation } from '@react-navigation/native';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, useWindowDimensions, View } from 'react-native';

import {
    type RowWritten,
    VIEW_WRITE_CODES,
    type ViewConflict,
    type ViewFile,
    type ViewRow,
    type ViewRowsPage,
    type ViewUser,
    type WriteCell,
} from '@socio/shared/dataset-views/contract';
import type { CalendarMode, ViewDefinition, ViewLayout } from '@socio/shared/dataset-views/definition';
import { canEditField } from '@socio/shared/dataset-views/fallback';
import { formatCell } from '@socio/shared/dataset-views/format';
import { MODULE_IDS } from '@socio/shared/modules';

import type { PickSource } from '../chat/attachment-tray';
import { useSay } from '../i18n/use-t';
import { datasets, dataspaceViews, type Say, type Words } from '../i18n/words';
import { useHasWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { datasetFieldsAction, datasetNewRowAction } from '../navigation/tabs';
import { shareCsv } from '../platform/share-file';
import {
    datasetWebPath,
    footerLine,
    OPEN_ON_WEB,
    pageMore,
    type PageMore,
    readErrorCopy,
    stampWaitCopy,
    storedLine,
    unavailableCopy,
} from '../shell/dataset-reads';
import {
    type BoardColumnView,
    boardView,
    columnMoreOf,
    foldedToRead,
    calendarEntries,
    calendarShows,
    calendarRange,
    type CellFormat,
    columnValue,
    daysOf,
    firstRequest,
    galleryCover,
    layoutIcon,
    moveTargets,
    openView,
    phoneCalendarOpening,
    recordRowOf,
    recordView,
    rowCard,
    stepCalendar,
    tableView,
} from '../shell/dataset-view';
import {
    type CellConflictView,
    conflictLines,
    copyName,
    newViewDefinition,
    refusalCopy,
    saveChoices,
    savedByLine,
    unresolvedPeople,
    withFile,
} from '../shell/dataset-writes';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { focusReader, shownStamps, type ViewReadState } from '../sync/view-reader';
import { type Refused, type TableRef, type ViewSource, ViewSourceError } from '../sync/view-source';
import { stampWaitOf } from '../sync/view-stamps';
import { AppSymbol, Banner, Button, Screen, Text, usePullToRefresh } from '../ui';
import { cx } from '../ui/cx';
import { EmptyState } from '../ui/empty-state';

import { ActionMenu } from './action-menu';
import { SaveAsNewBody, ViewConflictBody } from './dataset-conflicts';
import {
    AgendaList,
    BoardLayout,
    CalendarHead,
    type ColumnMore,
    CardList,
    GalleryGrid,
    MonthGrid,
    TableLayout,
    TimeGrid,
} from './dataset-layouts';
import { useDatasetUpload, useKnownPeople, usePeople } from './dataset-pickers';
import { type EditState, type OptionsTab, OptionsSheetBody, RecordSheetBody, ViewsSheetBody } from './dataset-sheets';
import { datasetFormat, useViewReader, useViewSource } from './dataset-source';
import { useOpenLink } from './open-link';
import { useRouteSheet } from './route-sheet';
import { StatusBanners } from './shell-parts';

// One view of a dataset's table (CB-469, CB-451), the `DatasetView` route
// in the Spaces tab, pushed from the dataset's screen (or the dev preview with
// `preview`, which reads the shared fixtures). It reads and writes through a
// `ViewSource` (src/sync/view-source.ts): the contract's routes on the
// workspace, or the fixtures. The view opens in its layout as the phone reads
// it (an unknown one as a list, with its note); the bar's Views switches view,
// Filter and sort opens the options sheet (Filter, Sort, Group, Fields), and ⋯
// has New row, Export CSV (the system's share sheet) and Field settings. Each
// sheet change is a personal draft ("Changed for you"): Save for everyone (a
// `view_conflict` opens the comparison sheet: Keep mine, Take theirs, Save
// mine as a new view), Save as new view, or Reset. A row opens the record
// sheet with every field and its editing, a cell's conflict shown there (a
// board card's Move in an alert); a board card's long-press offers Move to…,
// a sheet of the other columns (the web's Move to; no dragging), which writes
// the group field as a cell edit. A folded column (hidden, or past the first
// page's 20) reads its own first page when focused, and any column its next
// cards by its own cursor (`group`), kept here until the view is read again.
// A calendar reads the days its range shows (Day, Week, Month or Agenda, the
// phone's opening the day or the view's agenda), read again as the person
// moves; a gallery draws each card's cover from the dataset's own files. The
// column in focus, the calendar's range and day, the cards expanded and a
// table read as a list are this screen's state, never a draft. A view the
// phone doesn't read rows of shows "Open this view on the web" with only ⋯ in
// the bar: Views, Filter and sort have nothing to act on there.

const DATA = moduleEntry(MODULE_IDS.data);

type Params = {
    datasetId: string;
    table: string;
    viewId?: string;
    spaceId?: string;
    /** The dev preview: the shared fixtures, in their zone and on their day. */
    preview?: boolean;
    /** The calendar's opening range and day (the preview's shots). */
    mode?: CalendarMode;
    day?: string;
};

export function DatasetViewScreen({ route }: StaticScreenProps<Params>) {
    return useHasWorkspaceScope() ? <DatasetView params={route.params} /> : null;
}

function DatasetView({ params }: { params: Params }) {
    const navigation = useNavigation();
    const preview = params.preview === true;
    const source = useViewSource(preview);
    const { datasetId, table } = params;
    const ref: TableRef = { datasetId, table };
    const { format, today } = datasetFormat(preview);

    const [pickedView, setViewId] = useState<string | null>(params.viewId ?? null);
    /** How far the screen has scrolled, by half screens, in which view: a gallery reads the covers near it. */
    const [scrolled, setScrolled] = useState<{ view: string | null; y: number }>({ view: null, y: 0 });
    // Another view starts at its top until its own scroll says otherwise.
    const scrollY = scrolled.view === pickedView ? scrolled.y : 0;
    const screenHeight = Math.max(1, useWindowDimensions().height);
    /** A board card whose Move to sheet shows. */
    const [moving, setMoving] = useState<string | null>(null);
    const say = useSay();
    const [sheetError, setError] = useState<string | null>(null);
    // View state on the device, never a draft (CB-451).
    const [focusKey, setFocusKey] = useState<string | null | undefined>(undefined);
    const [mode, setMode] = useState<CalendarMode | null>(params.mode ?? null);
    const [day, setDay] = useState(params.day ?? today);
    // The view, its definition and every page read (view-reader.ts): stored first, then reconciled.
    const { reader, state: read } = useViewReader({
        source,
        ref,
        viewId: pickedView,
        request: (effective, layout) => {
            const opening = mode ?? phoneCalendarOpening(effective);
            return firstRequest(effective, layout, layout === 'calendar' ? calendarRange(opening, day) : null);
        },
    });
    // A calendar moved to another range or day reads the days it now shows, the days before
    // staying up until they come (the reader's `reload`; the request reads the mode and day). A
    // view picked anew opens with its own reader instead.
    const span = `${mode ?? ''}/${day}`;
    const spanAt = useRef({ reader, span, view: pickedView });
    useEffect(() => {
        const was = spanAt.current;
        spanAt.current = { reader, span, view: pickedView };
        if (reader !== null && was.reader === reader && was.view === pickedView && was.span !== span) {
            void reader.reload();
        }
    }, [reader, span, pickedView]);
    const { list, definition, page } = read;
    /** The focused column's cards read apart from the first page (the reader's), and their read's state. */
    const { column, columnRead } = read;
    const viewId = read.viewId ?? pickedView;
    const storedWords = storedLine(read, format.timeZone);
    const stored = storedWords === null ? null : say(storedWords);
    // The dataset's stamps being prepared (read again by itself) or refused for lack of disk space:
    // the web's words, by the code and its progress, never the server's text.
    const stamps = stampWaitOf(shownStamps(read));
    const stampLine = stamps === null ? null : say(stampWaitCopy(stamps));
    const preparing = stamps?.state === 'preparing' && read.page === null && read.unavailable === null;
    const error =
        sheetError ??
        (read.page === null && read.unavailable === null && !preparing
            ? stamps?.state === 'no-space' && !read.opening
                ? stampLine
                : sayOrNull(say, readError(read))
            : null);
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
    const [asList, setAsList] = useState(false);
    const [sheet, setSheet] = useState<'views' | 'options' | null>(null);
    const [optionsTab, setOptionsTab] = useState<OptionsTab>('filter');
    const [recordKey, setRecordKey] = useState<string | null>(null);
    /** The record sheet's row as last shown or written, while the view read again may not hold it. */
    const [heldRecord, setHeldRecord] = useState<ViewRow | null>(null);
    const [edit, setEdit] = useState<EditState>({ kind: 'idle' });
    const [cellConflict, setCellConflict] = useState<CellConflictView | null>(null);
    /** Names and files the writes' answers brought, until the next read has them. */
    const [extra, setExtra] = useState<{ users: Record<string, ViewUser>; files: Record<string, ViewFile> }>({
        users: {},
        files: {},
    });
    const [wantPeople, setWantPeople] = useState(false);
    const [viewConflict, setViewConflict] = useState<ViewConflict | null>(null);
    const [saveAsNew, setSaveAsNew] = useState<{ name: string; shared: boolean; error: string | null } | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [exporting, setExporting] = useState(false);
    const [notice, setNotice] = useState<string | null>(null);
    const people = usePeople(source, wantPeople);
    const openLink = useOpenLink();
    const uploads = useDatasetUpload(source, datasetId);

    // Back from New row or the field settings: the view reconciled with what changed.
    const focused = useRef(false);
    useEffect(
        () =>
            navigation.addListener('focus', () => {
                if (reader !== null) {
                    focusReader(reader, focused.current);
                }
                focused.current = true;
            }),
        [navigation, reader],
    );
    // Out of view (another tab, a page pushed over it), the screen stays mounted: a view whose
    // stamps are being prepared isn't read again by itself until it is back.
    useEffect(() => navigation.addListener('blur', () => reader?.pause()), [navigation, reader]);
    /** The definition and the first page again (a draft, a save, a reset): pages read before are stale. */
    const readAgain = () => {
        setError(null);
        void reader?.reload();
    };

    const view = definition === null ? null : (definition.draft?.definition ?? definition.view);
    const shownPage =
        page === null
            ? null
            : {
                  ...page,
                  users: { ...extra.users, ...column?.users, ...page.users },
                  files: { ...extra.files, ...column?.files, ...page.files },
              };
    const opened =
        list === null || view === null || page === null ? null : openView(list, view, page, definition?.skipped);
    const board =
        opened !== null && shownPage !== null && opened.layout === 'board'
            ? boardView(shownPage, opened, format, focusKey, column ?? undefined)
            : null;

    const focusedColumn = board?.swipeable[board.focus];
    /** The focused column's own read: another column's loading or failed read isn't this one's. */
    const columnMore: ColumnMore = columnMoreOf(columnRead, focusedColumn?.key);
    // A folded column in focus reads its own first page: the board's first one sends none of its
    // cards. Again for each first page the reader shows (a read of the view drops the columns' own),
    // once the view's read ends: the reader takes no column read while it opens (`foldedToRead`).
    const toRead = foldedToRead(focusedColumn, column, read.opening);
    const needsColumn = toRead !== null;
    const focusedFolded = toRead?.key;
    useEffect(() => {
        if (needsColumn && focusedFolded !== undefined) {
            void reader?.column(focusedFolded);
        }
    }, [reader, needsColumn, focusedFolded, page]);
    const moreCards = () => {
        if (focusedColumn === undefined || board === null || columnMore === 'loading') {
            return;
        }
        if (board.more !== null) {
            void reader?.column(focusedColumn.key, board.more);
        } else if (focusedColumn.folded && column?.key !== focusedColumn.key) {
            void reader?.column(focusedColumn.key);
        }
    };

    const allRows = [...(page?.rows ?? []), ...(column?.rows ?? [])];
    const recordRow = recordRowOf(recordKey, allRows, heldRecord);
    const personCells =
        recordRow === undefined || opened === null
            ? []
            : [...opened.fields.values()]
                  .filter((f) => f.kind === 'person' || f.kind === 'people')
                  .map((f) => recordRow.values[f.field]);
    const known = useKnownPeople(source, shownPage?.users ?? {}, unresolvedPeople(personCells, shownPage?.users ?? {}));
    const record =
        opened === null || list === null || shownPage === null || recordRow === undefined
            ? null
            : recordView(recordRow, opened, list.rights, { users: known, files: shownPage.files }, format);

    const merge = (written: Pick<RowWritten, 'users' | 'files'>) =>
        setExtra((held) => ({
            users: { ...held.users, ...written.users },
            files: { ...held.files, ...written.files },
        }));
    const refusedAlert = (title: Words, refused: Refused) => Alert.alert(say(title), say(refusalCopy(refused)));

    /** A cell conflict's Take theirs: its row replaces the one held. */
    const pendingTheirs = useRef<() => void>(() => {});

    const draft = async (next: ViewDefinition) => {
        if (viewId === null || definition === null) {
            return;
        }
        const result = await source.saveDraft(
            ref,
            viewId,
            next,
            definition.draft?.baseVersion ?? definition.view.version,
        );
        if (result.outcome === 'refused') {
            refusedAlert(datasets('view.change-not-kept'), result);
        }
        readAgain();
    };

    /** A written row shows at once; then the view again, as a pull: filter, sort and totals are the server's. */
    const afterWrite = (
        row: ViewRow,
        names: { users?: Record<string, ViewUser>; files?: Record<string, ViewFile> },
    ) => {
        if (row.key === recordKey) {
            setHeldRecord(row);
        }
        void reader?.written(row, names);
    };

    const saveCell = async (key: string, field: string, from: unknown, to: WriteCell) => {
        setEdit({ kind: 'saving', field });
        const result = await source.editCell(ref, key, { field, from, to });
        const display = opened?.fields.get(field);
        if (result.outcome === 'saved') {
            setEdit({ kind: 'idle' });
            setCellConflict(null);
            merge(result.written);
            afterWrite(result.written.row, result.written);
            return;
        }
        if (result.outcome === 'conflict') {
            const { conflict } = result;
            merge(conflict);
            const ctx = {
                ...format,
                users: { ...known, ...conflict.users },
                files: { ...shownPage?.files, ...conflict.files },
            };
            const shown: CellConflictView = {
                key,
                field,
                label: display?.label ?? field,
                theirs: display === undefined ? String(conflict.current) : formatCell(conflict.current, display, ctx),
                mine: display === undefined ? String(to) : formatCell(to, display, ctx),
                retry: { from: conflict.current, to },
            };
            setEdit({ kind: 'idle' });
            const takeTheirs = () => {
                setCellConflict(null);
                afterWrite(conflict.row, conflict);
            };
            if (recordKey === key) {
                setCellConflict(shown);
            } else {
                // A board card's Move: no sheet is open, so the system's alert asks.
                const empty = dataspaceViews('edit.empty');
                Alert.alert(
                    say(datasets('view.cell-changed', { field: shown.label })),
                    say(datasets('view.cell-alert', { theirs: shown.theirs || empty, mine: shown.mine || empty })),
                    [
                        { text: say(datasets('view.take-theirs')), style: 'cancel', onPress: takeTheirs },
                        {
                            text: say(dataspaceViews('edit.conflict.keep-mine')),
                            onPress: () => void saveCell(key, field, conflict.current, to),
                        },
                    ],
                );
            }
            pendingTheirs.current = takeTheirs;
            return;
        }
        const message = problemLine(result) ?? say(refusalCopy(result));
        if (recordKey === key) {
            setEdit({ kind: 'refused', field, message });
        } else {
            setEdit({ kind: 'idle' });
            Alert.alert(say(datasets('view.not-saved')), message);
        }
        if (result.code === VIEW_WRITE_CODES.rowGone) {
            void reader?.open();
        }
    };

    const reset = async () => {
        if (viewId !== null) {
            const result = await source.dropDraft(ref, viewId);
            if (result.outcome === 'refused') {
                refusedAlert(datasets('view.not-reset'), result);
            }
            setViewConflict(null);
            readAgain();
        }
    };

    /** Save for everyone (CB-451): the draft at its base, or over theirs after a conflict's Keep mine. */
    const saveView = async (overwrite?: { baseVersion: number }) => {
        const held = definition?.draft;
        if (viewId === null || held === undefined) {
            return;
        }
        setSaving(true);
        setSaveError(null);
        const result = await source.saveView(
            ref,
            viewId,
            held.definition,
            overwrite?.baseVersion ?? held.baseVersion,
            overwrite !== undefined,
        );
        setSaving(false);
        if (result.outcome === 'saved') {
            setViewConflict(null);
            setNotice(
                say(datasets(held.definition.visibility === 'personal' ? 'view.saved-mine' : 'view.saved-everyone')),
            );
            readAgain();
        } else if (result.outcome === 'conflict') {
            setViewConflict(result.conflict);
        } else if (viewConflict !== null) {
            setSaveError(say(refusalCopy(result)));
        } else {
            refusedAlert(datasets('view.not-saved'), result);
        }
    };

    const saveNew = async () => {
        if (saveAsNew === null || view === null || viewId === null) {
            return;
        }
        if (saveAsNew.name.trim() === '') {
            setSaveAsNew({ ...saveAsNew, error: say(datasets('view.needs-name')) });
            return;
        }
        setSaving(true);
        const result = await source.createView(
            ref,
            newViewDefinition(view, saveAsNew.name, saveAsNew.shared ? 'dataset' : 'personal'),
            definition?.draft === undefined ? undefined : viewId,
        );
        setSaving(false);
        if (result.outcome === 'saved') {
            setSaveAsNew(null);
            setViewConflict(null);
            setNotice(say(datasets('view.saved-as', { name: result.saved.view.name })));
            setViewId(result.saved.view.id);
        } else {
            setSaveAsNew({ ...saveAsNew, error: say(refusalCopy(result)) });
        }
    };

    const exportCsv = () => {
        if (viewId === null || view === null || exporting) {
            return;
        }
        setExporting(true);
        void exportAndShare(source, ref, viewId, view.name, say).finally(() => setExporting(false));
    };

    const addFile = async (key: string, field: string, raw: unknown, from: PickSource) => {
        const uploaded = await uploads.upload(from);
        if (uploaded === null) {
            return;
        }
        if (!uploaded.ok) {
            setEdit({ kind: 'refused', field, message: uploaded.message });
            return;
        }
        merge({ users: {}, files: { [uploaded.id]: uploaded.file } });
        await saveCell(key, field, raw, withFile(raw, uploaded.id));
    };

    const rights = list?.rights;
    const canCreate =
        rights !== undefined &&
        rights.write &&
        rights.writtenBy === undefined &&
        list?.table.hasKey === true &&
        !list.table.analytical;
    const choices = view === null || rights === undefined ? null : saveChoices(view, rights);

    // A board card's Move to (the web's): the group field written as a cell edit, from what the card
    // holds, so a change made elsewhere since is a `cell_conflict`, asked in the system's alert.
    const groupField = view?.options.groupField === undefined ? undefined : opened?.fields.get(view.options.groupField);
    const canMove =
        board !== null && groupField !== undefined && rights !== undefined && canEditField(groupField, rights);
    const moveCard = (key: string, to: string | null) => {
        const row = allRows.find((r) => r.key === key);
        if (groupField !== undefined && row !== undefined) {
            void saveCell(
                key,
                groupField.field,
                row.values[groupField.field] ?? null,
                columnValue(to, groupField) as WriteCell,
            );
        }
    };
    const movingCard = moving === null ? undefined : board?.cards.find((card) => card.key === moving);
    const moveFrom = focusedColumn?.key ?? null;
    const moveChoices =
        board === null
            ? []
            : moveTargets(board, moveFrom).flatMap((target) => {
                  const at = board.columns.find((c) => c.key === target.key);
                  return target.checked || at === undefined ? [] : [at];
              });
    useRouteSheet(
        movingCard === undefined || !canMove
            ? null
            : {
                  testID: 'dataset-board-move',
                  title: say(datasets('board.move-title')),
                  subtitle: movingCard.title,
                  tall: moveChoices.length > 5,
                  body: (
                      <MoveColumns
                          choices={moveChoices}
                          none={say(datasets('board.move-none'))}
                          onChoose={(to) => {
                              setMoving(null);
                              moveCard(movingCard.key, to);
                          }}
                      />
                  ),
              },
        () => setMoving(null),
    );

    useNativeBar({
        title: view?.name ?? list?.table.title ?? say(moduleTitleLine(DATA)),
        tone: DATA.tone,
        right:
            list === null
                ? []
                : [
                      ...(read.unavailable !== null
                          ? []
                          : [
                                {
                                    id: 'dataset-views',
                                    label: say(datasets('view.views')),
                                    symbol: 'square.grid.2x2',
                                    icon: 'layout-grid' as const,
                                    iconOnly: true,
                                    onPress: () => setSheet('views'),
                                },
                                {
                                    id: 'dataset-options',
                                    label: say(datasets('view.options')),
                                    symbol: 'line.3.horizontal.decrease',
                                    icon: 'list-filter' as const,
                                    iconOnly: true,
                                    onPress: () => setSheet('options'),
                                },
                            ]),
                      {
                          id: 'dataset-more',
                          label: say(datasets('view.more')),
                          symbol: 'ellipsis',
                          icon: 'ellipsis' as const,
                          iconOnly: true,
                          onPress: () => {},
                          menu: {
                              actions: [
                                  ...(canCreate
                                      ? [{ name: 'new-row', label: say(dataspaceViews('new-row.open')), icon: 'plus' }]
                                      : []),
                                  {
                                      name: 'export',
                                      label: say(
                                          exporting ? datasets('view.exporting') : dataspaceViews('export.open'),
                                      ),
                                      icon: 'square.and.arrow.up',
                                      disabled: exporting || viewId === null,
                                  },
                                  {
                                      name: 'fields',
                                      label: say(datasets('view.field-settings')),
                                      icon: 'slider.horizontal.3',
                                  },
                              ],
                              onAction: (name) => {
                                  if (name === 'new-row' && viewId !== null) {
                                      navigation.dispatch(datasetNewRowAction({ datasetId, table, viewId, preview }));
                                  } else if (name === 'export') {
                                      exportCsv();
                                  } else if (name === 'fields') {
                                      navigation.dispatch(datasetFieldsAction({ datasetId, table, preview }));
                                  }
                              },
                          },
                      },
                  ],
    });

    useRouteSheet(
        sheet === 'views' && list !== null && viewId !== null
            ? {
                  testID: 'dataset-views-sheet',
                  title: list.table.title,
                  body: (
                      <ViewsSheetBody
                          views={list.views}
                          current={viewId}
                          onPick={(id) => {
                              setSheet(null);
                              setViewId(id);
                              setFocusKey(undefined);
                              setMode(null);
                              setExpanded(new Set());
                          }}
                      />
                  ),
              }
            : null,
        () => setSheet(null),
    );
    useRouteSheet(
        sheet === 'options' && opened !== null && list !== null
            ? {
                  testID: 'dataset-options-sheet',
                  title: view?.name ?? say(datasets('view.title')),
                  tall: true,
                  actions:
                      definition?.draft === undefined ? undefined : (
                          <Button
                              label={say(dataspaceViews('draft.reset'))}
                              variant="ghost"
                              onPress={() => void reset()}
                              testID="dataset-options-reset"
                          />
                      ),
                  body: (
                      <OptionsSheetBody
                          opened={opened}
                          fields={list.fields}
                          board={board}
                          tab={optionsTab}
                          onTab={setOptionsTab}
                          onDraft={(next) =>
                              void draft(next).catch((failure: unknown) => setError(say(wordError(failure))))
                          }
                      />
                  ),
              }
            : null,
        () => setSheet(null),
    );
    useRouteSheet(
        record === null || recordRow === undefined || shownPage === null
            ? null
            : {
                  testID: 'dataset-record-sheet',
                  title: record.title,
                  tall: true,
                  body: (
                      <RecordSheetBody
                          record={record}
                          state={edit}
                          conflict={cellConflict?.key === recordRow.key ? cellConflict : null}
                          pickers={{
                              directory: people.people,
                              directoryError: people.error,
                              onNeedPeople: () => setWantPeople(true),
                              known,
                              files: shownPage.files,
                              uploading: uploads.busy,
                              onAddFile: (field, from) => void addFile(recordRow.key, field.field, field.raw, from),
                              timeZone: format.timeZone,
                          }}
                          onEdit={(field, to) => {
                              setCellConflict(null);
                              void saveCell(recordRow.key, field.field, field.raw, to);
                          }}
                          onKeepMine={() => {
                              const c = cellConflict;
                              if (c !== null) {
                                  setCellConflict(null);
                                  void saveCell(c.key, c.field, c.retry.from, c.retry.to);
                              }
                          }}
                          onTakeTheirs={() => pendingTheirs.current()}
                      />
                  ),
              },
        () => {
            setRecordKey(null);
            setHeldRecord(null);
            setCellConflict(null);
            setEdit({ kind: 'idle' });
        },
    );
    useRouteSheet(
        viewConflict === null || list === null || saveAsNew !== null
            ? null
            : {
                  testID: 'dataset-view-conflict-sheet',
                  title: say(datasets('view.changed-by-someone')),
                  tall: true,
                  body: (
                      <ViewConflictBody
                          savedLine={savedByLine(viewConflict.savedBy, viewConflict.users)}
                          lines={conflictLines(viewConflict.diff, list.fields)}
                          canOverwrite={choices?.save !== null}
                          busy={saving}
                          error={saveError}
                          onKeepMine={() => void saveView({ baseVersion: viewConflict.current.version })}
                          onTakeTheirs={() => void reset()}
                          onSaveAsNew={() =>
                              setSaveAsNew({
                                  name: copyName(view?.name ?? say(datasets('view.title')), say),
                                  shared: false,
                                  error: null,
                              })
                          }
                      />
                  ),
              },
        () => {
            setViewConflict(null);
            setSaveError(null);
        },
    );
    useRouteSheet(
        saveAsNew === null
            ? null
            : {
                  testID: 'dataset-save-new-sheet',
                  title: say(dataspaceViews('save-as.title')),
                  body: (
                      <SaveAsNewBody
                          name={saveAsNew.name}
                          onName={(name) => setSaveAsNew({ ...saveAsNew, name, error: null })}
                          shared={saveAsNew.shared}
                          onShared={(shared) => setSaveAsNew({ ...saveAsNew, shared })}
                          canShare={rights?.saveShared === true}
                          busy={saving}
                          error={saveAsNew.error}
                          onSave={() => void saveNew()}
                      />
                  ),
              },
        () => setSaveAsNew(null),
    );

    useEffect(() => {
        if (notice === null) {
            return;
        }
        const timer = setTimeout(() => setNotice(null), 4_000);
        return () => clearTimeout(timer);
    }, [notice]);

    // Pull to refresh reconciles what is shown (the index, then only what changed), every page read kept.
    const refreshControl = usePullToRefresh(async () => {
        setError(null);
        await reader?.open();
    });
    const toggle = (key: string) => {
        const next = new Set(expanded);
        if (!next.delete(key)) {
            next.add(key);
        }
        setExpanded(next);
    };
    const open = (key: string) => {
        setEdit({ kind: 'idle' });
        setCellConflict(null);
        setRecordKey(key);
        setHeldRecord(allRows.find((row) => row.key === key) ?? null);
    };

    return (
        <View testID="dataset-view-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen
                edges={['right', 'bottom', 'left']}
                refreshControl={refreshControl}
                onScrollY={(y) => {
                    // Kept by half screens, so a scroll re-renders the view only as a gallery's
                    // covers near the screen change.
                    const band = Math.max(0, Math.floor(y / (screenHeight / 2))) * (screenHeight / 2);
                    if (band !== scrollY) {
                        setScrolled({ view: pickedView, y: band });
                    }
                }}
                onNearEnd={() => {
                    if (board !== null) {
                        // A board pages one column at a time: the one in focus, by its own cursor.
                        if (board.more !== null && columnMore === 'idle') {
                            moreCards();
                        }
                    } else if (pageMore(read) === 'more') {
                        void reader?.more();
                    }
                }}
            >
                <StatusBanners />
                {error !== null ? (
                    <EmptyState headline={say(datasets('view.didnt-open'))} line={error} testID="dataset-view-error" />
                ) : read.unavailable !== null && list !== null ? (
                    <EmptyState
                        headline={say(unavailableCopy(read.unavailable, view?.layout ?? 'table').headline)}
                        line={say(unavailableCopy(read.unavailable, view?.layout ?? 'table').line)}
                        tile={{ tone: DATA.tone, icon: layoutIcon(view?.layout ?? 'table') }}
                        action={{
                            label: say(OPEN_ON_WEB),
                            variant: 'primary',
                            onPress: () => openLink(datasetWebPath(datasetId)),
                            testID: 'dataset-view-open-web',
                        }}
                        testID="dataset-view-unavailable"
                    />
                ) : preparing ? (
                    <Text
                        variant="subheadline"
                        tone="muted"
                        className="py-8 text-center"
                        accessibilityRole="text"
                        accessibilityLiveRegion="polite"
                        testID="dataset-view-preparing"
                    >
                        {stampLine}
                    </Text>
                ) : opened === null || shownPage === null || list === null || view === null ? (
                    <Text variant="subheadline" tone="muted" className="py-8 text-center">
                        {say(datasets('view.opening'))}
                    </Text>
                ) : (
                    <>
                        {stampLine === null ? null : (
                            <Banner tone="info" testID="dataset-view-stamps">
                                {stampLine}
                            </Banner>
                        )}
                        {stored === null ? null : (
                            <Banner tone="info" testID="dataset-view-stored">
                                {stored}
                            </Banner>
                        )}
                        {opened.notes.map((note) => (
                            <Banner key={note} tone="info" testID="dataset-view-note">
                                {note}
                            </Banner>
                        ))}
                        {notice === null ? null : (
                            <Banner tone="info" testID="dataset-view-notice">
                                {notice}
                            </Banner>
                        )}
                        {definition?.draft === undefined || choices === null ? null : (
                            <View
                                className="flex-row items-center gap-2 rounded-xl bg-accent p-3"
                                testID="dataset-view-draft"
                            >
                                <Text variant="subheadline" className="min-w-0 flex-1">
                                    {say(
                                        choices.save === 'everyone'
                                            ? datasets('view.draft-everyone')
                                            : choices.save === 'mine'
                                              ? datasets('view.draft-mine')
                                              : dataspaceViews('draft.own'),
                                    )}
                                </Text>
                                <Button
                                    label={say(dataspaceViews('draft.reset'))}
                                    variant="ghost"
                                    onPress={() => void reset()}
                                    testID="dataset-view-reset"
                                />
                                <ActionMenu
                                    trigger="press"
                                    label={say(dataspaceViews('draft.save'))}
                                    testID="dataset-view-save"
                                    disabled={saving}
                                    request={{
                                        actions: [
                                            ...(choices.save === null
                                                ? []
                                                : [
                                                      {
                                                          name: 'save',
                                                          label: say(
                                                              dataspaceViews(
                                                                  choices.save === 'everyone'
                                                                      ? 'draft.save-shared'
                                                                      : 'draft.save',
                                                              ),
                                                          ),
                                                          icon: 'checkmark.circle',
                                                      },
                                                  ]),
                                            {
                                                name: 'new',
                                                label: say(dataspaceViews('save-as-new')),
                                                icon: 'plus.square.on.square',
                                            },
                                        ],
                                        onAction: (name) =>
                                            name === 'save'
                                                ? void saveView()
                                                : setSaveAsNew({
                                                      name: copyName(view.name, say),
                                                      shared: false,
                                                      error: null,
                                                  }),
                                    }}
                                >
                                    <View className="min-h-11 flex-row items-center rounded-full bg-primary px-4">
                                        <Text tone="on-primary" weight="semibold">
                                            {say(saving ? datasets('view.saving') : dataspaceViews('draft.save'))}
                                        </Text>
                                    </View>
                                </ActionMenu>
                            </View>
                        )}
                        {opened.layout === 'table' ? (
                            <View className="flex-row justify-end">
                                <Button
                                    label={say(datasets(asList ? 'view.as-table' : 'view.as-list'))}
                                    icon={asList ? 'table' : 'list'}
                                    variant="ghost"
                                    onPress={() => setAsList(!asList)}
                                    testID="dataset-view-as-list"
                                />
                            </View>
                        ) : null}
                        <Layout
                            layout={opened.layout === 'table' && asList ? 'list' : opened.layout}
                            page={shownPage}
                            opened={opened}
                            format={format}
                            board={board}
                            expanded={expanded}
                            onToggle={toggle}
                            onOpen={open}
                            onFocus={setFocusKey}
                            more={columnMore}
                            onMore={moreCards}
                            canMove={canMove}
                            onMoveStart={setMoving}
                            datasetId={datasetId}
                            live={source.live}
                            opening={read.opening}
                            failed={read.error !== null}
                            scrollY={scrollY}
                            calendar={{
                                mode: mode ?? phoneCalendarOpening(view),
                                day,
                                today,
                                onMode: setMode,
                                onDay: (d) => {
                                    setDay(d);
                                    setMode('day');
                                },
                                onStep: (by) => setDay(stepCalendar(mode ?? phoneCalendarOpening(view), day, by)),
                                onToday: () => setDay(today),
                            }}
                        />
                        {opened.layout === 'board' ? null : (
                            <PageFooter
                                rows={shownPage.rows.length}
                                total={shownPage.total}
                                truncated={shownPage.truncated}
                                more={pageMore(read)}
                                onMore={() => void reader?.more()}
                            />
                        )}
                    </>
                )}
            </Screen>
        </View>
    );
}

/** Export CSV (CB-451): the view's file to the share sheet, or why not in the system's alert. */
async function exportAndShare(
    source: ViewSource,
    ref: TableRef,
    viewId: string,
    name: string,
    say: Say,
): Promise<void> {
    try {
        const result = await source.exportCsv(ref, viewId, { name });
        if (result.outcome === 'csv') {
            if ((await shareCsv(result.name, result.text, name)) === 'unavailable') {
                Alert.alert(say(datasets('export.cant-share')), say(datasets('export.no-app')));
            }
        } else if (result.outcome === 'too-large') {
            Alert.alert(
                say(datasets('export.too-many')),
                say(refusalCopy({ code: result.tooLarge.code, body: result.tooLarge })),
            );
        } else {
            Alert.alert(say(datasets('export.not-exported')), say(refusalCopy(result)));
        }
    } catch (failure) {
        console.warn('[datasets] the export was not shared', failure);
        Alert.alert(say(datasets('export.not-exported')), say(datasets('export.not-written')));
    }
}

/** A 400's first problem, which names the value's trouble ("…is not an option of Status."). */
function problemLine(refused: Refused): string | null {
    if (refused.code !== VIEW_WRITE_CODES.invalid) {
        return null;
    }
    const problems = (refused.body as { problems?: unknown } | null)?.problems;
    const first = Array.isArray(problems) ? (problems[0] as { message?: unknown } | undefined) : undefined;
    return typeof first?.message === 'string' ? first.message : null;
}

function wordError(error: unknown): Words {
    return error instanceof ViewSourceError ? readErrorCopy(error) : readErrorCopy(null);
}

const sayOrNull = (say: Say, line: Words | null) => (line === null ? null : say(line));

/** Why the view shows nothing, when nothing is stored either. */
function readError(read: ViewReadState): Words | null {
    return read.opening || read.error === null ? null : readErrorCopy(read.error);
}

function Layout(props: {
    layout: ViewLayout;
    page: ViewRowsPage;
    opened: NonNullable<ReturnType<typeof openView>>;
    format: CellFormat;
    board: ReturnType<typeof boardView> | null;
    expanded: ReadonlySet<string>;
    onToggle: (key: string) => void;
    onOpen: (key: string) => void;
    onFocus: (key: string | null) => void;
    /** The focused board column's next cards. */
    more: ColumnMore;
    onMore: () => void;
    /** Whether a board card may move (the group field is editable here). */
    canMove: boolean;
    /** A board card's long-press chose Move to…: its sheet opens. */
    onMoveStart: (key: string) => void;
    /** The dataset a gallery's covers are files of. */
    datasetId: string;
    /** The workspace's rows and files, not the dev preview's fixtures. */
    live: boolean;
    /** The view is being read (a calendar's days after a move among them). */
    opening: boolean;
    /** The last read failed (offline, say). */
    failed: boolean;
    /** How far the screen has scrolled, by half screens (a gallery reads the covers near it). */
    scrollY: number;
    calendar: {
        mode: CalendarMode;
        day: string;
        today: string;
        onMode: (mode: CalendarMode) => void;
        onDay: (day: string) => void;
        onStep: (by: 1 | -1) => void;
        onToday: () => void;
    };
}) {
    const { page, opened, format } = props;
    const say = useSay();
    const empty = say(datasets('rows.empty'));
    switch (props.layout) {
        case 'table':
            return <TableLayout table={tableView(page, opened, format)} onOpen={props.onOpen} />;
        case 'board': {
            const board = props.board;
            if (board === null) {
                return null;
            }
            return (
                <BoardLayout
                    board={board}
                    expanded={props.expanded}
                    onToggle={props.onToggle}
                    onOpen={props.onOpen}
                    onFocus={props.onFocus}
                    more={props.more}
                    onMore={props.onMore}
                    {...(props.canMove ? { onMove: props.onMoveStart } : {})}
                />
            );
        }
        case 'calendar': {
            const { mode, day, today } = props.calendar;
            const entries = calendarEntries(page, opened, format);
            const range = calendarRange(mode, day);
            // Days the page wasn't read for never show its rows (`calendarShows`): the move's reload
            // runs after this render, so until it answers they say they're being read, and a failed
            // read leaves only its banner.
            const shows = calendarShows(page, range, { opening: props.opening, failed: props.failed });
            return (
                <View className="gap-3" testID="dataset-calendar">
                    <CalendarHead
                        mode={mode}
                        day={day}
                        today={today}
                        onMode={props.calendar.onMode}
                        onStep={props.calendar.onStep}
                        onToday={props.calendar.onToday}
                        onDay={props.calendar.onDay}
                    />
                    {shows === 'unread' ? (
                        <Banner tone="info" testID="dataset-calendar-unread">
                            {say(datasets('calendar.unread'))}
                        </Banner>
                    ) : null}
                    {shows === 'unread' ? null : shows === 'reading' ? (
                        <Text
                            variant="footnote"
                            tone="muted"
                            className="py-6 text-center"
                            testID="dataset-calendar-reading"
                        >
                            {say(datasets('calendar.reading'))}
                        </Text>
                    ) : mode === 'month' ? (
                        <MonthGrid day={day} entries={entries} today={today} onDay={props.calendar.onDay} />
                    ) : mode === 'agenda' ? (
                        <AgendaList
                            day={day}
                            entries={entries}
                            expanded={props.expanded}
                            onToggle={props.onToggle}
                            onOpen={props.onOpen}
                        />
                    ) : (
                        <TimeGrid days={daysOf(range)} entries={entries} today={today} onOpen={props.onOpen} />
                    )}
                </View>
            );
        }
        case 'gallery': {
            const coverField = opened.reading.view.options.cardCover;
            return (
                <GalleryGrid
                    cards={page.rows.map((row) => ({
                        card: rowCard(row, opened, page, format),
                        cover: galleryCover(row, coverField, page.files),
                    }))}
                    datasetId={props.datasetId}
                    live={props.live}
                    scrollY={props.scrollY}
                    onOpen={props.onOpen}
                    empty={empty}
                    testID="dataset-gallery"
                />
            );
        }
        default:
            return (
                <CardList
                    cards={page.rows.map((row) => rowCard(row, opened, page, format))}
                    expanded={props.expanded}
                    onToggle={props.onToggle}
                    onOpen={props.onOpen}
                    empty={empty}
                    testID="dataset-list"
                />
            );
    }
}

/** The Move to sheet's body: every other column, with its count; a tap moves the card there. */
function MoveColumns(props: {
    choices: readonly BoardColumnView[];
    none: string;
    onChoose: (key: string | null) => void;
}) {
    if (props.choices.length === 0) {
        return (
            <Text variant="subheadline" tone="muted" testID="dataset-board-move-none">
                {props.none}
            </Text>
        );
    }
    return (
        <View className="overflow-hidden rounded-xl border border-border" testID="dataset-board-move-columns">
            {props.choices.map((choice, index) => (
                <Pressable
                    key={String(choice.key)}
                    accessibilityRole="button"
                    onPress={() => props.onChoose(choice.key)}
                    testID={`dataset-board-move-${String(choice.key)}`}
                    className={cx(
                        'min-h-11 flex-row items-center gap-3 p-3 active:bg-accent',
                        index > 0 && 'border-t border-border',
                    )}
                >
                    {choice.hidden ? <AppSymbol name="eye-off" size={14} color="muted-foreground" /> : null}
                    <Text numberOfLines={1} className="min-w-0 flex-1">
                        {choice.label}
                    </Text>
                    <Text variant="meta">{choice.count}</Text>
                </Pressable>
            ))}
        </View>
    );
}

/** Under the rows: how many show, and the next page's button (what a scroll near the end reads too). */
function PageFooter(props: {
    rows: number;
    /** The first page's count of every matching row, when the server sent one. */
    total: number | undefined;
    truncated: boolean;
    more: PageMore;
    onMore: () => void;
}) {
    const { more } = props;
    const say = useSay();
    return (
        <View className="items-center gap-2" testID="dataset-view-footer">
            <Text variant="footnote" tone="muted" className="text-center" testID="dataset-view-count">
                {say(footerLine(props.rows, props.truncated, more, props.total))}
            </Text>
            {more === 'more' || more === 'failed' ? (
                <Button
                    label={say(datasets(more === 'failed' ? 'board.try-again' : 'view.load-more'))}

                    variant="ghost"
                    onPress={props.onMore}
                    testID="dataset-view-more"
                />
            ) : null}
        </View>
    );
}
