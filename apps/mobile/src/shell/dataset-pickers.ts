import { CAMERA_DENIED, PICK_FAILED, PICK_LINES, type PickSource, removeLabel } from '../chat/attachment-tray';
import { ACTIONS } from '../chat/long-press';
import { datasets, rooms, type Words } from '../i18n/words';

// The words of a dataset cell's pickers (screens/dataset-pickers.tsx), with no React Native, so
// tests/i18n runs them under Node: `app.datasets` keys (`pickers.*`), and the app's own where they
// say the same thing (the attach menu's Photos, Camera and Files and its refusals, a file's Remove,
// the room people picker's search field and loading line, the frame's Done). A field's label, a
// person's name, a file's name and what was typed are data.

/** The person picker's search field's label: "Search people for Owner". */
export const searchPeopleLabel = (field: string): Words => datasets('pickers.search-people', { field });
/** Its placeholder. */
export const SEARCH_PEOPLE = rooms('new.search-people');
export const LOADING_PEOPLE = rooms('new.loading-people');
/** The directory has no one to offer. */
export const NO_ONE_YET = datasets('pickers.no-one-yet');
/** "No one matches “ad”." */
export const noOneMatches = (query: string): Words => datasets('pickers.no-one-matches', { query });
/** A picker row's label for a screen reader, its note after the name: "Bo, Deactivated". */
export const personLabel = (name: string, note: Words): Words => datasets('pickers.person-label', { name, note });
/** The hint on a deactivated person the cell holds: a tap removes them. */
export const REMOVES_THEM = datasets('pickers.removes-them');
export const PICKER_DONE = ACTIONS.done;

export const NO_FILES = datasets('pickers.no-files');
/** A file the cell names that the page's files don't hold. */
export const FILE_NOT_AVAILABLE = datasets('pickers.file-not-available');
/** A file chip's Remove: "Remove report.pdf". */
export const removeFileLabel = removeLabel;
/** Add file's label for a screen reader: "Add a file to Receipts". */
export const addFileLabel = (field: string): Words => datasets('pickers.add-file-label', { field });
/** The Add file menu's title. */
export const ADD_FILE_TITLE = datasets('pickers.add-file-title');
export const ADD_FILE = datasets('pickers.add-file');
export const UPLOADING = datasets('pickers.uploading');

/** Why nothing was uploaded: the camera isn't allowed, or the picker or the upload threw. */
export const UPLOAD_COPY = { denied: CAMERA_DENIED, failed: PICK_FAILED } as const;

/** Add file's choices, the attach menu's own (`PICK_LINES`), with each one's SF Symbol. */
export const PICK_CHOICES: readonly { readonly name: PickSource; readonly label: Words; readonly icon: string }[] = [
    { name: 'photos', label: PICK_LINES.photos, icon: 'photo.on.rectangle' },
    { name: 'camera', label: PICK_LINES.camera, icon: 'camera' },
    { name: 'files', label: PICK_LINES.files, icon: 'folder' },
];
