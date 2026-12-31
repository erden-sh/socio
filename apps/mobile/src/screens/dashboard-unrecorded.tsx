import { useState } from 'react';
import { View } from 'react-native';

import type { ReadDefinition } from '@socio/shared/dashboards/definition';

import { useSay } from '../i18n/use-t';
import { webDashboards } from '../i18n/words';
import { unrecordedLines } from '../shell/dashboard-unrecorded';
import type { DashboardReadState } from '../sync/dashboard-reader';
import { Banner, Button, Text } from '../ui';

/** The lines shown without asking, as on the web. */
const LINES = 2;

/** Which of the dashboard's metrics aren't recorded each night any more, since when and why, over its figures. */
export function UnrecordedMetrics({
    state,
    definition,
}: {
    state: Pick<DashboardReadState, 'dashboard' | 'run' | 'running' | 'error'>;
    definition: ReadDefinition | null;
}) {
    const say = useSay();
    const [open, setOpen] = useState(false);
    const [head, ...lines] = unrecordedLines(state, definition);
    if (!head) {
        return null;
    }
    const folds = lines.length > LINES;
    return (
        <View className="gap-2" testID="dashboard-unrecorded">
            <Banner tone="info">{say(head)}</Banner>
            {folds && !open
                ? null
                : lines.map((line) => (
                      <Text key={say(line)} variant="footnote" tone="muted">
                          {say(line)}
                      </Text>
                  ))}
            {folds ? (
                <View className="flex-row">
                    <Button
                        variant="secondary"
                        label={say(webDashboards(open ? 'unrecorded.hide' : 'unrecorded.show'))}
                        onPress={() => setOpen(!open)}
                        testID="dashboard-unrecorded-more"
                    />
                </View>
            ) : null}
        </View>
    );
}
