import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import { createReactI18n } from '@socio/i18n/react';
import { BarChart, LineChart } from '@socio/plugin-ui/blocks';
import { bookingsBySpace, membersByMonth, revenueByWeek, salesByMonth } from '@socio/shared/dashboards/fixtures';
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

function Section({ name, children }: { name: string; children: ReactNode }) {
    return (
        <section className="blocks-section" data-blocks={name}>
            <h2>{name}</h2>
            {children}
        </section>
    );
}

/** The sales overview mock's chart: a stacked bar with last year. */
function SalesOverview() {
    return (
        <Section name="Sales overview">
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
        </Section>
    );
}

/** The bookings mock's charts: a line against the previous quarter, a stacked bar of four series. */
function Bookings() {
    return (
        <Section name="Bookings and payouts">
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
        </Section>
    );
}

/** A chart's states: keyboard, the table view, loading, failing, empty. */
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
