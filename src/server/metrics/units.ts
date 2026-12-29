/**
 * What a column holds, proposed by an agent and set by a person: a metric
 * over money needs its currency, and an agent must not guess it. A socio's
 * proposal is an approval only its person decides; approved, it is saved as
 * the person, as the dataset's Fields panel saves it. A connected agent's
 * files nothing: it is told where its person sets it.
 *
 * The request holds the column and the unit, never a value from the data:
 * a request outlives the rows, and whoever may read them.
 */
import type { ColumnUnitWords } from '@socio/shared/approval-words';
import { APPROVAL_CAPABILITIES, type ApprovalAffects } from '@socio/shared/approvals';
import type { FieldSettingEntry } from '@socio/shared/dataset-views/contract';
import { checkFieldSetting } from '@socio/shared/dataset-views/field-settings';
import { DATASET_VIEWS_SCHEMA } from '@socio/shared/dataset-views/schema';
import type { ProposeUnitInput } from '@socio/shared/metrics/agent-tools';
import {
    columnUnitHolds,
    columnUnitOutcome,
    columnUnitText,
    currencyDigits,
    unitSettings,
    type ColumnUnit,
} from '@socio/shared/metrics/column-unit';

import type { ApprovalsShape } from '../approvals/contract.js';
import type { DataFieldsShape, DataReader, DataSpecsShape } from '../dataspace/contract.js';

import { answered } from './agent-read.js';

export interface ColumnUnitsPorts {
    approvals: Pick<ApprovalsShape, 'register' | 'requestOnce'>;
    specs: Pick<DataSpecsShape, 'declaredFields'>;
    fields: DataFieldsShape;
    /** Whether the person has the metric tools now. */
    on: (userId: string) => boolean;
    /** Whether they have the panel that sets a column, so that they can also take it back. */
    settable: (userId: string) => boolean;
    /** The titles of the dashboards the person sees that use the column. */
    dashboardsUsing: (userId: string, column: { dataset: string; table: string; column: string }) => Promise<string[]>;
}

interface Payload extends ColumnUnit {
    dataset: string;
    table: string;
    column: string;
    /** The setting's version it was proposed over; it is saved only over that one. */
    baseVersion: number;
}

/** The dashboards a card names; it says how many more there are. */
const NAMED = 5;
const CAPABILITY = APPROVAL_CAPABILITIES.columnUnit;
const tableLink = ({ dataset, table }: Payload) =>
    `/data/datasets/${encodeURIComponent(dataset)}?table=${encodeURIComponent(table)}`;

/** Said already: a kind someone chose, and for money its currency. */
const said = ({ version, kind, settings }: FieldSettingEntry) =>
    version > 0 && !(kind === 'currency' && !settings.currency);

export class ColumnUnits {
    constructor(private ports: ColumnUnitsPorts) {
        ports.approvals.register<Payload>({
            capability: CAPABILITY,
            label: 'Say what a column holds',
            description:
                'Whether a dataset’s column holds money, a percentage or a plain number. You decide every time.',
            manualOnly: true,
            auto: { allowed: false },
            execute: ({ userId, payload }) => this.save(userId, payload),
            affects: ({ userId, payload }) => this.affects(userId, payload),
        });
    }

