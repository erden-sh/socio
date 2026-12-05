// Dataset views on the e2e servers (servers.mjs `--datasets`, CB-469 step 8):
// workspace A gets a company dataset in Ada's Space, made up through the data
// API as an admin's script would (a data API token of Ada's, never the
// workspace's real data): a "bookings" table with enough rows for three pages
// of a table view and a shared view sorted by amount (an analytical table
// needs a service plugin, so the unit tests cover those). The `dataset-views` and
// `datasets-in-spaces` flags go on for every workspace (an internal deployment).
// Ada also shares a list ("All bookings"), a board by room ("By room", its West
// column hidden) and a gallery ("Gallery", which the phone opens on the web).
// The control port then plays Ada on the web (`datasetControl`): saving the
// shared view (so the phone's own save meets a 409 view_conflict) and changing
// rows (so a reopen's reconcile has stamps to compare).

/** The flags the dataset views need: the routes, and datasets listed in their Space. */
export const DATASET_FLAGS = ['datasets-in-spaces=on', 'dataset-views=on'];

/** Rows in the bookings table: two full pages of 100 and a short third. */
export const BOOKING_ROWS = 240;

export const DATASET_NAME = 'Room bookings';
export const BOOKINGS_TABLE = 'bookings';
export const SHARED_VIEW = 'Largest first';
/** A board of the bookings by room, West hidden: 60 cards a room, so each column has a second page (CB-469 wave B). */
export const BOARD_VIEW = 'By room';
/** A list of the bookings by title (CB-469 wave B). */
export const LIST_VIEW = 'All bookings';
/** A gallery: a layout the phone still opens on the web. */
export const GALLERY_VIEW = 'Gallery';
/** The board's hidden column. */
export const HIDDEN_ROOM = 'West';

const ROOMS = ['North', 'South', 'East', 'West'];
const PEOPLE = ['Ada', 'Ben', 'Cy', 'Dee', 'Eve'];

/**
 * FEATURE_FLAGS with the dataset views' flags added (a flag named already keeps its value).
 * @param {string | undefined} flags
 */
export function withDatasetFlags(flags) {
    const given = (flags ?? '')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
    const named = new Set(given.map((entry) => entry.split('=')[0]));
    return [...given, ...DATASET_FLAGS.filter((entry) => !named.has(entry.split('=')[0]))].join(',');
}

/**
 * The made-up bookings: ids `bk-0001`…, a title, a room, an amount and a day.
 * @param {number} count
 */
export function bookingRows(count = BOOKING_ROWS) {
    return Array.from({ length: count }, (_, i) => {
        const n = i + 1;
        const day = 1 + (i % 28);
        return {
            id: `bk-${String(n).padStart(4, '0')}`,
            title: `${PEOPLE[i % PEOPLE.length]}'s booking ${n}`,
            room: ROOMS[i % ROOMS.length],
            amount: ((n * 37) % 500) + 10,
            day: `2026-11-${String(day).padStart(2, '0')}`,
        };
    });
}

/**
 * A data API call with a bearer token; throws on an answer that isn't ok.
 * @param {{ port: number }} server @param {string} token
 */
