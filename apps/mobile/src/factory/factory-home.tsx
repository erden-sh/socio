import { useState } from 'react';

import { SegmentedControl } from '../ui';

import { WaitingScreen } from './waiting-screen';
import { WorkScreen } from './work-screen';

// The Factory app's first screen: one stack page with a switch over its sections (Waiting on you,
// Work; Chat and Accounts follow). Each section is a scrolling Screen that draws the switch first.

type Section = 'waiting' | 'work';

const OPTIONS = [
    { value: 'waiting', label: 'Waiting' },
    { value: 'work', label: 'Work' },
] as const;

export function FactoryHome() {
    const [section, setSection] = useState<Section>('waiting');
    const header = (
        <SegmentedControl
            options={OPTIONS}
            selected={section}
            onSelect={setSection}
            accessibilityLabel="Section"
            testID="factory-section"
        />
    );
    return section === 'waiting' ? <WaitingScreen header={header} /> : <WorkScreen header={header} />;
}
