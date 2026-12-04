/**
 * The error codes the server sent before codes were named by feature
 * (docs/I18N.md, "Error codes"), inventoried 2026-11-30 with where each is
 * sent. Installed apps and older web builds compare some of them, so they stay
 * byte-identical on the wire: never renamed or reworded. Each has a key in the
 * `errors` namespace (`errorKey`), an alias with the same id. Some mean
 * different things in different features (`archived`, `last_admin`,
 * `not_found`, `read_only`…); their translations say what is true in all of
 * them, and the server's English stays exact in en-US.
 *
 * Better Auth's own codes (`INVALID_EMAIL_OR_PASSWORD`, `USER_ALREADY_EXISTS`…),
 * which /api/auth passes through as `{ error, code }`, aren't listed: they come
 * and go with the library's version. They show the server's English.
 * The dataset views' refusal codes (`VIEW_WRITE_CODES`, CB-451) are listed
 * too: the view contract fixed them bare, and the mobile app compares them.
 *
 * `tests/error-codes.test.ts` holds the list to the source and the dictionary.
 */
export const EXISTING_ERROR_CODES = [
    'BANNED_USER', // auth/better-auth.ts, auth/device-sign-in.ts
    'METHOD_OFF', // auth/better-auth.ts
    'already_left', // auth/better-auth.ts
    'already_linked_other', // auth/better-auth.ts, auth/social-sign-in.ts
    'archived', // context/pin-routes.ts, context/reaction-routes.ts, context/steering-routes.ts, rooms/routes.ts, rooms/telegram-routes.ts, workspace/workspace-routes.ts
    'bad_key', // composition/http/service-accounts.ts
    'bad_token', // agents/mcp.ts
    'busy', // domains/routes.ts, updates/routes.ts
    'cell_conflict', // dataspace/table-views.ts (the view contract, CB-451)
    'client_update_required', // updates/client-compat.ts
    'code_expired', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts
    'code_invalid', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts, auth/web-social-sign-in.ts
    'confirm_required', // updates/routes.ts
    'conflict', // context/pin-routes.ts, context/steering-routes.ts, rooms/routes.ts, rooms/telegram-routes.ts, workspace/workspace-routes.ts
    'covered', // domains/routes.ts
    'cycle_rate', // composition/app/turns.ts, context/steering-routes.ts
    'deactivated', // auth/better-auth.ts, auth/device-sign-in.ts, auth/mock.ts, auth/social-sign-in.ts, auth/web-social-sign-in.ts, composition/http/auth.ts
    'delivered', // context/steering-routes.ts
    'denied', // auth/better-auth.ts, auth/device-sign-in.ts
    'device_revoked', // auth/mock.ts, composition/http/auth.ts
    'disclosure', // rooms/routes.ts, rooms/telegram-routes.ts
    'draining', // runtime/shutdown.ts
    'expect_changes', // dataspace/routes.ts
    'expired', // rooms/routes.ts
    'field_conflict', // dataspace/routes.ts, dataspace/space.ts
    'file_too_large', // dataspace/routes.ts (the view contract, CB-451)
    'insufficient_scope', // agents/mcp.ts
    'invalid', // context/pin-routes.ts, dataspace/routes.ts, dataspace/space.ts, rooms/notice-routes.ts, rooms/routes.ts, rooms/telegram-routes.ts, updates/routes.ts
    'invalid_hostname', // domains/routes.ts
    'invalid_title', // rooms/routes.ts
    'invalid_token', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts
    'key_taken', // dataspace/table-views.ts (the view contract, CB-451)
    'last_admin', // auth/better-auth.ts, rooms/routes.ts
    'last_method', // auth/better-auth.ts, auth/social-sign-in.ts
    'method_off', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts, auth/web-social-sign-in.ts
    'no_access', // dataspace/routes.ts
    'no_backups', // updates/routes.ts
    'no_feed', // updates/routes.ts
    'nonce_invalid', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts
    'not_admin', // context/pin-routes.ts, context/steering-routes.ts, rooms/routes.ts, rooms/telegram-routes.ts, workspace/workspace-routes.ts
    'not_allowed_yet', // auth/better-auth.ts, auth/device-sign-in.ts
    'not_authorized', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts, auth/web-social-sign-in.ts
    'not_configured', // domains/routes.ts, updates/routes.ts
    'not_convertible', // rooms/routes.ts
    'not_eligible', // rooms/routes.ts, rooms/telegram-routes.ts
    'not_found', // context/pin-routes.ts, context/steering-routes.ts, rooms/notice-routes.ts, rooms/read-state.ts, rooms/routes.ts, rooms/telegram-routes.ts, workspace/workspace-routes.ts
    'not_initiator', // composition/app/turns.ts
    'not_linked', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts, auth/web-social-sign-in.ts
    'not_managed', // domains/routes.ts
    'not_newer', // updates/routes.ts
    'options_in_use', // dataspace/routes.ts, dataspace/space.ts
    'outside_zone', // domains/routes.ts
    'page_changed', // pages/page-routes.ts
    'personal_socio', // rooms/routes.ts
    'provider_unavailable', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts, auth/web-social-sign-in.ts
    'queue_full', // context/steering-routes.ts
    'quota', // context/pin-routes.ts
    'raised', // rooms/routes.ts
    'read_only', // context/pin-routes.ts, context/reaction-routes.ts, context/steering-routes.ts, dataspace/routes.ts, dataspace/space.ts, rooms/routes.ts, rooms/telegram-routes.ts, workspace/workspa
    'rooms_off', // context/pin-routes.ts, context/reaction-routes.ts, context/steering-routes.ts, rooms/routes.ts, rooms/telegram-routes.ts, workspace/workspace-routes.ts
    'row_gone', // dataspace/table-views.ts (the view contract, CB-451)
    'scheduled_tasks', // rooms/routes.ts
    'scope', // composition/http/service-accounts.ts
    'session_ended', // auth/better-auth.ts, auth/mock.ts, composition/http/auth.ts
    'session_expired', // auth/mock.ts, composition/http/auth.ts
    'sign_in', // agents/mcp.ts, auth/better-auth.ts, composition/http/auth.ts
    'thread_running', // composition/app/turns.ts
    'too_many', // auth/better-auth.ts, auth/device-sign-in.ts, auth/social-sign-in.ts, auth/web-social-sign-in.ts
    'too_many_rows', // dataspace/table-views.ts (the view contract, CB-451)
    'unavailable', // cloud/routes.ts
    'unknown_release', // updates/routes.ts
    'unsupported_file', // dataspace/space.ts (the view contract, CB-451)
    'updater_unavailable', // updates/routes.ts
    'usage_hidden', // rooms/routes.ts
    'wrong_variant', // auth/better-auth.ts, auth/device-sign-in.ts
] as const;

export type ExistingErrorCode = (typeof EXISTING_ERROR_CODES)[number];
