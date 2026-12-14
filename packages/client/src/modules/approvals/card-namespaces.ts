/**
 * The words an approval card and the chat's approval bar show: their own
 * (`approvals.card`) and a socio access request's (`settings.shared`, the
 * card body and the bar's Allow label), and what each capability lets a
 * socio do (`approvals.capabilities`, "create datasets"). The Approvals
 * pages inline them; elsewhere (a chat) they load on demand, and the card
 * or bar renders nothing until all are in.
 */
export const APPROVAL_CARD_NAMESPACES = ['approvals.card', 'settings.shared', 'approvals.capabilities'] as const;
