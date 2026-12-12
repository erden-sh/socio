import { describe, expect, it } from 'vitest';

import { MODEL_PICKER_RUNNING_HINT, MODEL_SHEET_TITLE } from '../../src/chat/model-picker';
import {
    canEditSocio,
    OPEN_SOCIO_PAGE,
    SOCIO_SETTINGS_ON_WEB,
    socioMenu,
    socioSettingsHref,
} from '../../src/chat/socio-menu';
import { newChatWithLabel } from '../../src/shell/first-run';
import { MENU_SYMBOLS, nativeMenuItems } from '../../src/shell/native-menu';
import { en } from '../helpers/words';

// The socio's menu in a private chat's bar (a TestFlight ask): what it offers, in which order, and to whom,
// by the web's rules (DotHome and the sidebar's DotMenu).

const SEBAS = { name: 'Sebas', archived: false, editable: false };

const names = (actions: ReturnType<typeof socioMenu>) => actions.map((action) => action.name);

describe("the socio's menu", () => {
    it('offers New chat with the socio, its page and Model to anyone who uses it', () => {
        const actions = socioMenu({ socio: SEBAS, local: false, running: false });
        expect(names(actions)).toEqual(['new-chat', 'open-socio', 'model']);
        expect(actions.map((action) => en(action.label))).toEqual(['New chat with Sebas', 'Open socio page', 'Model']);
        expect(actions[0]!.label).toEqual(newChatWithLabel('Sebas'));
        expect(actions[0]!.label.key).toBe('shell.home:new-chat-with');
        expect(actions[1]!.label).toEqual(OPEN_SOCIO_PAGE);
        expect(actions[2]!.label).toEqual(MODEL_SHEET_TITLE);
        expect(actions.some((action) => action.disabled === true)).toBe(false);
    });

    it("adds the socio's settings, on the web, for its owner or an admin", () => {
        const actions = socioMenu({ socio: { ...SEBAS, editable: true }, local: false, running: false });
        expect(names(actions)).toEqual(['new-chat', 'open-socio', 'model', 'socio-settings']);
        expect(actions[3]!.label).toEqual(SOCIO_SETTINGS_ON_WEB);
        expect(en(SOCIO_SETTINGS_ON_WEB)).toBe('Socio settings (opens in your browser)');
        expect(socioSettingsHref('dot 1/a')).toBe('/dots/dot%201%2Fa');
    });

    it('dims Model while a reply is still being written, as the web disables its picker', () => {
        const actions = socioMenu({ socio: SEBAS, local: false, running: true });
        expect(actions.find((action) => action.name === 'model')).toEqual({
            name: 'model',
            label: MODEL_PICKER_RUNNING_HINT,
            disabled: true,
        });
        // The rest stay choosable while it runs.
        expect(actions.filter((action) => action.disabled === true).map((action) => action.name)).toEqual(['model']);
    });

    it('has no Model on a new chat not created yet, which has no model to choose', () => {
        expect(names(socioMenu({ socio: SEBAS, local: true, running: false }))).toEqual(['new-chat', 'open-socio']);
        expect(names(socioMenu({ socio: null, local: true, running: false }))).toEqual([]);
    });

    it('takes no new chat and no settings for an archived socio, but still opens its page', () => {
        const archived = { name: 'Sebas', archived: true, editable: true };
        expect(names(socioMenu({ socio: archived, local: false, running: false }))).toEqual(['open-socio', 'model']);
    });

    it('offers only Model while the phone doesn’t know the socio yet', () => {
        expect(names(socioMenu({ socio: null, local: false, running: false }))).toEqual(['model']);
    });

    it('draws each item with an SF Symbol on iOS and none on Android', () => {
        const actions = socioMenu({ socio: { ...SEBAS, editable: true }, local: false, running: true }).map(
            (action) => ({ ...action, label: en(action.label) }),
        );
        const ios = nativeMenuItems(actions, 'ios');
        expect(ios.map((item) => item.image)).toEqual([
            MENU_SYMBOLS['new-chat'],
            MENU_SYMBOLS['open-socio'],
            MENU_SYMBOLS.model,
            MENU_SYMBOLS['socio-settings'],
        ]);
        expect(ios[2]!.attributes).toEqual({ disabled: true });
        expect(nativeMenuItems(actions, 'android').every((item) => item.image === undefined)).toBe(true);
    });
});

describe('who may change a socio’s settings (the web’s `admin || mine`)', () => {
    it('is an admin, or the socio’s owner', () => {
        expect(canEditSocio({ admin: true, ownerId: null, userId: 'u1' })).toBe(true);
        expect(canEditSocio({ admin: false, ownerId: 'u1', userId: 'u1' })).toBe(true);
        expect(canEditSocio({ admin: false, ownerId: 'u2', userId: 'u1' })).toBe(false);
        // A company socio (no owner) is the admins' alone.
        expect(canEditSocio({ admin: false, ownerId: null, userId: 'u1' })).toBe(false);
        expect(canEditSocio({ admin: false, ownerId: undefined, userId: undefined })).toBe(false);
        expect(canEditSocio({ admin: false, ownerId: '', userId: '' })).toBe(false);
    });
});
