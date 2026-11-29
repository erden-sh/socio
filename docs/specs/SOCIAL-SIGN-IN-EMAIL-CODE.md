# Google and Apple sign-in: the email code

This is how the Socio app and the website finish a Google or Apple sign-in when no account here has linked that Google or Apple account yet, and the provider isn't the authority for the address. The schemas live in `packages/shared/src/device-sign-in.ts` (app) and `packages/shared/src/web-social.ts` (website). The server side is `src/server/auth/social-sign-in.ts`, and the rule itself is in `src/server/auth/social-auto-link.ts`.

## When a code is asked for

A sign-in finds no link for the provider's subject, and every automatic-link rule holds (docs/SETUP.md, Google and Apple sign-in):

- the statement's email is verified and equals the account's (case aside);
- the account's own email is verified;
- exactly one active person's account has it, with no other subject of that provider linked and none pending;
- the server can send email;
- the access policy allows the provider.

The one exception is the provider's authority:

- **Authoritative** (Google for gmail.com and googlemail.com, or a Google Workspace `hd` equal to the domain; Apple for icloud.com, me.com and mac.com): the link is made after a notice email, as before.
- **Anything else**: a code is emailed instead, if the client can take one. A client that can't gets `not_linked`, as before.
- **An Apple private relay address** never qualifies, in either case.

The code is 6 digits. Only its SHA-256 (with the challenge) is stored. It works for 10 minutes, and 5 wrong tries kill the challenge. The email doubles as the notice: "Enter this code to add Google (or Apple) sign-in to your Socio account. If this wasn't you, ignore this email." Until the code is checked, the link is only pending (`auth_social_pending_link`), and no sign-in reads that table.

## The app

1. **Capability.** The workspace manifest's `methods.socialEmailCode` is `true` when this server can send a code. Missing, on older servers, means `false`.
2. **Redeem.** `POST /api/auth/device/social/redeem` takes an optional `emailCode: true`. Send it only when the manifest says `socialEmailCode`: the body is strict, so an older server refuses an unknown field. Without the flag, the answers are unchanged (`not_linked` 404 here).
3. **The new answer**, 202, with no session cookie:

    ```json
    {
        "code": "email_code_sent",
        "challenge": "<43 base64url characters>",
        "provider": "google",
        "email": "a•••@example.com",
        "expiresAt": "<ISO time>"
    }
    ```

    The challenge is bound to the redeem's `installId`. From any other install, it's as if it didn't exist.

4. **Verify.** `POST /api/auth/device/social/code/verify` takes `{ challenge, code, installId }`, where `code` is 6 digits. On success it answers 200 `{ deviceId }` with the session cookie, like the redeem; the session's method is `google` or `apple`, and the device is the one the redeem described. Refusals are `{ error, code }`:
    - `code_invalid` 400: a wrong code, with tries left.
    - `code_expired` 400: expired, used, tried 5 times, or not this install's.
    - `too_many` 429.
    - `method_off` 403: the policy turned the provider off meanwhile.
    - `not_linked` 404: the account changed meanwhile (its email, deactivated, verification, another link).
    - `deactivated` 403.
5. **Resend.** `POST /api/auth/device/social/code/resend` takes `{ challenge, installId }` and emails a new code. It answers 200 `{ provider, email, expiresAt }`. The old code stops working, and the tries so far still count. It allows at most 3 emails per challenge, at least 30 seconds apart; beyond that it's `too_many` 429. `code_expired` 400 means the challenge is dead.
6. **Code entry.** The app should auto-submit on the 6th digit or a paste, with no submit button.

## The website

The return from Socio's sign-in page redirects to `next` with `?social_code=<challenge>`. It also sets `__Host-socio-social-code` (`socio-social-code` without https): HttpOnly, `SameSite=Strict`, 10 minutes, with only its hash stored. That cookie binds the challenge to the browser, so the challenge alone works in no other browser.

- `GET /api/auth/web/social/code?challenge=` answers `{ provider, email, expiresAt }` for the code screen.
- `POST /api/auth/web/social/code` takes `{ challenge, code }` and answers `{ next }` with the session cookie, clearing the code cookie. Refusals are as for the app.
- `POST /api/auth/web/social/code/resend` takes `{ challenge }`; limits are as for the app. A new code also renews the code cookie, so its Max-Age matches the challenge's new expiry.

## Limits

- **Per client address:** 5 code emails per 10 minutes, counted before each email goes out. The budget covers every code email, the first one of a sign-in and each new one, and the app and the website share it. Once it's spent, the app's redeem and resend answer `too_many` 429 with `Retry-After: 600`, and the website's sign-in comes back with `?error=social_too_many`. Code checks allow 10 a minute, on the app and on the website.
- **Per account:** 6 code emails an hour and 15 checks per 10 minutes, across challenges.
- **Logs:** they never carry an address, a code, a challenge or a subject.
