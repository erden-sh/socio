import { useShell } from '../../shell/shell-context';
import { usePeopleNames } from '../dataspace/views/people';

/** Whom to ask to change a dashboard, by name: its owner, `owner`; nobody for them, nor where they have left or have no name here. */
export function useAskWho(owner: string | undefined): string | undefined {
    const person = useShell().workspace.user.id;
    const asked = owner === person ? undefined : owner;
    const found = usePeopleNames(asked ? [asked] : [], {})[asked ?? ''];
    return found?.active ? found.name : undefined;
}