    /** The column as its person may set it, or why it can't be proposed. */
    private asked(reader: DataReader, input: ProposeUnitInput) {
        const { dataset, table, column } = input;
        // The agent's own reach first: naming a dataset it doesn't read tells it nothing.
        this.ports.specs.declaredFields(reader, dataset, table);
        const { canEdit, manager, name, fields } = this.ports.fields.settings(reader.userId, dataset, table);
        const field = fields.find((one) => one.field.toLowerCase() === column.toLowerCase());
        if (!field) {
            return { refused: { outcome: 'not_found' as const, message: `“${table}” has no column “${column}”.` } };
        }
        if (said(field)) {
            const { currency = null, minorUnits = false } = field.settings;
            const holds =
                field.kind === 'currency' ? columnUnitHolds({ kind: 'currency', currency, minorUnits }) : field.kind;
            return {
                refused: {
                    outcome: 'conflict' as const,
                    message: `Someone already said what “${field.field}” holds: ${holds}. If that is wrong, the person changes it on the dataset’s page.`,
                },
            };
        }
        if (!canEdit) {
            return {
                refused: {
                    outcome: 'forbidden' as const,
                    message: `The person can’t set this: ${manager ?? 'someone else'} manages “${name}”. Tell them who to ask.`,
                },
            };
        }
        if (!this.ports.settable(reader.userId)) {
            return {
                refused: {
                    outcome: 'forbidden' as const,
                    message: 'The person has no screen to set a column on, or to take it back, so nothing was asked.',
                },
            };
        }
        const unit: ColumnUnit = {
            kind: input.kind,
            currency: input.kind === 'currency' ? (input.currency ?? null) : null,
            // A currency without cents has none to store.
            minorUnits: input.kind === 'currency' && !!input.minorUnits && currencyDigits(input.currency ?? 'USD') > 0,
        };
        // Money someone set without its currency keeps the decimals they chose.
        if (unit.kind === 'currency' && field.kind === 'currency' && field.settings.decimals !== undefined) {
            unit.decimals = field.settings.decimals;
        }
        if (unit.kind === 'currency' && !unit.currency) {
            return {
                refused: {
                    outcome: 'invalid' as const,
                    message: 'Say which currency, such as USD. Ask the person; don’t guess.',
                },
            };
        }
        const check = checkFieldSetting(
            { name: field.field, type: field.type, primaryKey: field.isKey },
            { kind: unit.kind, settings: unitSettings(unit) },
        );
        if (!check.ok) {
            return { refused: { outcome: 'invalid' as const, message: check.problems[0]!.message } };
        }
        const payload: Payload = { dataset, table, column: field.field, baseVersion: field.version, ...unit };
        return { payload, name };
    }

    /** `propose_unit`, for a socio in a turn or a connected agent. */
    propose(reader: DataReader, input: ProposeUnitInput) {
        return answered(async () => {
            const asked = this.asked(reader, input);
            if ('refused' in asked) {
                return asked.refused!;
            }
            const { payload, name } = asked;
            if (reader.kind !== 'dot') {
                return {
                    status: 'not_requested' as const,
                    message:
                        'Nothing was asked or changed: a connected agent can’t set this or ask for it. The person sets it on the dataset’s page, in the Fields section below the rows. Tell them which column and what you think it holds, and give them the link.',
                    link: tableLink(payload),
                };
            }
            const { dataset: _, baseVersion: _version, ...unit } = payload;
            const words: ColumnUnitWords = {
                code: 'column.unit',
                values: { dataset: name, ...unit },
            };
            const request = {
                userId: reader.userId,
                dotId: reader.dotId,
                capability: CAPABILITY,
                ...columnUnitText(words.values),
                words,
                payload,
                ...(reader.threadId ? { threadId: reader.threadId } : {}),
            };
            const same = (other: Payload) => JSON.stringify(other) === JSON.stringify(payload);
            const asking = await this.ports.approvals.requestOnce<Payload>(request, same);
            return asking.status === 'bound'
                ? {
                      status: 'waiting_for_approval' as const,
                      id: asking.id,
                      message:
                          'This already waits on its approval card. Don’t ask again: the decision comes to you here.',
                  }
                : asking;
        });
    }

    /** Saves it as the person, only over what it was proposed over. */
    private async save(userId: string, payload: Payload) {
        if (!this.ports.on(userId)) {
            throw new Error('Metrics are off for you. Nothing was changed.');
        }
        if (!this.ports.settable(userId)) {
            throw new Error('You have no screen to change this back on now. Nothing was changed.');
        }
        const { dataset, table, column, kind, baseVersion } = payload;
        const { fields } = this.ports.fields.settings(userId, dataset, table);
        const now = fields.find((one) => one.field === column);
        if (now && now.version !== baseVersion) {
            throw new Error(`Someone changed “${column}” since this was asked. Nothing was changed.`);
        }
        const saved = await this.ports.fields.save(userId, dataset, table, column, {
            schema: DATASET_VIEWS_SCHEMA,
            kind,
            // A label someone gave it stays.
            ...(now && baseVersion > 0 ? { label: now.label } : {}),
            settings: unitSettings(payload),
            baseVersion,
        });
        if (!saved.ok) {
            throw new Error(
                saved.status === 409
                    ? `Someone changed “${column}” since this was asked. Nothing was changed.`
                    : saved.refusal.error,
            );
        }
        return columnUnitOutcome(payload);
    }

    /** What its card adds as it is read, from what the person sees then; nothing of it is stored. */
    private async affects(userId: string, payload: Payload): Promise<ApprovalAffects> {
        const { dataset, table, column } = payload;
        const titles = await this.ports.dashboardsUsing(userId, { dataset, table, column });
        return {
            link: tableLink(payload),
            dashboards: titles.slice(0, NAMED),
            more: Math.max(0, titles.length - NAMED),
        };
    }
}
