import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';

import { useTranslation } from '@socio/i18n/react';
import { DASHBOARD_EDIT_FORM, type DashboardResponse } from '@socio/shared/dashboards/api';
import { DASHBOARD_LIMITS } from '@socio/shared/dashboards/definition';
import { FIRST_RANGE, type AddedBlock, type WrittenDashboard } from '@socio/shared/dashboards/metric-block';
import type { MetricSummary } from '@socio/shared/metrics/api';

import { useErrorText } from '../../i18n/error-text';
import { onDemand } from '../../i18n/on-demand';

import { MetricList } from './MetricList';
import { PickHeader, PickSheet, Refused, type Refusal } from './PickSheet';
import { send } from './send';
import { ShowMetric } from './ShowMetric';

import { Input } from '@/components/ui/input';

const EMPTY: Omit<WrittenDashboard, 'title'> = { schema: 1, sources: {}, layout: { rows: [] }, blocks: {} };

interface StartDashboardProps {
    /** What opened it; nothing while it is closed. */
    opener: HTMLElement | undefined;
    onClose: () => void;
    /** One was made after the person closed this: it is in their list, no more. */
    onLate: () => void;
}

/**
 * Makes a dashboard from a metric: which one, how to show it, and the
 * dashboard's name. It is a draft of the person's own, and opens once it is
 * there, where more can be added.
 */
function WordedStartDashboard({ opener, onClose, onLate }: StartDashboardProps) {
    const { t } = useTranslation(['dashboards.add']);
    // Kept while it closes, to give the focus back.
    const last = useRef(opener);
    if (opener) {
        last.current = opener;
    }
    return (
        <PickSheet open={!!opener} opener={last.current} onClose={onClose} about={t('dashboards.add:start.about')}>
            <Steps open={!!opener} onClose={onClose} onLate={onLate} />
        </PickSheet>
    );
}

function Steps({ open, onClose, onLate }: Omit<StartDashboardProps, 'opener'> & { open: boolean }) {
    const { t } = useTranslation(['dashboards.add']);
    const errorText = useErrorText(['dashboards']);
    const navigate = useNavigate();
    const [picked, setPicked] = useState<{ metric: MetricSummary; version: number }>();
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [refused, setRefused] = useState<Refusal>();
    const title = useRef<HTMLHeadingElement>(null);
    /** Whether the person is still here: one who closed it, or left, isn't taken to what is made after that. */
    const here = useRef(open);
    useEffect(() => {
        here.current = open;
        return () => {
            here.current = false;
        };
    }, [open]);

    const go = (to: typeof picked) => {
        setPicked(to);
        setName(to?.metric.label ?? '');
        setRefused(undefined);
        // The step changed under the person: they go on from its title.
        requestAnimationFrame(() => title.current?.focus());
    };
    // As it is previewed: its name goes in when it is made, so that typing one asks for nothing again.
    const definition: WrittenDashboard = { ...EMPTY, title: picked?.metric.label ?? '' };
    const make = async (block: (definition: WrittenDashboard) => AddedBlock) => {
        const made = block({ ...definition, title: name.trim() || definition.title });
        if (!made.ok) {
            return;
        }
        setBusy(true);
        setRefused(undefined);
        const answered = await send<DashboardResponse>(`/dashboards?${DASHBOARD_EDIT_FORM}`, 'POST', {
            definition: made.definition,
        });
        if (!here.current) {
            if (answered.ok) {
                onLate();
            }
            return;
        }
        setBusy(false);
        if (answered.ok) {
            onClose();
            void navigate(`/dashboards/${encodeURIComponent(answered.data.dashboard.id)}`);
            return;
        }
        const { checks, problems, error } = answered;
        setRefused(
            checks
                ? { checks }
                : problems
                  ? { problems }
                  : { text: errorText(error, t('dashboards.add:start.failed')) },
        );
    };
    return (
        <div className="add-block">
            <PickHeader
                ref={title}
                title={t('dashboards.add:start.title')}
                picked={picked?.metric}
                onBack={() => go(undefined)}
            />
            {/* It stays while a metric is looked at, with what was searched for and read. */}
            <div hidden={!!picked}>
                <MetricList
                    range={FIRST_RANGE}
                    versionOn={() => undefined}
                    live={false}
                    onPick={(metric, version) => go({ metric, version })}
                    onAsk={onClose}
                />
            </div>
            {picked && (
                <ShowMetric
                    key={`${picked.metric.metric} ${picked.version}`}
                    dashboard={{ status: 'draft', definition }}
                    metric={picked.metric}
                    version={picked.version}
                    range={FIRST_RANGE}
                    timeZone="UTC"
                    busy={busy}
                    // No `check`: one metric reads two tables at most, and its definition is a quarter of a dashboard's size.
                    making={
                        <label className="grid gap-1 text-xs text-muted-foreground">
                            {t('dashboards.add:start.name')}
                            <Input
                                className="text-foreground max-[700px]:h-11"
                                maxLength={DASHBOARD_LIMITS.title}
                                value={name}
                                onChange={(event) => setName(event.target.value)}
                            />
                        </label>
                    }
                    refused={refused && <Refused {...refused} fallback={t('dashboards.add:start.failed')} />}
                    onChoose={() => setRefused(undefined)}
                    onAdd={(block) => void make(block)}
                />
            )}
        </div>
    );
}

export const StartDashboard = onDemand(['dashboards.add'], WordedStartDashboard);
