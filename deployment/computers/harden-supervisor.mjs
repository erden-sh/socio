import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { replaceOnce } from './patch.mjs';

// Fail closed if the pinned upstream contract changes. Only child authentication
// and resource reads change; OpenBot retains container creation, volumes and lifecycle.
export function hardenSupervisorEnvironment(source) {
    return `import { createHmac } from "node:crypto";\n${replaceOnce(
        source,
        'const computerToken = env.COMPUTER_TOKEN?.trim() || undefined;',
        `const master = env.COMPUTER_TOKEN?.trim();
  if (!master || master.length < 24) throw new Error("COMPUTER_TOKEN must contain at least 24 characters.");
  const computerToken = createHmac("sha256", master).update("company-brain-computer:" + botId).digest("hex");`,
        'environment',
    )}`;
}

// CB-125: the computers this supervisor creates get an init process, which
// reaps the zombies Chromium leaves (PID 1 is otherwise `bun src/index.ts`);
// their healthcheck fails when the computer's browser is stuck; and the
// listing reports each computer's health. Existing containers keep their old
// settings until the supervisor creates them again.
export const hardenSupervisorNames = (source) =>
    [
        ['  workspaceVolume: string;', '  workspaceVolume: string;\n  privateVolume: string;'],
        [
            '      workspaceVolume: `${NAMESPACE}-workspace-${botId}`,',
            '      workspaceVolume: `${NAMESPACE}-workspace-${botId}`,\n      privateVolume: `${NAMESPACE}-private-${botId}`,',
        ],
    ].reduce((text, [before, after]) => replaceOnce(text, before, after, 'private volume names'), source);

const dockerEdits = [
    [
        '      `${names.workspaceVolume}:/workspace`,',
        '      `${names.workspaceVolume}:/workspace`,\n      `${names.privateVolume}:/private`,',
    ],
    [
        '[names.profileVolume, names.workspaceVolume]',
        '[names.profileVolume, names.workspaceVolume, names.privateVolume]',
    ],
    [
        '    CapDrop: ["ALL"],',
        '    CapDrop: ["ALL"],\n    // Only the trusted dispatcher retains these; workers drop every capability.\n    CapAdd: ["CHOWN", "SETUID", "SETGID", "KILL"],',
    ],
    [
        `process.exit(r.ok ? 0 : 1)"\`,`,
        `const j = await r.json(); process.exit(r.ok && j.browserState !== 'stuck' ? 0 : 1)"\`,`,
    ],
    [
        `  url?: string;
};`,
        `  url?: string;
  /** Docker's health of the computer: "unhealthy" when its browser is stuck (CB-125). */
  health?: "starting" | "healthy" | "unhealthy";
};

/** The health in a listed container's status, such as "Up 2 hours (unhealthy)". */
function healthOf(status: string | undefined): ComputerState["health"] {
  const match = /\\((healthy|unhealthy|health: starting)\\)/.exec(status ?? "");
  if (!match) return undefined;
  return match[1] === "health: starting" ? "starting" : (match[1] as "healthy" | "unhealthy");
}`,
    ],
    [
        '      status: container.State,',
        `      status: container.State,
      ...(healthOf(container.Status) ? { health: healthOf(container.Status) } : {}),`,
    ],
    [
        // CB-644: a create that fails because the image is not on this server
        // says so, instead of reading as "could not reach Docker".
        `          HostConfig: hostConfig(names, options),
        });
      } catch (error) {`,
        `          HostConfig: hostConfig(names, options),
        });
      } catch (error) {
        if (await createFailedForMissingImage(docker, options.image, error)) {
          throw new ComputerImageMissingError(options.image);
        }`,
    ],
    [
        '    RestartPolicy: { Name: "unless-stopped" },',
        `    RestartPolicy: { Name: "unless-stopped" },
    // An init as PID 1 reaps the processes Chromium leaves behind (CB-125).
    Init: true,`,
    ],
];

export const hardenSupervisorDocker = (source) =>
    `${replaceOnce(
        dockerEdits.reduce((text, [before, after]) => replaceOnce(text, before, after, 'docker'), source),
        'import Docker from "dockerode";',
        'import Docker from "dockerode";\nimport { readComputerStats } from "./resource-stats.mjs";\nimport { destroyComputer } from "./computer-destroy.mjs";\nimport { COMPUTER_IMAGE_MISSING, computerImageMissingMessage, computerImageState, createFailedForMissingImage } from "./computer-image.mjs";',
        'resource stats import',
    )}

// Container reads only: volume sizes come from the disk usage proxy (CB-197).
const resourceDocker = {
  getContainer: (name: string) => docker.getContainer(name),
};
export async function computerStats(names: ComputerNames) {
  try { return await readComputerStats(resourceDocker, names, ours, BOT_LABEL); }
  catch { throw new DockerUnavailableError("resource measurements unavailable"); }
}

// A purged socio's computer, container and all three volumes, each only if ours (computer-destroy.mjs).
export async function computerDestroy(names: ComputerNames) {
  try { return await destroyComputer(docker, names, ours, BOT_LABEL); }
  catch (error) {
    if (Object(error).refused) throw error;
    throw new DockerUnavailableError(String(error));
  }
}

/** The computer image is not on this server, so no computer can be created from it (CB-644). */
export class ComputerImageMissingError extends Error {
  readonly code = COMPUTER_IMAGE_MISSING;
  constructor(readonly image: string) {
    super(computerImageMissingMessage(image));
    this.name = "ComputerImageMissingError";
  }
}

/** Whether the computer image is on this server, for /health and the boot check (CB-644). */
export const computerImage = (image: string) => computerImageState(docker, image);
`;

