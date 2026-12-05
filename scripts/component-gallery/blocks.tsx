import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { createReactI18n } from '@socio/i18n/react';
import {
    BarChart,
    Callout,
    ChecksCard,
    DataTable,
    LineChart,
    Notes,
    StatTile,
    StatusPill,
    TextBlock,
    Tiles,
} from '@socio/plugin-ui/blocks';
import {
    bookingsBySpace,
    bookingsChecks,
    cashTile,
    membersByMonth,
    membersTile,
    occupancyTile,
    payoutsByWeek,
    payoutsTile,
    revenueByWeek,
    salesByMonth,
    salesByRegion,
    salesChecks,
    salesSpark,
    salesThisMonth,
    salesTiles,
    truncatedTable,
    westByCategory,
} from '@socio/shared/dashboards/fixtures';
import { COLOR_MODES, THEME_IDS, THEME_LABELS, type ColorMode, type ThemeId } from '@socio/shared/settings/appearance';

import { nativeSelect } from '@/components/form-fields';
import { ThemeProvider } from '@/shell/theme';
import './gallery.css';

// The blocks read their words through i18next, as in the app: en-US, every namespace.
const dictionaries = import.meta.glob<Record<string, unknown>>('../../packages/i18n/locales/en-US/*.json', {
    eager: true,
    import: 'default',
});
const resources = Object.fromEntries(
    Object.entries(dictionaries).map(([path, words]) => [path.replace(/^.*\/(.+)\.json$/, '$1'), words]),
);
createReactI18n({ locale: 'en-US', resources: { 'en-US': resources }, namespaces: Object.keys(resources) });

const NOW = Date.UTC(2026, 11, 2, 15, 0);
const regionColumns = [
    { column: 'orders', label: 'Orders' },
    { column: 'net', label: 'Net sales' },
    { column: 'net', label: 'vs previous year', show: 'change' as const, comparison: 'net:previous_year' },
    { column: 'net', label: 'Share', show: 'share' as const },
];

function Section({ name, children }: { name: string; children: ReactNode }) {
    return (
        <section className="blocks-section" data-blocks={name}>
            <h2>{name}</h2>
            {children}
        </section>
    );
}

/** The sales overview mock: tiles, a stacked bar with last year, a table, checks, text. */
function SalesOverview() {
    return (
        <Section name="Sales overview">
            <div className="blocks-header">
                <StatusPill checks={salesChecks} href="#sales-checks" />
            </div>
            <Tiles
                label="Key figures"
                tiles={[
                    {
                        label: 'Net sales',
                        result: salesTiles,
                        measure: 'net',
                        comparison: 'net:previous_year',
                        comparisonLabel: 'vs previous year',
                        showPrevious: true,
                        highlight: true,
                        spark: { result: salesSpark, measure: 'net' },
                    },
                    {
                        label: 'Orders',
                        result: salesTiles,
                        measure: 'orders',
                        comparison: 'orders:previous_year',
                        comparisonLabel: 'vs previous year',
                        spark: { result: salesSpark, measure: 'net' },
                    },
                    {
                        label: 'Average order',
                        result: salesTiles,
                        measure: 'average',
                        comparison: 'average:previous_year',
                        comparisonLabel: 'vs previous year',
                        spark: { result: salesSpark, measure: 'net' },
                    },
                    {
                        label: 'December so far',
                        result: salesThisMonth,
                        measure: 'net',
                        comparison: 'net:previous_year',
                        comparisonLabel: 'vs Dec 1–2, 2025',
                    },
                ]}
            />
            <BarChart
                title="Net sales by month"
                description="Stacked by channel. Gray bars are the same month last year."
                result={salesByMonth}
                x="month"
                xLabel="Month"
                bucket="month"
                series={[
                    { column: 'online', label: 'Online' },
                    { column: 'in_store', label: 'In store' },
                    { column: 'wholesale', label: 'Wholesale' },
                ]}
                comparison={{ column: 'net:previous_year', label: 'Last year' }}
            />
            <div className="blocks-row blocks-row-21">
                <DataTable
                    title="Sales by region"
                    description="Trailing 12 months. Open a region to see its categories."
                    result={salesByRegion}
                    label={{ column: 'region', label: 'Region' }}
                    detailLabel={{ column: 'category', label: 'Category' }}
                    columns={regionColumns}
                    loadDetail={() => Promise.resolve(westByCategory)}
                    expanded={['West']}
                />
                <ChecksCard
                    id="sales-checks"
                    checks={salesChecks}
                    now={NOW}
                    format={{ kind: 'currency', currency: 'USD' }}
                    gaps={[
                        '212 orders used the ship date because the paid date was missing.',
                        '38 wholesale invoices have no category and count as “Other”.',
                    ]}
                />
            </div>
            <TextBlock
                label="Summary"
                text="Net sales for the last twelve months are {{ tile.kpis.net }}, up {{ tile.kpis.change }} on the year before. The West grew fastest, led by furniture."
                bindings={{ 'tile.kpis.net': '$1,418,240', 'tile.kpis.change': '8.6%' }}
            >
                <Notes
                    text={
                        '- Net sales are charges less refunds, by the date paid.\n- Wholesale invoices count when issued.'
                    }
                />
            </TextBlock>
        </Section>
    );
}

