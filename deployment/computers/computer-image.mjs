// CB-644: the computer image the supervisor starts every computer from.
// OpenBot never pulls it: `createContainer` needs it on this server already,
// and when it is not there Docker answers 404 and upstream reports that as
// "could not reach Docker". On CBN that hid a missing image for six weeks.
// Only the supervisor imports this module.

/** The stable code an ensure answers with when the image is missing. */
export const COMPUTER_IMAGE_MISSING = 'computer_image_missing';

const statusOf = (error) => Object(error).statusCode;
const messageOf = (error) => `${Object(error).json?.message ?? ''} ${Object(error).message ?? ''}`;

/**
 * Whether the computer image is on this server: `{ ref, present: true }`,
 * `{ ref, present: false, reason }` when Docker says it is not, or
 * `{ ref, present: null, reason }` when Docker could not be asked.
 */
export async function computerImageState(docker, ref, milliseconds = 4000) {
    let timer;
    try {
        // dockerode's image inspect takes no abort signal: a slow answer is
        // abandoned at the deadline, which is harmless for a read.
        await Promise.race([
            Promise.resolve().then(() => docker.getImage(ref).inspect()),
            new Promise((_, reject) => {
                timer = globalThis.setTimeout(() => reject(Error('timed out')), milliseconds);
                timer.unref?.();
            }),
        ]);
        return { ref, present: true };
    } catch (error) {
        if (statusOf(error) === 404) {
            return { ref, present: false, reason: 'not on this server' };
        }
        return { ref, present: null, reason: 'Docker did not answer' };
    } finally {
        globalThis.clearTimeout(timer);
    }
}

/**
 * Whether a failed `createContainer` failed because the image is missing:
 * Docker's 404 "No such image", or a 404 with other words (Podman says
 * "image not known") for an image that an inspect also cannot find.
 */
export async function createFailedForMissingImage(docker, ref, error) {
    if (statusOf(error) !== 404) {
        return false;
    }
    if (/no such image/i.test(messageOf(error))) {
        return true;
    }
    return (await computerImageState(docker, ref)).present === false;
}

/** The ensure answer's message for a missing image. */
export const computerImageMissingMessage = (ref) =>
    `The computer image ${ref} is not on this server. Build or pull it, or set COMPUTER_IMAGE to an image that is.`;

/** The supervisor's one boot line about its image, or null when the image is there. */
export function computerImageBootLine(state) {
    if (state.present === true) {
        return null;
    }
    if (state.present === false) {
        return `Computer image ${state.ref} is not on this server; every computer start will fail until it is built or pulled, or COMPUTER_IMAGE names an image that is.`;
    }
    return `Could not check computer image ${state.ref} (${state.reason}); computer starts fail if it is missing.`;
}
