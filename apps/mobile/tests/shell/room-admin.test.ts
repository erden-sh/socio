import { describe, expect, it } from 'vitest';

import type { RoomMemberView, RoomView } from '@socio/shared/rooms/rooms';

import {
    leavePlan,
    leaveQuestion,
    memberActions,
    roomAbilities,
    roomAdminNotice,
    socioActions,
} from '../../src/shell/room-admin';
import { en } from '../helpers/words';

// A room's administration on the phone by the web's Members panel rules: who
// sees which control, Leave's three questions, and every outcome in words.

const member = (userId: string, over: Partial<RoomMemberView> = {}): RoomMemberView => ({
    userId,
    name: userId,
    role: 'member',
    status: 'active',
    invitedBy: null,
    invitedAt: 0,
    inviteExpiresAt: null,
    acceptedAt: 0,
    ...over,
});

const room = (over: Partial<RoomView> = {}): RoomView =>
    ({
        id: 'room-1',
        title: 'Launch',
        dotId: 'sebas',
        role: 'admin',
        roomsEnabled: true,
        archivedAt: null,
        members: [],
        socios: [],
        ...over,
    }) as RoomView;

describe('who may do what', () => {
    it('room admins of a live room manage; workspace admins let socios in; archived or off, nobody', () => {
        expect(roomAbilities(room(), false)).toEqual({ manage: true, letIn: false });
        expect(roomAbilities(room({ role: 'member' }), true)).toEqual({ manage: false, letIn: true });
        expect(roomAbilities(room({ archivedAt: 5 }), true)).toEqual({ manage: false, letIn: false });
        expect(roomAbilities(room({ roomsEnabled: false }), true)).toEqual({ manage: false, letIn: false });
        expect(roomAbilities(null, true)).toEqual({ manage: false, letIn: false });
    });

    it('a person’s menu: Remove or Take back invite, never for oneself or a member', () => {
        const manage = { manage: true, letIn: false };
        expect(memberActions(member('u-bo'), manage, 'u-ana').map((a) => [a.name, en(a.label), a.destructive])).toEqual(
            [['remove', 'Remove from room', true]],
        );
        expect(memberActions(member('u-cy', { status: 'invited' }), manage, 'u-ana').map((a) => en(a.label))).toEqual([
            'Take back invite',
        ]);
        expect(memberActions(member('u-ana'), manage, 'u-ana')).toEqual([]);
        expect(memberActions(member('u-bo'), { manage: false, letIn: true }, 'u-ana')).toEqual([]);
    });

    it('a socio: Let in for a workspace admin while asked for, Remove for a room admin unless it leads', () => {
        const both = { manage: true, letIn: true };
        expect(socioActions({ status: 'requested', lead: false }, both)).toEqual({ letIn: true, remove: true });
        expect(socioActions({ status: 'active', lead: false }, both)).toEqual({ letIn: false, remove: true });
        expect(socioActions({ status: 'active', lead: true }, both)).toEqual({ letIn: false, remove: false });
        expect(socioActions({ status: 'requested', lead: false }, { manage: false, letIn: false })).toEqual({
            letIn: false,
            remove: false,
        });
    });
});

describe('leaving', () => {
    it('a member, or one of two admins, leaves plainly', () => {
        const q = leaveQuestion(
            { members: [member('u-ana', { role: 'admin' }), member('u-bo', { role: 'admin' })] },
            'u-ana',
            'Launch',
        );
        expect(q.kind).toBe('leave');
        expect([en(q.title), en(q.message), en(q.confirm), en(q.keep)]).toEqual([
            'Leave “Launch”?',
            'You stop reading the room and it leaves your sidebar. An admin can invite you again.',
            'Leave room',
            'Cancel',
        ]);
        expect(leavePlan(q, null)).toEqual({ kind: 'leave' });
    });

    it('the only admin picks who takes the role on (active people only), the first by default', () => {
        const q = leaveQuestion(
            {
                members: [
                    member('u-ana', { role: 'admin' }),
                    member('u-bo', { name: 'Bo' }),
                    member('u-cy', { name: 'Cy', status: 'invited' }),
                    member('u-di', { name: 'Di' }),
                ],
            },
            'u-ana',
            'Launch',
        );
        expect(q.kind).toBe('handover');
        expect(en(q.confirm)).toBe('Hand over and leave');
        expect(q.successors.map((p) => p.name)).toEqual(['Bo', 'Di']);
        expect(leavePlan(q, null)).toEqual({ kind: 'handover', successor: 'u-bo' });
        expect(leavePlan(q, 'u-di')).toEqual({ kind: 'handover', successor: 'u-di' });
        expect(leavePlan(q, 'u-cy')).toEqual({ kind: 'handover', successor: 'u-bo' });
    });

    it('the only person archives the room instead', () => {
        const q = leaveQuestion({ members: [member('u-ana', { role: 'admin' })] }, 'u-ana', 'Launch');
        expect(q.kind).toBe('stuck');
        expect(en(q.confirm)).toBe('Archive room');
        expect(leavePlan(q, null)).toEqual({ kind: 'archive' });
    });
});

describe('what came of it', () => {
    const remove = { kind: 'remove', name: 'Bo', invited: false } as const;

    it('says the web’s toast when the server took it', () => {
        expect(en(roomAdminNotice({ kind: 'invite', name: 'Bo' }, { kind: 'done', value: null }))).toBe(
            'Invited Bo. They join once they accept.',
        );
        expect(en(roomAdminNotice(remove, { kind: 'done', value: null }))).toBe('Bo was removed.');
        expect(en(roomAdminNotice({ ...remove, invited: true }, { kind: 'done', value: null }))).toBe(
            'Invite to Bo taken back.',
        );
        expect(en(roomAdminNotice({ kind: 'let-in', name: 'Nova' }, { kind: 'done', value: null }))).toBe(
            'Nova can answer in this room.',
        );
        expect(
            en(roomAdminNotice({ kind: 'leave', title: 'Launch', plan: 'leave' }, { kind: 'done', value: null })),
        ).toBe('You left “Launch”.');
        expect(
            en(roomAdminNotice({ kind: 'leave', title: 'Launch', plan: 'archive' }, { kind: 'done', value: null })),
        ).toBe('Archived “Launch”.');
    });

    it('words a refusal by its code, never the server’s text: a role that changed meanwhile says so', () => {
        expect(en(roomAdminNotice(remove, { kind: 'refused', reason: 'not_admin' }))).toBe(
            'Only a room admin can do that. Your role in this room may have changed.',
        );
        expect(
            en(roomAdminNotice({ kind: 'let-in', name: 'Nova' }, { kind: 'refused', reason: 'access.admin_only' })),
        ).toBe('Only a workspace admin can let a socio in.');
        expect(en(roomAdminNotice(remove, { kind: 'refused', reason: 'last_admin' }))).toMatch(/needs an admin/);
        expect(en(roomAdminNotice(remove, { kind: 'gone' }))).toMatch(/changed in the meantime/);
        expect(en(roomAdminNotice(remove, { kind: 'refused', reason: 'archived' }))).toBe('This room is archived.');
        expect(en(roomAdminNotice(remove, { kind: 'refused', reason: 'http-500' }))).toBe('Could not remove them.');
        expect(en(roomAdminNotice(remove, { kind: 'blocked', reason: 'offline' }))).toBe('Needs a connection');
        expect(roomAdminNotice(remove, { kind: 'busy' })).toBeNull();
    });
});
