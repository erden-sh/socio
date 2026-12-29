/** What the HTTP edge knows of Erden projects. */

/** Making a project and saving one, whose routes set their own body limit (`routes.ts`): POST the first, PUT the other. */
export const ERDEN_CREATE_PATH = /^\/api\/erden\/projects$/;
export const ERDEN_SAVE_PATH = /^\/api\/erden\/projects\/[^/]+$/;
