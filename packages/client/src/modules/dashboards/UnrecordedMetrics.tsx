import { useId, useState } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { ShownRun } from '@socio/shared/dashboards/kept';
import { unrecordedNote, type unrecordedOf, type UnrecordedReason } from '@socio/shared/dashboards/unrecorded';

import { Button } from '@/components/ui/button';

/** The lines shown without asking: more would push the figures down for people who see them every day. */
const LINES = 2;

/**
 * Which of a dashboard's metrics aren't recorded each night any more, since when
 * and why. The figures beside it are read as they are now, so it says first that
 * they are up to date, where they are (`unrecordedNote`). `run`: what the page shows; none
 * while any of it is from before a refresh, which the page's header says.
 */
export function UnrecordedMetrics({
    unrecorded,
    run,
}: {
    unrecorded: ReturnType<typeof unrecordedOf>;
    run: ShownRun | undefined;
}) {
    const { t } = useTranslation(['dashboards']);
    const [open, setOpen] = useState(false);
    const list = useId();
    const { count, read, lines } = unrecordedNote(unrecorded, run);
    const [first] = lines;
    if (!first) {
        return null;
    }
    const said = (reason: UnrecordedReason) => t(`dashboards:unrecorded.why.${reason}`);
    const box = 'mb-4 rounded-md border bg-muted/50 px-3 py-2 text-sm';
    if (count === 1) {
        const values = { metric: first.metrics[0]!, day: first.day };
        const reason = first.reason && said(first.reason);
        return (
            <p data-slot="dashboard-unrecorded" className={box}>
                {read
                    ? reason
                        ? t('dashboards:unrecorded.one.read-why', { ...values, reason })
                        : t('dashboards:unrecorded.one.read', values)
                    : reason
                      ? t('dashboards:unrecorded.one.stopped-why', { ...values, reason })
                      : t('dashboards:unrecorded.one.stopped', values)}
            </p>
        );
    }
    const folds = lines.length > LINES;
    return (
        <div data-slot="dashboard-unrecorded" className={box}>
            <p>
                {read
                    ? t('dashboards:unrecorded.several.read', { count })
                    : t('dashboards:unrecorded.several.stopped', { count })}{' '}
                {folds && (
                    <Button
                        variant="link"
                        className="h-auto p-0"
                        aria-expanded={open}
                        aria-controls={list}
                        onClick={() => setOpen(!open)}
                    >
                        {open ? t('dashboards:unrecorded.hide') : t('dashboards:unrecorded.show')}
                    </Button>
                )}
            </p>
            <ul id={list} hidden={folds && !open} className="mt-1 list-disc space-y-1 pl-5">
                {lines.map(({ reason, ...values }) => (
                    <li key={`${values.day} ${reason ?? ''}`}>
                        {reason
                            ? t('dashboards:unrecorded.line-why', { ...values, reason: said(reason) })
                            : t('dashboards:unrecorded.line', values)}
                    </li>
                ))}
            </ul>
        </div>
    );
}
