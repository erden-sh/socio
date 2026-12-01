/**
 * The words an approval card and the chat's approval bar show: their own
 * (`approvals.card`) and a socio access request's (`settings.shared`, the
 * card body and the bar's Allow label). The Approvals pages inline both;
 * elsewhere (a chat) they load on demand, and the card or bar renders
 * nothing until both are in.
 */
export const APPROVAL_CARD_NAMESPACES = ['approvals.card', 'settings.shared'] as const;