function bearer(server, token) {
    return async (/** @type {string} */ method, /** @type {string} */ path, /** @type {unknown} */ body) => {
        const response = await fetch(`http://127.0.0.1:${server.port}${path}`, {
            method,
            headers: {
                Authorization: `Bearer ${token}`,
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const text = await response.text();
        if (!response.ok) {
            throw new Error(`${method} ${path} on ${server.port}: ${response.status} ${text.slice(0, 300)}`);
        }
        return text ? JSON.parse(text) : null;
    };
}

/**
 * Seeds workspace A's dataset as Ada: a data API token, the company dataset in her Space, its two
 * table, the bookings' rows, then (in her session) the shared view. Returns what the control
 * port needs.
 * @param {{ port: number, letter: string, space: string }} server
 * @param {(method: string, path: string, body?: unknown) => Promise<Response>} ada signedIn's caller
 * @param {(line: string) => void} say
 */
export async function seedDatasets(server, ada, say) {
    const workspace = await (await ada('GET', '/api/workspace')).json();
    const list = Array.isArray(workspace?.spaces) ? workspace.spaces : [];
    const space = list.find((/** @type {{ name: string }} */ entry) => entry.name === server.space);
    if (!space) {
        throw new Error(`${server.letter}: no Space "${server.space}" to put the dataset in.`);
    }
    const { token } = await (
        await ada('POST', '/api/data/api-tokens', {
            name: 'Seed bookings',
            scopes: ['data:read', 'data:write', 'data:admin'],
            days: 30,
        })
    ).json();
    const data = bearer(server, token);
    const dataset = await data('POST', '/api/data/datasets', {
        name: DATASET_NAME,
        description: 'Made-up bookings for the app’s dataset views.',
        sharedSpaceId: space.id,
    });
    const base = `/api/data/datasets/${encodeURIComponent(dataset.id)}`;
    await data('POST', `${base}/tables`, {
        table: BOOKINGS_TABLE,
        columns: [
            { name: 'id', type: 'TEXT', primaryKey: true },
            { name: 'title', type: 'TEXT' },
            { name: 'room', type: 'TEXT' },
            { name: 'amount', type: 'REAL' },
            { name: 'day', type: 'TEXT' },
        ],
    });
    const rows = bookingRows();
    for (let at = 0; at < rows.length; at += 100) {
        await data('POST', `${base}/tables/${BOOKINGS_TABLE}/rows`, { rows: rows.slice(at, at + 100) });
    }
    const views = `${base}/tables/${BOOKINGS_TABLE}/views`;
    const made = await (
        await ada('POST', views, {
            schema: 1,
            definition: {
                schema: 1,
                dataset: dataset.id,
                table: BOOKINGS_TABLE,
                name: SHARED_VIEW,
                layout: 'table',
                query: { sort: [{ field: 'amount', dir: 'desc' }] },
                fields: [{ field: 'title' }, { field: 'room' }, { field: 'amount' }, { field: 'day' }, { field: 'id' }],
                options: {},
                visibility: 'dataset',
            },
        })
    ).json();
    // A board needs a select to group by: the room becomes one (its values are the options' ids),
    // then Ada shares a board of the bookings by room.
    const room = await ada('PUT', `${base}/tables/${BOOKINGS_TABLE}/fields/room`, {
        schema: 1,
        kind: 'select',
        label: 'Room',
        settings: {
            options: ROOMS.map((id, i) => ({ id, label: id, color: ['blue', 'green', 'orange', 'purple'][i] })),
        },
        baseVersion: 0,
    });
    if (!room.ok) {
        throw new Error(`${server.letter}: the room field answered ${room.status}: ${await room.text()}`);
    }
    const board = await (
        await ada('POST', views, {
            schema: 1,
            definition: {
                schema: 1,
                dataset: dataset.id,
                table: BOOKINGS_TABLE,
                name: BOARD_VIEW,
                layout: 'board',
                query: { sort: [{ field: 'amount', dir: 'desc' }] },
                fields: [{ field: 'title' }, { field: 'room' }, { field: 'amount' }],
                options: { groupField: 'room', columns: [{ value: HIDDEN_ROOM, hidden: true }] },
                visibility: 'dataset',
            },
        })
    ).json();
    if (typeof board?.view?.id !== 'string') {
        throw new Error(`${server.letter}: the board view wasn't saved: ${JSON.stringify(board)}`);
    }
    /** @param {string} name @param {string} layout @param {Record<string, unknown>} options @param {unknown} query */
    const share = async (name, layout, options, query) => {
        const saved = await (
            await ada('POST', views, {
                schema: 1,
                definition: {
                    schema: 1,
                    dataset: dataset.id,
                    table: BOOKINGS_TABLE,
                    name,
                    layout,
                    query,
                    fields: [{ field: 'title' }, { field: 'room' }, { field: 'amount' }, { field: 'day' }],
                    options,
                    visibility: 'dataset',
                },
            })
        ).json();
        if (typeof saved?.view?.id !== 'string') {
            throw new Error(`${server.letter}: the ${layout} view wasn't saved: ${JSON.stringify(saved)}`);
        }
        return saved.view.id;
    };
    const listViewId = await share(
        LIST_VIEW,
        'list',
        { titleField: 'title' },
        { sort: [{ field: 'title', dir: 'asc' }] },
    );
    const galleryViewId = await share(GALLERY_VIEW, 'gallery', { titleField: 'title' }, {});
    say(
        `${server.letter}: dataset "${DATASET_NAME}" in "${server.space}" with ${rows.length} bookings; views "${SHARED_VIEW}" (${made.view.id}), "${BOARD_VIEW}" (${board.view.id}), "${LIST_VIEW}" (${listViewId}), "${GALLERY_VIEW}" (${galleryViewId})`,
    );
    return {
        datasetId: dataset.id,
        viewId: made.view.id,
        boardViewId: board.view.id,
        listViewId,
        galleryViewId,
        token,
    };
}

/**
 * The control port's dataset routes, Ada on the web:
 * `POST /web/dataset-view` saves the shared view with another sort (its version goes up, so the
 * phone's save from the version before is a 409 view_conflict);
 * `POST /web/dataset-rows?count=3` changes that many bookings' amounts (new stamps for a reconcile);
 * `POST /web/dataset-delete` deletes the dataset (the phone loses it: 404 dataset_not_found);
 * `POST /web/dataset-board-move` moves the top card of the board's first column (North) to East
 * (a cell edit, so the phone's Move to of that card from North meets a 409 cell_conflict);
 * `GET /web/dataset` the dataset's ids.
 * @param {{ port: number }} server
 * @param {{ datasetId: string, viewId: string, boardViewId: string, listViewId: string, galleryViewId: string, token: string }} seeded
 * @param {(method: string, path: string, body?: unknown) => Promise<{ status: number, body: any }>} web webSession's caller
 */
export function datasetControl(server, seeded, web) {
    const base = `/api/data/datasets/${encodeURIComponent(seeded.datasetId)}/tables/${BOOKINGS_TABLE}`;
    const data = bearer(server, seeded.token);
    let round = 0;
    return async (/** @type {string} */ route, /** @type {URL} */ url) => {
        switch (route) {
            case 'GET /web/dataset':
                return seeded;
            case 'POST /web/dataset-view': {
                const read = await web('GET', `${base}/views/${encodeURIComponent(seeded.viewId)}?schema=1`);
                if (read.status !== 200) {
                    throw new Error(`Reading the view answered ${read.status}.`);
                }
                const view = read.body.view;
                const dir = view.query?.sort?.[0]?.dir === 'desc' ? 'asc' : 'desc';
                const saved = await web('PUT', `${base}/views/${encodeURIComponent(seeded.viewId)}`, {
                    schema: 1,
                    definition: { ...view, query: { ...view.query, sort: [{ field: 'amount', dir }] } },
                    baseVersion: view.version,
                });
                if (saved.status !== 200) {
                    throw new Error(`Saving the view answered ${saved.status}: ${JSON.stringify(saved.body)}`);
                }
                return { version: saved.body.view.version, sort: dir };
            }
            case 'POST /web/dataset-rows': {
                const count = Math.min(50, Math.max(1, Number(url.searchParams.get('count') ?? 3) || 3));
                round++;
                const rows = bookingRows(count).map((row) => ({ ...row, amount: row.amount + round * 1000 }));
                await data('POST', `${base}/rows`, { rows, key: ['id'] });
                return { changed: rows.map((row) => row.id) };
            }
            case 'POST /web/dataset-board-move': {
                // Ada moves the card the phone's board shows first (North's top card, by amount) to East.
                const views = `${base}/views/${encodeURIComponent(seeded.boardViewId)}`;
                const read = await web('POST', `${views}/rows`, { schema: 1, group: 'North', limit: 1 });
                const card = read.body?.rows?.[0];
                if (read.status !== 200 || card === undefined) {
                    throw new Error(`Reading the board's North column answered ${read.status}.`);
                }
                const moved = await web('PATCH', `${base}/rows/${encodeURIComponent(card.key)}`, {
                    schema: 1,
                    field: 'room',
                    from: 'North',
                    to: 'East',
                });
                if (moved.status !== 200) {
                    throw new Error(`Moving the card answered ${moved.status}: ${JSON.stringify(moved.body)}`);
                }
                return { key: card.key, title: card.values.title, room: 'East' };
            }
            case 'POST /web/dataset-delete': {
                // Ada deletes the dataset on the web: every read of it answers 404 dataset_not_found.
                const deleted = await web('DELETE', `/api/data/datasets/${encodeURIComponent(seeded.datasetId)}`, {});
                if (deleted.status !== 200) {
                    throw new Error(`Deleting the dataset answered ${deleted.status}: ${JSON.stringify(deleted.body)}`);
                }
                return { deleted: seeded.datasetId };
            }
            default:
                return undefined;
        }
    };
}
