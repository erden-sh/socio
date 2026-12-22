// Types for computer-image.mjs (CB-644).
export interface ComputerImageState {
    ref: string;
    /** true: on this server; false: Docker says it is not; null: Docker could not be asked. */
    present: boolean | null;
    reason?: string;
}
export const COMPUTER_IMAGE_MISSING: 'computer_image_missing';
export function computerImageState(docker: unknown, ref: string, milliseconds?: number): Promise<ComputerImageState>;
export function createFailedForMissingImage(docker: unknown, ref: string, error: unknown): Promise<boolean>;
export function computerImageMissingMessage(ref: string): string;
export function computerImageBootLine(state: ComputerImageState): string | null;
