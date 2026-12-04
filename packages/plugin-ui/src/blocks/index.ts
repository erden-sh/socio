/**
 * Data blocks (CB-452): the charts that pages, dashboards and plugin pages
 * draw from a query's result, with the card and states every block shares.
 * A separate entry (`@socio/plugin-ui/blocks`), so a plugin that doesn't
 * draw data doesn't bundle it.
 */
export { BlockCard, BlockState, Mark, BLOCK_NAMESPACES, type BlockStatus, type MarkTone } from './Block';
export { BarChart, LineChart, type ChartBlockProps } from './ChartBlock';
export { DatasetViewChart, chartNumber } from './DatasetViewChart';
export { SeriesSwatch } from './patterns';
export { SeriesChart, type ChartPoint, type TooltipWords } from './SeriesChart';