/** The bookings mock: a failing check's callout, an unverified tile, a line against last quarter, 4 stacked series. */
function Bookings() {
    return (
        <Section name="Bookings and payouts">
            <div className="blocks-header">
                <StatusPill checks={bookingsChecks} href="#bookings-checks" />
            </div>
            <Callout
                tone="warning"
                lead="November payouts don’t match charges yet."
                text="Payouts are {{ check.payouts_match.difference }} short of card charges for November. The payouts figure is unverified until they match. [See the check](#bookings-checks)."
                bindings={{ 'check.payouts_match.difference': '$2,310' }}
            />
            <Tiles
                label="Key figures"
                tiles={[
                    {
                        label: 'Payouts received',
                        result: payoutsTile,
                        measure: 'payouts',
                        unverified: { line: 'Left out of totals until “Payouts match charges” passes' },
                    },
                    {
                        label: 'Occupancy',
                        result: occupancyTile,
                        measure: 'occupancy',
                        comparison: 'occupancy:previous_quarter',
                        comparisonLabel: 'vs previous quarter',
                    },
                ]}
            />
            <div className="blocks-row">
                <LineChart
                    title="Booked revenue by week"
                    description="This quarter against the previous quarter, week by week."
                    result={revenueByWeek}
                    x="week"
                    xLabel="Week of"
                    bucket="week"
                    series={[{ column: 'revenue:this_quarter', label: 'This quarter' }]}
                    comparison={{ column: 'revenue:previous_quarter', label: 'Previous quarter' }}
                />
                <BarChart
                    title="Bookings by space"
                    description="Count of bookings per month, stacked by space."
                    result={bookingsBySpace}
                    x="month"
                    xLabel="Month"
                    bucket="month"
                    series={[
                        { column: 'studio_a', label: 'Studio A' },
                        { column: 'studio_b', label: 'Studio B' },
                        { column: 'rooftop', label: 'Rooftop' },
                        { column: 'meeting_rooms', label: 'Meeting rooms' },
                    ]}
                />
            </div>
            <div className="blocks-row blocks-row-12">
                <ChecksCard
                    id="bookings-checks"
                    checks={bookingsChecks}
                    now={NOW}
                    format={{ kind: 'currency', currency: 'USD' }}
                    gaps={['14 bookings had no end time; they count as two hours.']}
                />
                <DataTable
                    title="Payouts by week"
                    description="Settled payouts from the card processor."
                    result={payoutsByWeek}
                    label={{ column: 'week', label: 'Week of', bucket: 'week' }}
                    columns={[
                        { column: 'charges', label: 'Charges' },
                        { column: 'fees', label: 'Fees' },
                        { column: 'refunds', label: 'Refunds' },
                        { column: 'payout', label: 'Payout' },
                    ]}
                />
            </div>
        </Section>
    );
}

