import type { ProjectsAnswer } from '../net/factory/projects';
import type { ResourceState } from '../net/factory/resource';
import type { BrokerConnection } from '../net/factory/waiting';

import { useFactoryResource } from './use-resource';

export type ProjectsState = ResourceState<ProjectsAnswer>;

/** Projects and their goals, read while shown, every minute and on `projects-changed` (`available: false` until the route lands). */
export function useProjects(connection: BrokerConnection | null) {
    return useFactoryResource(connection, 'projects');
}
