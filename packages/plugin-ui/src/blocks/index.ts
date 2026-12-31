/**
 * Data blocks (CB-452): the charts, tiles, tables, checks and text that
 * pages, dashboards and plugin pages draw from a query's result. A separate
 * entry (`@socio/plugin-ui/blocks`), so a plugin that doesn't draw data
 * doesn't bundle it.
 */
export { BlockCard, BlockState, Mark, BLOCK_NAMESPACES, type BlockStatus, type MarkTone } from './Block';
export { BarChart, LineChart, type ChartBlockProps } from './ChartBlock';
export { ChecksCard, StatusPill } from './Checks';
export { DataTable, type DataTableProps, type TableColumn } from './DataTable';
export {
    Dashboard,
    queryHostRunner,
    type DashboardDetailRequest,
    type DashboardProps,
    type DashboardRunner,
} from './Dashboard';
export {
    DashboardBlocks,
    useVersusWords,
    xOf,
    type BlockErrorText,
    type DashboardAnswer,
    type DashboardBlocksProps,
    type ExplainAsked,
} from './DashboardBlocks';
export { tableRowKey } from '@socio/shared/dashboards/blocks';
export { DatasetViewChart, chartNumber } from './DatasetViewChart';
export { KindOfMoney } from './KindOfMoney';
export { RecordedZone, useNoteWords } from './Recorded';
export { SeriesSwatch } from './patterns';
export { SeriesChart, type ChartPoint, type TooltipWords } from './SeriesChart';
export { Callout, Notes, TextBlock, BlockMarkdown, type Bindings } from './Text';
export { StatTile, Tiles, type TileProps } from './Tiles';
export { useRangeWords } from './range-words';
export { useEarlierFigure, useNewerFigure, useRecountWords } from './recount-words';
export { useAskedFigure } from './use-asked-figure';
