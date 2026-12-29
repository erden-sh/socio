/** What other features may know of metrics: types only. */
import type { OwnedItem, TransferParties, TransferTally } from '@socio/shared/auth';

/**
 * A person's metrics in a transfer: the published ones move with the data
 * they describe, in the same transaction. `infra/sqlite/ownership.ts`
 * implements it.
 */
export interface MetricOwnershipShape {
    /** The metrics that would move, archived ones as deleted. */
    owned(userId: string): OwnedItem[];
    transfer(parties: TransferParties): TransferTally;
}
