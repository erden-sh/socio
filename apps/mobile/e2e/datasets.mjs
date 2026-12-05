// Dataset views on the e2e servers (servers.mjs `--datasets`, CB-469 step 8):
// workspace A gets a company dataset in Ada's Space, made up through the data
// API as an admin's script would (a data API token of Ada's, never the
// workspace's real data): a "bookings" table with enough rows for three pages
// of a table view and a shared view sorted by amount (an analytical table
// needs a service plugin, so the unit tests cover those). The `dataset-views` and
// `datasets-in-spaces` flags go on for every workspace (an internal deployment).
// Ada also shares a list ("All bookings"), a board by room ("By room", its West
// column hidden), a gallery ("Gallery", covered by the bookings' photo field:
// four made-up pictures, a PDF and empty ones) and a calendar ("Calendar", by
// the bookings' day, a date field; its days are in November 2026).
// The control port then plays Ada on the web (`datasetControl`): saving the
// shared view (so the phone's own save meets a 409 view_conflict) and changing
// rows (so a reopen's reconcile has stamps to compare).

import { crc32, deflateSync } from 'node:zlib';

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
/** A gallery by the bookings' photo field (CB-469 wave C). */
export const GALLERY_VIEW = 'Gallery';
/** A calendar of the bookings by their day (CB-469 wave C). */
export const CALENDAR_VIEW = 'Calendar';
/** The bookings with a picture for a cover, one a room, in key order (the gallery's): bk-0001 to bk-0004. */
export const PHOTO_ROWS = 4;
/** The booking whose photo field holds a PDF: the gallery's placeholder, as the empty ones. */
export const PDF_ROW = 'bk-0005';
/** The board's hidden column. */
export const HIDDEN_ROOM = 'West';

const ROOMS = ['North', 'South', 'East', 'West'];
/** Each room's picture's two colors, top left to bottom right. */
const ROOM_COLORS = [
    [
        [37, 99, 235],
        [125, 211, 252],
    ],
    [
        [22, 163, 74],
        [190, 242, 100],
    ],
    [
        [234, 88, 12],
        [253, 224, 71],
    ],
    [
        [147, 51, 234],
        [244, 114, 182],
    ],
];

/**
 * A made-up picture: a PNG of a two-color gradient, `width` by `height`, made here (no file in the
 * repository, nothing of anyone's).
 * @param {number[][]} colors @param {number} [width] @param {number} [height]
 */
export function gradientPng(colors, width = 160, height = 120) {
    const [from, to] = colors;
    const raw = Buffer.alloc((width * 3 + 1) * height);
    for (let y = 0; y < height; y++) {
        const row = y * (width * 3 + 1);
        raw[row] = 0;
        for (let x = 0; x < width; x++) {
            const t = (x / width + y / height) / 2;
            for (let c = 0; c < 3; c++) {
                raw[row + 1 + x * 3 + c] = Math.round(from[c] + (to[c] - from[c]) * t);
            }
        }
    }
    const chunk = (/** @type {string} */ type, /** @type {Buffer} */ data) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(data.length, 0);
        head.write(type, 4, 'ascii');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
        return Buffer.concat([head, data, crc]);
    };
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 2;
    return new Uint8Array(
        Buffer.concat([
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
            chunk('IHDR', header),
            chunk('IDAT', deflateSync(raw)),
            chunk('IEND', Buffer.alloc(0)),
        ]),
    );
}

/** A one-page PDF with no content: a file a dataset takes that is no picture. */
const PDF = new TextEncoder().encode(
    '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);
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
            { name: 'photo', type: 'TEXT' },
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
    // The day becomes a date (a calendar's field) and the photo a file field (a gallery's cover).
    for (const [name, kind] of [
        ['day', 'date'],
        ['photo', 'file'],
    ]) {
        const field = await ada('PUT', `${base}/tables/${BOOKINGS_TABLE}/fields/${name}`, {
            schema: 1,
            kind,
            settings: {},
            baseVersion: 0,
        });
        if (!field.ok) {
            throw new Error(`${server.letter}: the ${name} field answered ${field.status}: ${await field.text()}`);
        }
    }
    const listViewId = await share(
        LIST_VIEW,
        'list',
        { titleField: 'title' },
        { sort: [{ field: 'title', dir: 'asc' }] },
    );
    const galleryViewId = await share(GALLERY_VIEW, 'gallery', { titleField: 'title', cardCover: 'photo' }, {});
    const calendarViewId = await share(CALENDAR_VIEW, 'calendar', { titleField: 'title', dateField: 'day' }, {});
    // Ada adds the pictures as on the web: an upload into the dataset's files, then each booking's
    // photo written as a cell edit (the server checks the file is the dataset's).
    const upload = async (/** @type {Uint8Array} */ bytes, /** @type {string} */ name) => {
        const answer = await (
            await ada('POST', `${base}/files?schema=1`, bytes, { 'X-CB-Upload': '1', 'X-File-Name': name })
        ).json();
        if (typeof answer?.file?.id !== 'string') {
            throw new Error(`${server.letter}: the upload of ${name} answered ${JSON.stringify(answer)}`);
        }
        return answer.file.id;
    };
    const photos = [];
    for (let i = 0; i < PHOTO_ROWS; i++) {
        photos.push(await upload(gradientPng(ROOM_COLORS[i]), `${ROOMS[i].toLowerCase()}-room.png`));
    }
    const pdf = await upload(PDF, 'floor-plan.pdf');
    const covers = await (
        await ada('POST', `${views}/${encodeURIComponent(galleryViewId)}/rows`, { schema: 1, limit: PHOTO_ROWS + 1 })
    ).json();
    const cards = Array.isArray(covers?.rows) ? covers.rows : [];
    if (cards.length !== PHOTO_ROWS + 1 || cards[PHOTO_ROWS].values.id !== PDF_ROW) {
        throw new Error(`${server.letter}: the gallery's first cards aren't the bookings expected.`);
    }
    for (const [i, card] of cards.entries()) {
        await ada('PATCH', `${base}/tables/${BOOKINGS_TABLE}/rows/${encodeURIComponent(card.key)}`, {
            schema: 1,
            field: 'photo',
            from: null,
            to: [i < PHOTO_ROWS ? photos[i] : pdf],
        });
    }
    say(
        `${server.letter}: dataset "${DATASET_NAME}" in "${server.space}" with ${rows.length} bookings; views "${SHARED_VIEW}" (${made.view.id}), "${BOARD_VIEW}" (${board.view.id}), "${LIST_VIEW}" (${listViewId}), "${GALLERY_VIEW}" (${galleryViewId}, ${photos.length} pictures and a PDF), "${CALENDAR_VIEW}" (${calendarViewId})`,
    );
    return {
        datasetId: dataset.id,
        viewId: made.view.id,
        boardViewId: board.view.id,
        listViewId,
        galleryViewId,
        calendarViewId,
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
 * @param {{ datasetId: string, viewId: string, boardViewId: string, listViewId: string, galleryViewId: string, calendarViewId: string, token: string }} seeded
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
