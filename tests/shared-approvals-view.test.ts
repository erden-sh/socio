import { expect, it } from 'vitest';

import type { ApprovalContinuationView } from '@socio/shared/approvals';
import {
    approvalAsk,
    CAPABILITY_WORDS,
    capabilityKey,
    capabilityWordsKey,
    carryingOn,
    decidedOnCard,
    lowerStart,
    mustOpenFirst,
    upperStart,
} from '@socio/shared/approvals-view';
import type { SocioAccessCard } from '@socio/shared/socio-access';

// The rules of an approval's card and bar, shared by the web and the app.
// Each client keeps its own words.

const card = (fields: Partial<SocioAccessCard> & Pick<SocioAccessCard, 'kind'>) => fields as SocioAccessCard;

it('keeps Approve off until long details are opened', () => {
    expect(mustOpenFirst({})).toBe(false);
    expect(mustOpenFirst({ review: null })).toBe(false);
    expect(mustOpenFirst({ review: { mustOpen: false, opened: false } })).toBe(false);
    expect(mustOpenFirst({ review: { mustOpen: true, opened: false } })).toBe(true);
    expect(mustOpenFirst({ review: { mustOpen: true, opened: true } })).toBe(false);
});

it('lets only the card allow actions, access beyond read and coding', () => {
    expect(decidedOnCard({})).toBe(false);
    expect(decidedOnCard({ card: null })).toBe(false);
    expect(decidedOnCard({ card: card({ kind: 'app_access', access: 'read' }) })).toBe(false);
    expect(decidedOnCard({ card: card({ kind: 'app_access', access: 'write' }) })).toBe(true);
    expect(decidedOnCard({ card: card({ kind: 'app_access', access: 'act' }) })).toBe(true);
    expect(decidedOnCard({ card: card({ kind: 'app_action' }) })).toBe(true);
    expect(decidedOnCard({ card: card({ kind: 'coding_session' }) })).toBe(true);
    expect(decidedOnCard({ card: card({ kind: 'coding_runtime' }) })).toBe(true);
    // So is one whose card says what it changes, or that this couldn't be checked.
    expect(decidedOnCard({ affects: { link: '/data/datasets/d1', dashboards: [], more: 0 } })).toBe(true);
    expect(decidedOnCard({ affects: null })).toBe(true);
});

it('says the socio carries on while its continuation waits or runs', () => {
    const continuation = (status: ApprovalContinuationView['status']) => ({
        continuation: { status, id: null, detail: null, waitingFor: 0 },
    });
    expect(carryingOn(undefined)).toBe(false);
    expect(carryingOn({ continuation: null })).toBe(false);
    expect(carryingOn(continuation('waiting'))).toBe(true);
    expect(carryingOn(continuation('running'))).toBe(true);
    expect(carryingOn(continuation('done'))).toBe(false);
    expect(carryingOn(continuation('failed'))).toBe(false);
    expect(carryingOn(continuation('skipped'))).toBe(false);
});

it('gives what is asked as data: the label lowered at its start only, and the key of its words', () => {
    expect(
        approvalAsk({ dotName: 'Ada', capability: 'data.create_dataset', capabilityLabel: 'Create datasets' }),
    ).toEqual({
        socio: 'Ada',
        capability: 'create datasets',
        key: 'approvals.capabilities:data-create-dataset',
    });
    expect(approvalAsk({ dotName: 'Ada', capability: 'plugin.use_github', capabilityLabel: 'Use GitHub' })).toEqual({
        socio: 'Ada',
        capability: 'use GitHub',
        key: 'approvals.capabilities:plugin-use-github',
    });
    expect(approvalAsk({ dotName: 'Ada', capability: '', capabilityLabel: '' })).toEqual({
        socio: 'Ada',
        capability: '',
        key: 'approvals.capabilities:',
    });
});

it('keys a capability by its id, with no character that nests a key, names a namespace or reads as a plural', () => {
    expect(CAPABILITY_WORDS).toBe('approvals.capabilities');
    expect(capabilityKey('data.create_dataset')).toBe('data-create-dataset');
    expect(capabilityKey('coding_runtime_file_read')).toBe('coding-runtime-file-read');
    expect(capabilityKey('repo_extract')).toBe('repo-extract');
    expect(capabilityKey('external.mcp')).toBe('external-mcp');
    // Any run of other characters is one '-': no '.', ':' or '_' is left.
    expect(capabilityKey('a:b..c__d e')).toBe('a-b-c-d-e');
    expect(capabilityWordsKey('grant.change')).toBe('approvals.capabilities:grant-change');
});

it('lowers or capitalizes only the first character', () => {
    expect(lowerStart('External MCP tools')).toBe('external MCP tools');
    expect(upperStart('create a Space')).toBe('Create a Space');
    expect(upperStart('')).toBe('');
    expect(upperStart(lowerStart('Let a socio read an app for you'))).toBe('Let a socio read an app for you');
});
