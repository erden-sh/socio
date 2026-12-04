import { parseAppLink } from '@socio/shared/device-sign-in';

import { gettingIn, type Words } from '../i18n/words';

import type { DeviceLinkConfig } from './add-device';

// Add workspace's first screen, the parts with
// no React Native: its words, the workspace link read back, and the view the screen draws. With no
// directory the app can't find a workspace from an email, so the screen only says the
// ways in, in this order, and never lists workspaces:
//
// 1. the invite link an admin sent (src/data/invite.ts opens it);
// 2. the QR code from Socio on a computer: Get the app (a `w` link, the workspace only) or Add a
//    device (a `d` link, src/data/add-device.ts), read by the app's own scanner (CB-566,
//    qr-scan.ts), which opens either as the link from outside would;
// 3. the workspace's address, typed: the address screen.
//
// A `w` link (`https://<link host>/<variant path>/w/<host>`, @socio/shared's `parseAppLink`, the
// workspace only and nothing secret) is taken only for this build's link host and variant. The screen
// checks its host as a typed address and probes it, then opens Confirm with the workspace filled in.

/**
 * Every word the first screen shows: one place, tested (the copy table), as keys of
 * `app.getting-in` (words.ts). "Device", never "phone".
 */
export const FIRST_SCREEN_COPY = {
    title: gettingIn('first.title'),
    lead: gettingIn('first.lead'),
    ways: [
        { id: 'invite', title: gettingIn('first.ways.invite.title'), detail: gettingIn('first.ways.invite.detail') },
        { id: 'qr', title: gettingIn('first.ways.qr.title'), detail: gettingIn('first.ways.qr.detail') },
        {
            id: 'address',
            title: gettingIn('first.ways.address.title'),
            detail: gettingIn('first.ways.address.detail'),
        },
    ],
    /** While a workspace link's host is checked and probed. */
    checking: gettingIn('first.checking'),
    /** Anything the probe didn't word (it threw). */
    failure: gettingIn('first.failure'),
    /** Test builds' button to Diagnostics. */
    diagnostics: gettingIn('first.diagnostics'),
} as const;

/** What a screen reader says for a way that isn't a button: its title, then its line. */
export const wayLabel = (way: { readonly title: Words; readonly detail: Words }) =>
    gettingIn('first.ways.label', { title: way.title, detail: way.detail });

export type FirstScreenWayId = (typeof FIRST_SCREEN_COPY.ways)[number]['id'];

/** The address screen's words (the typed address, reached from the first screen's third way). */
export const ADDRESS_COPY = {
    title: gettingIn('address.title'),
    lead: gettingIn('address.lead'),
    label: gettingIn('address.label'),
    placeholder: gettingIn('address.placeholder'),
    failure: FIRST_SCREEN_COPY.failure,
} as const;

/** A Get the app link read back: the workspace's host only (`URL.host`, a port kept). */
export interface WorkspaceLink {
    readonly host: string;
}

/**
 * The Get the app link in `url`, or null when it isn't this build's: another link host, another
 * variant's path, another kind, a query or any fragment (a `w` link carries none).
 */
export function readWorkspaceLink(url: string, config: DeviceLinkConfig): WorkspaceLink | null {
    const link = parseAppLink(url, config.linkHost);
    if (link === null || link.kind !== 'w' || link.variant !== config.variant) {
        return null;
    }
    return { host: link.host };
}

/** Where a workspace link stands on the first screen: being checked, or refused with its line. */
export type LinkState =
    | { readonly step: 'checking'; readonly host: string }
    | { readonly step: 'refused'; readonly host: string; readonly line: Words; readonly detail: string | null };

export interface FirstScreenInput {
    /** Adding another workspace: one is on the device to go back to (Cancel). */
    readonly adding: boolean;
    /** A development or preview build (Diagnostics, and the probe's details under a refusal). */
    readonly testBuild: boolean;
    readonly link: LinkState | null;
}

export interface FirstScreenWay {
    readonly id: FirstScreenWayId;
    readonly title: Words;
    readonly detail: Words;
    /** The QR code (the scanner) and the address are buttons: the invite happens outside the app. */
    readonly pressable: boolean;
    readonly testID: string;
}

export interface FirstScreenView {
    readonly title: Words;
    readonly lead: Words;
    readonly ways: readonly FirstScreenWay[];
    /** A workspace link's host (always shown through WorkspaceHost) with what is happening to it. */
    readonly link: {
        readonly host: string;
        readonly busy: boolean;
        readonly line: Words;
        readonly detail: string | null;
    } | null;
    readonly cancel: boolean;
    readonly diagnostics: boolean;
}

/** What the first screen draws. Never a list of workspaces: there is none to show. */
export function firstScreenView({ adding, testBuild, link }: FirstScreenInput): FirstScreenView {
    return {
        title: FIRST_SCREEN_COPY.title,
        lead: FIRST_SCREEN_COPY.lead,
        ways: FIRST_SCREEN_COPY.ways.map((way) => ({
            ...way,
            pressable: way.id !== 'invite',
            testID: `first-screen-${way.id}`,
        })),
        link:
            link === null
                ? null
                : link.step === 'checking'
                  ? { host: link.host, busy: true, line: FIRST_SCREEN_COPY.checking, detail: null }
                  : { host: link.host, busy: false, line: link.line, detail: testBuild ? link.detail : null },
        cancel: adding,
        diagnostics: testBuild,
    };
}
