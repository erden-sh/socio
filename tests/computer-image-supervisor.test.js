import { readFileSync } from 'node:fs';
import { URL } from 'node:url';

import { Hono } from 'hono';
import { afterEach, expect, it, vi } from 'vitest';

import {
    COMPUTER_IMAGE_MISSING,
    computerImageBootLine,
    computerImageMissingMessage,
    computerImageState,
    createFailedForMissingImage,
} from '../deployment/computers/computer-image.mjs';
import {
    hardenSupervisorDocker,
    hardenSupervisorImage,
    hardenSupervisorRoutes,
    hardenSupervisorSandboxes,
} from '../deployment/computers/harden-supervisor.mjs';

const upstream = (name) => readFileSync(new URL(`./fixtures/openbot-b6932d3/${name}.txt`, import.meta.url), 'utf8');
const REF = 'company-brain-computer:b6932d3-isolated-v2';
const status = (statusCode, message, json) => Object.assign(new Error(message), { statusCode, json });
/** dockerode's error for a create from an image the server does not have. */
const noSuchImage = () =>
    status(404, `(HTTP code 404) no such container - No such image: ${REF}`, { message: `No such image: ${REF}` });
const dockerWith = (inspect) => ({ getImage: vi.fn(() => ({ inspect: vi.fn(inspect) })) });

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it('reports the computer image present, missing, or unknown when Docker does not answer', async () => {
    const present = dockerWith(async () => ({ Id: 'sha256:abc' }));
    expect(await computerImageState(present, REF)).toEqual({ ref: REF, present: true });
    expect(present.getImage).toHaveBeenCalledWith(REF);

    expect(
        await computerImageState(
            dockerWith(async () => Promise.reject(noSuchImage())),
            REF,
        ),
    ).toEqual({
        ref: REF,
        present: false,
        reason: 'not on this server',
    });
    const down = dockerWith(async () => Promise.reject(Object.assign(new Error('connect ENOENT'), { code: 'ENOENT' })));
    expect(await computerImageState(down, REF)).toEqual({ ref: REF, present: null, reason: 'Docker did not answer' });
});

it('gives up on an image inspect that does not answer by its deadline', async () => {
    vi.useFakeTimers();
    const hung = dockerWith(() => new Promise(() => {}));
    const state = computerImageState(hung, REF, 4000);
    await vi.advanceTimersByTimeAsync(4001);
    expect(await state).toEqual({ ref: REF, present: null, reason: 'Docker did not answer' });
});

it('maps a create that failed for a missing image, and nothing else', async () => {
    const neverAsked = dockerWith(async () => {
        throw new Error('should not be asked');
    });
    // Docker's own words on create.
    expect(await createFailedForMissingImage(neverAsked, REF, noSuchImage())).toBe(true);
    expect(neverAsked.getImage).not.toHaveBeenCalled();
    // Other 404 words (Podman: "image not known") are confirmed by an inspect.
    const podman = status(404, '(HTTP code 404) no such container - image not known');
    expect(
        await createFailedForMissingImage(
            dockerWith(async () => Promise.reject(status(404))),
            REF,
            podman,
        ),
    ).toBe(true);
    // A 404 for something else, with the image there, is not a missing image.
    expect(
        await createFailedForMissingImage(
            dockerWith(async () => ({ Id: 'x' })),
            REF,
            podman,
        ),
    ).toBe(false);
    for (const error of [
        status(409, 'Conflict'),
        status(500, 'server error'),
        new Error('socket hang up'),
        undefined,
    ]) {
        expect(await createFailedForMissingImage(neverAsked, REF, error)).toBe(false);
    }
    expect(neverAsked.getImage).not.toHaveBeenCalled();
});

it('logs one line at boot naming a missing or unchecked image, and nothing when it is there', () => {
    expect(computerImageBootLine({ ref: REF, present: true })).toBeNull();
    expect(computerImageBootLine({ ref: REF, present: false, reason: 'not on this server' })).toBe(
        `Computer image ${REF} is not on this server; every computer start will fail until it is built or pulled, or COMPUTER_IMAGE names an image that is.`,
    );
    expect(computerImageBootLine({ ref: REF, present: null, reason: 'Docker did not answer' })).toMatch(
        new RegExp(`^Could not check computer image ${REF} \\(Docker did not answer\\)`),
    );
    expect(computerImageMissingMessage(REF)).toBe(
        `The computer image ${REF} is not on this server. Build or pull it, or set COMPUTER_IMAGE to an image that is.`,
    );
});