export function hardenSupervisorRoutes(source) {
    return replaceOnce(
        replaceOnce(source, '  listOwned,', '  listOwned,\n  computerStats,\n  computerDestroy,', 'stats route import'),
        'app.get("/computers", async (context) => {',
        `app.get("/computers/:botId/stats", async (context) => {
  const parsed = resolve(context.req.param("botId"));
  if (!parsed.ok) return context.json({ error: parsed.reason }, 400);
  try {
    const stats = await computerStats(parsed.names);
    return stats ? context.json(stats) : context.json({ error: "Computer not found." }, 404);
  } catch { return context.json({ error: "Computer resource measurements unavailable." }, 503); }
});

// Socio's operator purge: removes a gone socio's computer, container and volumes.
app.post("/computers/:botId/destroy", async (context) => {
  const parsed = resolve(context.req.param("botId"));
  if (!parsed.ok) return context.json({ error: parsed.reason }, 400);
  try {
    return context.json(await computerDestroy(parsed.names));
  } catch (error) {
    if (Object(error).refused) return context.json({ error: "Not this supervisor's computer." }, 409);
    return context.json({ error: "Computer service unavailable." }, 503);
  }
});

app.get("/computers", async (context) => {`,
        'stats route',
    );
}

// CB-239: the coding sandboxes' fixed-spec API (coding-sandbox.mjs),
// mounted after the token check, so only SUPERVISOR_TOKEN holders reach it.
// It uses its own Docker client and its own labels, so OpenBot's computer
// verbs and listing never see a sandbox.
export function hardenSupervisorSandboxes(source) {
    return replaceOnce(
        replaceOnce(
            source,
            'import { listenPort } from "./listen-port";',
            `import { listenPort } from "./listen-port";
import Docker from "dockerode";
import { mountCodingSandboxes } from "./coding-sandbox.mjs";
import { NAMESPACE } from "./names";`,
            'sandbox imports',
        ),
        'serve({ port, fetch: app.fetch, idleTimeout: 120 });',
        `mountCodingSandboxes(app, {
  docker: new Docker(process.env.DOCKER_SOCKET ? { socketPath: process.env.DOCKER_SOCKET } : undefined),
  env: process.env,
  namespace: NAMESPACE,
});

serve({ port, fetch: app.fetch, idleTimeout: 120 });`,
        'sandbox routes',
    );
}

// CB-644: the supervisor checks its computer image at boot and logs one line
// when it is missing, reports it in GET /health (still 200, so a missing image
// does not restart the service), and an ensure that fails for it answers 503
// with the stable code "computer_image_missing" rather than "could not reach
// Docker". The inserted code is plain JavaScript, so the tests can run it.
export function hardenSupervisorImage(source) {
    return [
        [
            '  NameHeldError,\n  reachable,',
            '  NameHeldError,\n  ComputerImageMissingError,\n  computerImage,\n  reachable,',
        ],
        [
            'import { listenPort } from "./listen-port";',
            'import { listenPort } from "./listen-port";\nimport { computerImageBootLine } from "./computer-image.mjs";',
        ],
        [
            'const app = new Hono();',
            `const app = new Hono();

// One clear line at boot when no computer can start from this image (CB-644).
void computerImage(image).then((state) => {
  const line = computerImageBootLine(state);
  if (line) console.error(line);
});`,
        ],
        [
            `app.get("/health", async (context) =>
  context.json({ status: "ok", docker: await reachable() }),
);`,
            `app.get("/health", async (context) => {
  const [dockerUp, computerImageNow] = await Promise.all([reachable(), computerImage(image)]);
  return context.json({ status: "ok", docker: dockerUp, computerImage: computerImageNow });
});`,
        ],
        [
            '    if (error instanceof NameHeldError) {',
            `    if (error instanceof ComputerImageMissingError) {
      return context.json({ error: error.message, code: error.code }, 503);
    }
    if (error instanceof NameHeldError) {`,
        ],
    ].reduce((text, [before, after]) => replaceOnce(text, before, after, 'computer image'), source);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const dir = process.argv[2];
    if (!dir) throw new Error('Pass the pinned supervisor src directory.');
    for (const [file, harden] of [
        ['environment.ts', hardenSupervisorEnvironment],
        ['names.ts', hardenSupervisorNames],
        ['docker.ts', hardenSupervisorDocker],
        ['index.ts', (source) => hardenSupervisorSandboxes(hardenSupervisorImage(hardenSupervisorRoutes(source)))],
    ]) {
        const path = join(dir, file);
        await writeFile(path, harden(await readFile(path, 'utf8')));
    }
}
