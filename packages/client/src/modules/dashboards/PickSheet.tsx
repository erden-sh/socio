import { ChevronLeft } from 'lucide-react';
import type { ReactNode, Ref } from 'react';

import { useTranslation } from '@socio/i18n/react';
import type { DashboardCheckResult } from '@socio/shared/dashboards/evaluate';
import type { SpecProblem } from '@socio/shared/dataset-query/spec';
import type { MetricSummary } from '@socio/shared/metrics/api';

import { FailingChecks } from './FailingChecks';
import { Problems } from './ShowMetric';
import './add-block.css';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useIsMobile } from '@/hooks/use-mobile';

// What picking a metric looks like, whether for a dashboard that is there or a new one.

/** Beside the page on a wide screen, over it on a narrow one. */
export function PickSheet({
    open,
    onClose,
    about,
    opener,
    children,
}: {
    open: boolean;
    onClose: () => void;
    /** For screen readers: what this is for. */
    about: string;
    /** What opened it, which has the focus again once it closes. */
    opener: HTMLElement | null | undefined;
    children: ReactNode;
}) {
    const narrow = useIsMobile();
    return (
        <Sheet open={open} onOpenChange={(is) => !is && onClose()}>
            <SheetContent
                side={narrow ? 'bottom' : 'right'}
                data-slot="add-block"
                className={
                    narrow
                        ? 'h-[94dvh] gap-0 overflow-y-auto rounded-t-2xl p-0 outline-none'
                        : 'w-full gap-0 overflow-y-auto p-0 outline-none sm:max-w-md'
                }
                // The panel, not its close button: a screen reader starts at the title.
                onOpenAutoFocus={(event) => {
                    event.preventDefault();
                    (event.currentTarget as HTMLElement).focus();
                }}
                onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    // Unless the page moved the focus meanwhile, to a block just added.
                    if (!document.activeElement || document.activeElement === document.body) {
                        opener?.focus();
                    }
                }}
            >
                <SheetDescription className="sr-only">{about}</SheetDescription>
                {children}
            </SheetContent>
        </Sheet>
    );
}

/** The title of a step: `title` over the list, then the metric picked, with the way back. */
export function PickHeader({
    ref,
    title,
    picked,
    onBack,
}: {
    ref: Ref<HTMLHeadingElement>;
    title: string;
    picked: MetricSummary | undefined;
    onBack: () => void;
}) {
    const { t } = useTranslation(['dashboards.add', 'dashboards']);
    const basis = picked?.unit.unit === 'money' ? picked.unit.basis : undefined;
    return (
        <SheetHeader className="-mt-1 min-h-9 flex-row items-center gap-1 p-0 pr-10">
            {picked && (
                <Button
                    variant="ghost"
                    size="icon"
                    className="-my-1 -ml-2 shrink-0 max-[700px]:size-11"
                    aria-label={t('dashboards.add:back')}
                    onClick={onBack}
                >
                    <ChevronLeft />
                </Button>
            )}
            <SheetTitle
                ref={ref}
                tabIndex={-1}
                className="flex min-w-0 flex-wrap items-center gap-2 text-lg outline-none"
            >
                {picked ? picked.label : title}
                {basis && <Badge variant="secondary">{t(`dashboards:explain.basis.${basis}`)}</Badge>}
            </SheetTitle>
        </SheetHeader>
    );
}

/** What a save answered instead of saving. */
export interface Refusal {
    checks?: DashboardCheckResult[];
    problems?: SpecProblem[];
    text?: string;
}
export const Refused = ({ checks, problems, text, fallback }: Refusal & { fallback: string }) => (
    <div role="alert" className="text-sm">
        {checks ? (
            <FailingChecks action="save" checks={checks} />
        ) : problems ? (
            <>
                <p>{fallback}</p>
                <Problems problems={problems} />
            </>
        ) : (
            <p>{text}</p>
        )}
    </div>
);
