// What the Factory app does with a link the QR scanner read. Only a Get the app link (a workspace's address) leads
// into this app's sign-in, so only that is taken; any other code (Add a device, an invite) is for Socio's own app, and
// the person is told so instead of the scanner closing on nothing. No React Native here, so it runs under Node.

export const NOT_FOR_FACTORY = {
    title: 'That code isn’t for Factory',
    message: 'Scan the Get the app code that Socio shows on a computer, or type your workspace’s address.',
} as const;

export interface ScannedLinkDeps {
    /** Holds a workspace link for the first screen; false when `url` isn't one (workspaceLinks.receive). */
    readonly receive: (url: string) => boolean;
    /** Tells the person the code isn't one this app takes. */
    readonly notice: (title: string, message: string) => void;
}

/** The scanner's opener: a workspace link goes to the first screen, anything else says it isn't for this app. */
export function scannedLinkOpener({ receive, notice }: ScannedLinkDeps): (url: string) => void {
    return (url) => {
        if (!receive(url)) {
            notice(NOT_FOR_FACTORY.title, NOT_FOR_FACTORY.message);
        }
    };
}
