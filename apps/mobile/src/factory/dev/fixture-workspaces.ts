import type { WorkspacesData } from '../workspaces-view';

// The Workspaces sheet's fixtures (board U1), for the fixture build, which opens no workspace: three workspaces,
// the first open, one with unread and one with an item waiting to send. Development builds only: workspaces-sheet.tsx
// loads it behind __DEV__ and EXPO_PUBLIC_FACTORY_FIXTURE=1, as app.tsx loads the fixture broker.

export function fixtureWorkspaces(): WorkspacesData {
    return {
        openName: 'Ingenio',
        signedIn: 'Signed in as Ada L. · Member',
        rows: [
            {
                id: 'w-ingenio',
                name: 'Ingenio',
                host: 'ingenio.example.com',
                logoPath: null,
                account: 'ada@example.com',
                unreadLabel: null,
                open: true,
                label: 'Ingenio, ingenio.example.com, ada@example.com, Open',
                testID: 'workspaces-ingenio.example.com',
            },
            {
                id: 'w-acme',
                name: 'Acme Labs',
                host: 'acme.example.com',
                logoPath: null,
                account: 'ada.l@acme.example',
                unreadLabel: '4',
                open: false,
                label: 'Acme Labs, acme.example.com, ada.l@acme.example',
                testID: 'workspaces-acme.example.com',
            },
            {
                id: 'w-northwind',
                name: 'Northwind',
                host: 'northwind.example.com',
                logoPath: null,
                account: 'ada@example.com · Waiting to send',
                unreadLabel: null,
                open: false,
                label: 'Northwind, northwind.example.com, ada@example.com · Waiting to send',
                testID: 'workspaces-northwind.example.com',
            },
        ],
    };
}
