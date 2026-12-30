import { useNavigation } from '@react-navigation/native';
import { View } from 'react-native';

import type { ErdenProjectSummary } from '@socio/shared/erden/api';
import { MODULE_IDS } from '@socio/shared/modules';

import { useSay } from '../i18n/use-t';
import { erden, erdenPhone } from '../i18n/words';
import { useHasWorkspaceScope } from '../live';
import { useNativeBar } from '../navigation/native-bar';
import { erdenProjectAction } from '../navigation/tabs';
import { projectRow } from '../shell/erden';
import { moduleEntry, moduleTitleLine } from '../shell/modules';
import { AppSymbol, GroupedCard, Screen, Text, usePullToRefresh } from '../ui';
import { EmptyState } from '../ui/empty-state';

import { CopyLine, together, useErdenCopy, WithErden } from './erden-parts';
import { MODULE_ICONS } from './module-icons';
import { ListRow, PageIntro, Section, StatusBanners, useRememberScreen } from './shell-parts';

// The Erden projects, the `Erden` route at the web's `/erden`, from More while the workspace has the
// `erden-projects` flag: what the workspace's words mean, written down. The list on the phone shows
// at once, under a line that says when it was read; archived projects follow under their heading. A
// tap opens a project. To read only: projects are made, changed and archived on the web.

const MODULE = moduleEntry(MODULE_IDS.erden);

export function ErdenScreen() {
    return useHasWorkspaceScope() ? (
        <WithErden route="Erden">
            <Projects />
        </WithErden>
    ) : null;
}

function Projects() {
    const say = useSay();
    const navigation = useNavigation();
    useRememberScreen('Erden');
    useNativeBar({ title: say(moduleTitleLine(MODULE)), tone: MODULE.tone });
    const current = useErdenCopy('list', (copies) => copies.list());
    const archived = useErdenCopy('archived', (copies) => copies.list(true));
    const both = together(current, archived);
    const refreshControl = usePullToRefresh(both.again);
    const tile = { tone: MODULE.tone, icon: MODULE_ICONS[MODULE.icon] };
    const rows = (projects: readonly ErdenProjectSummary[]) =>
        projects.map((project, index) => {
            const row = projectRow(say, project);
            return (
                <ListRow
                    key={row.id}
                    first={index === 0}
                    testID={`erden-project-${row.id}`}
                    title={row.name}
                    titleLines={2}
                    subtitle={row.line}
                    subtitleLines={2}
                    trailing={<AppSymbol name="chevron-right" color="muted-foreground" />}
                    accessibilityLabel={`${row.name}, ${row.line}`}
                    onPress={() => navigation.dispatch(erdenProjectAction(row.id))}
                />
            );
        });
    return (
        <View testID="erden-screen" className="flex-1 bg-screen" collapsable={false}>
            <Screen edges={['right', 'bottom', 'left']} grouped refreshControl={refreshControl}>
                <StatusBanners />
                <PageIntro subtitle={say(erden('subtitle'))} subtitleLines={0} tile={tile} testID="erden-heading" />
                <CopyLine copy={both} failed="list.failed" testID="erden" />
                {both.value === null && !both.failed && !both.gone ? (
                    <Text tone="muted" testID="erden-loading">
                        {say(erdenPhone('list.loading'))}
                    </Text>
                ) : null}
                {current.value?.length === 0 ? (
                    <EmptyState
                        headline={say(erden('empty.title'))}
                        line={say(erden('empty.line'))}
                        tile={tile}
                        testID="erden-empty"
                    />
                ) : null}
                {current.value !== null && current.value.length > 0 ? (
                    <GroupedCard testID="erden-current">{rows(current.value)}</GroupedCard>
                ) : null}
                {archived.value !== null && archived.value.length > 0 ? (
                    <Section title={say(erden('list.archived'))} testID="erden-archived">
                        {rows(archived.value)}
                    </Section>
                ) : null}
            </Screen>
        </View>
    );
}