it('patches the pinned supervisor once each, in the order the image build applies them', () => {
    const index = hardenSupervisorSandboxes(
        hardenSupervisorImage(hardenSupervisorRoutes(upstream('supervisor-index.ts'))),
    );
    expect(index).toContain('import { computerImageBootLine } from "./computer-image.mjs";');
    expect(index).toContain('  ComputerImageMissingError,\n  computerImage,\n  reachable,');
    expect(index).toContain('computerImage: computerImageNow');
    // The missing image is answered before the generic Docker 503.
    expect(index.indexOf('error instanceof ComputerImageMissingError')).toBeLessThan(
        index.indexOf('error instanceof DockerUnavailableError'),
    );
    expect(index.indexOf('void computerImage(image)')).toBeGreaterThan(index.indexOf('const image ='));
    expect(() => hardenSupervisorImage(upstream('supervisor-index.ts'))).not.toThrow();
    expect(() => hardenSupervisorImage('changed upstream')).toThrow(/contract changed/);

    const docker = hardenSupervisorDocker(upstream('docker.ts'));
    expect(docker).toContain('from "./computer-image.mjs";');
    expect(docker).toContain('export class ComputerImageMissingError extends Error {');
    expect(docker).toContain('export const computerImage = (image: string) => computerImageState(docker, image);');
    // Only the container create maps a missing image; the volume creates do not.
    expect(docker.split('createFailedForMissingImage(docker, options.image, error)')).toHaveLength(2);
    const create = docker.indexOf('await docker.createContainer({');
    const mapped = docker.indexOf('createFailedForMissingImage(docker, options.image, error)');
    expect(mapped).toBeGreaterThan(create);
    expect(mapped).toBeLessThan(docker.indexOf('if (statusOf(error) !== 409)', create));
});

/** The pinned routes this patch touches, in plain JavaScript, patched and run. */
function supervisorApp({ state, ensure }) {
    const source = [
        'import {',
        '  NameHeldError,',
        '  reachable,',
        '} from "./docker";',
        'import { listenPort } from "./listen-port";',
        'const image = "' + REF + '";',
        'const app = new Hono();',
        upstream('supervisor-index.ts').match(/app\.get\("\/health"[\s\S]*?\n\);/)[0],
        'app.post("/computers/:botId/ensure", async (context) => {',
        '  try {',
        '    return context.json(await ensure());',
        '  } catch (error) {',
        '    if (error instanceof NameHeldError) {',
        '      return context.json({ error: error.message }, 409);',
        '    }',
        '    if (error instanceof DockerUnavailableError) {',
        '      return context.json({ error: error.message }, 503);',
        '    }',
        '    throw error;',
        '  }',
        '});',
    ].join('\n');
    const patched = hardenSupervisorImage(source).replace(/^import[\s\S]*?;\n/gm, '');
    class NameHeldError extends Error {}
    class DockerUnavailableError extends Error {}
    class ComputerImageMissingError extends Error {
        code = COMPUTER_IMAGE_MISSING;
        constructor(image) {
            super(computerImageMissingMessage(image));
        }
    }
    const computerImage = vi.fn(async (ref) => ({ ref, ...state }));
    const app = new Function(
        'Hono',
        'reachable',
        'computerImage',
        'computerImageBootLine',
        'ensure',
        'NameHeldError',
        'DockerUnavailableError',
        'ComputerImageMissingError',
        patched + '\nreturn app;',
    )(
        Hono,
        async () => true,
        computerImage,
        computerImageBootLine,
        ensure,
        NameHeldError,
        DockerUnavailableError,
        ComputerImageMissingError,
    );
    return { app, computerImage, DockerUnavailableError, ComputerImageMissingError };
}

it('keeps /health 200 and names the image in it, and logs the missing image once at boot', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, computerImage } = supervisorApp({
        state: { present: false, reason: 'not on this server' },
        ensure: async () => ({}),
    });
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error.mock.calls[0][0]).toContain(`Computer image ${REF} is not on this server`);
    const health = await app.request('/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
        status: 'ok',
        docker: true,
        computerImage: { ref: REF, present: false, reason: 'not on this server' },
    });
    expect(computerImage).toHaveBeenCalledWith(REF);
    expect(error).toHaveBeenCalledTimes(1);

    error.mockClear();
    const ok = supervisorApp({ state: { present: true }, ensure: async () => ({}) });
    expect(await (await ok.app.request('/health')).json()).toEqual({
        status: 'ok',
        docker: true,
        computerImage: { ref: REF, present: true },
    });
    expect(error).not.toHaveBeenCalled();
});

it('answers an ensure that failed for the image with its own code, apart from Docker being down', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let failure;
    const { app, DockerUnavailableError, ComputerImageMissingError } = supervisorApp({
        state: { present: false, reason: 'not on this server' },
        ensure: async () => {
            throw failure;
        },
    });
    failure = new ComputerImageMissingError(REF);
    const missing = await app.request('/computers/dot-a/ensure', { method: 'POST' });
    expect(missing.status).toBe(503);
    expect(await missing.json()).toEqual({
        error: computerImageMissingMessage(REF),
        code: 'computer_image_missing',
    });

    failure = new DockerUnavailableError('The supervisor could not reach Docker (down).');
    const down = await app.request('/computers/dot-a/ensure', { method: 'POST' });
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ error: 'The supervisor could not reach Docker (down).' });
});