/** Every state: tiles, charts and tables loading, failing, empty, cut short; pills and callouts. */
function States() {
    return (
        <Section name="States">
            <div className="blocks-row">
                <BarChart
                    title="New members by month"
                    description="Arrow keys move between months. Escape closes the details."
                    result={membersByMonth}
                    x="month"
                    xLabel="Month"
                    bucket="month"
                    series={[
                        { column: 'monthly', label: 'Monthly plan' },
                        { column: 'annual', label: 'Annual plan' },
                    ]}
                />
                <BarChart
                    title="New members by month"
                    description="Shown as a table"
                    result={membersByMonth}
                    x="month"
                    xLabel="Month"
                    bucket="month"
                    view="table"
                    series={[
                        { column: 'monthly', label: 'Monthly plan' },
                        { column: 'annual', label: 'Annual plan' },
                    ]}
                />
            </div>
            <div className="blocks-pills">
                <StatusPill checks={[{ status: 'pass' }, { status: 'pass' }]} />
                <StatusPill checks={[{ status: 'fail' }, { status: 'fail' }, { status: 'pass' }]} />
                <StatusPill checks={[{ status: 'unknown' }, { status: 'pass' }]} />
            </div>
            <div className="blocks-tiles-4">
                <StatTile
                    label="Net sales"
                    result={salesTiles}
                    measure="net"
                    comparison="net:previous_year"
                    comparisonLabel="vs previous year"
                />
                <StatTile
                    label="Net sales, this month"
                    result={salesThisMonth}
                    measure="net"
                    comparison="net:previous_year"
                    comparisonLabel="vs same days"
                    partialLine="2 of 31 days"
                />
                <StatTile
                    label="Cash on hand"
                    result={cashTile}
                    measure="cash"
                    warning={{ mark: 'Below target', line: 'Target is at least $25,000' }}
                />
                <StatTile label="Payouts" result={payoutsTile} measure="payouts" unverified />
                <StatTile
                    label="Ledger balance"
                    measure="balance"
                    state={{ status: 'no-access', source: 'Ledger', hint: 'Ask a Finance editor for access' }}
                />
                <StatTile
                    label="Refunds"
                    measure="refunds"
                    state={{ status: 'empty', message: 'No refunds in this period' }}
                />
                <StatTile
                    label="Wholesale invoices"
                    measure="invoices"
                    state={{ status: 'error', message: 'The source took longer than 5 s', onRetry: () => undefined }}
                />
                <StatTile
                    label="Members"
                    result={membersTile}
                    measure="members"
                    comparison="members:previous_month"
                    comparisonLabel="vs previous month"
                    checked
                />
                <StatTile label="Bookings" measure="bookings" state={{ status: 'loading' }} />
                <StatTile
                    label="Average refund"
                    result={salesTiles}
                    measure="average"
                    comparison="average:previous_year"
                    comparisonLabel="vs previous year"
                    better="down"
                />
            </div>
            <div className="blocks-stack">
                <Callout
                    tone="info"
                    lead="Figures before March 2025 come from the old system."
                    text="They were imported once and are not checked."
                />
                <Callout
                    tone="warning"
                    lead="November payouts don’t match charges yet."
                    text="The difference is {{ d }}; the payouts figure is unverified until they match."
                    bindings={{ d: '$2,310' }}
                />
                <Callout
                    tone="success"
                    lead="All of November is reconciled."
                    text="Every charge has a payout and the totals agree."
                />
            </div>
            <div className="blocks-row">
                <BarChart
                    title="Loading chart"
                    x="month"
                    xLabel="Month"
                    series={[{ column: 'net', label: 'Net' }]}
                    state={{ status: 'loading' }}
                />
                <LineChart
                    title="Chart that failed"
                    x="month"
                    xLabel="Month"
                    series={[{ column: 'net', label: 'Net' }]}
                    state={{ status: 'error', message: 'The source took longer than 5 s', onRetry: () => undefined }}
                />
            </div>
            <div className="blocks-row">
                <BarChart
                    title="Empty chart"
                    description="Nothing in the period."
                    result={{ ...membersByMonth, rows: [] }}
                    x="month"
                    xLabel="Month"
                    series={[{ column: 'monthly', label: 'Monthly plan' }]}
                />
                <DataTable
                    title="Ledger by account"
                    label={{ column: 'account', label: 'Account' }}
                    columns={[]}
                    state={{ status: 'no-access', source: 'Ledger' }}
                />
            </div>
            <div className="blocks-row">
                <DataTable
                    title="Cut-short table"
                    description="The first rows of a long answer; the total counts every row."
                    result={truncatedTable}
                    label={{ column: 'region', label: 'Region' }}
                    columns={regionColumns.slice(0, 2)}
                />
                <DataTable
                    title="Detail that failed"
                    description="Open Northeast: its detail fails to load."
                    result={truncatedTable}
                    label={{ column: 'region', label: 'Region' }}
                    columns={regionColumns.slice(0, 2)}
                    loadDetail={() => Promise.reject(new Error('Fixture failure'))}
                    expanded={['Northeast']}
                />
            </div>
        </Section>
    );
}

const params = new URLSearchParams(location.search);

function BlocksGallery() {
    const [palette, setPalette] = useState<ThemeId>((params.get('theme') as ThemeId) ?? 'socio');
    const [mode, setMode] = useState<ColorMode>((params.get('mode') as ColorMode) ?? 'light');
    const only = params.get('section');
    return (
        <ThemeProvider appearance={{ signedIn: true, themeId: palette, workspaceThemeId: palette, colorMode: mode }}>
            <main className="blocks-gallery">
                <header className="blocks-toolbar">
                    <h1>Data blocks</h1>
                    <label htmlFor="blocks-palette">Theme</label>
                    <select
                        id="blocks-palette"
                        data-slot="native-select"
                        className={nativeSelect}
                        value={palette}
                        onChange={(event) => setPalette(event.currentTarget.value as ThemeId)}
                    >
                        {THEME_IDS.map((id) => (
                            <option key={id} value={id}>
                                {THEME_LABELS[id]}
                            </option>
                        ))}
                    </select>
                    <label htmlFor="blocks-mode">Color mode</label>
                    <select
                        id="blocks-mode"
                        data-slot="native-select"
                        className={nativeSelect}
                        value={mode}
                        onChange={(event) => setMode(event.currentTarget.value as ColorMode)}
                    >
                        {COLOR_MODES.map((id) => (
                            <option key={id} value={id}>
                                {id}
                            </option>
                        ))}
                    </select>
                </header>
                {(!only || only === 'sales') && <SalesOverview />}
                {(!only || only === 'bookings') && <Bookings />}
                {(!only || only === 'states') && <States />}
            </main>
        </ThemeProvider>
    );
}

createRoot(document.getElementById('root')!).render(<BlocksGallery />);
