// Where a task chat's goal chip goes (board S2): the goal's page in the Projects tab (iOS), over the
// projects list. A plain NAVIGATE action, so it reads without React Navigation (and its tests use the
// real routers).
//
// - `pop: true`: back to the root's Home under a root-level chat, never a second Home pushed over it
//   (React Navigation 7 pushes a new route unless told to pop to the one there).
// - The Projects tab's stack is given whole, [ProjectsRoot, ProjectsGoal]: Back from the goal is the
//   list, even when the tab was left on another project's or goal's page.

export interface GoalRouteAction {
    readonly type: 'NAVIGATE';
    readonly payload: {
        readonly name: 'Home';
        readonly params: {
            readonly screen: 'Projects';
            readonly params: {
                readonly state: {
                    readonly index: 1;
                    readonly routes: readonly [
                        { readonly name: 'ProjectsRoot' },
                        {
                            readonly name: 'ProjectsGoal';
                            readonly params: { readonly project: string; readonly goal: string };
                        },
                    ];
                };
            };
        };
        readonly pop: true;
    };
}

export function goalRoute(project: string, goal: string): GoalRouteAction {
    return {
        type: 'NAVIGATE',
        payload: {
            name: 'Home',
            params: {
                screen: 'Projects',
                params: {
                    state: {
                        index: 1,
                        routes: [{ name: 'ProjectsRoot' }, { name: 'ProjectsGoal', params: { project, goal } }],
                    },
                },
            },
            pop: true,
        },
    };
}
