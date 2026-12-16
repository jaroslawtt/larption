# Authentication: sessions, sign-in, password reset, Google

> Sessions and cookie, the return path `next`, sign-in, password reset and the sign-in limits, Google sign-in (backend, interface, settings) and its verification. Moved out of the root `CLAUDE.md` unchanged; add new text about this area here.

Verification of google-sign-in (ticket google-sign-in/07; ADR-0026).
`google-sign-in-process.test.ts` (in `backend/src/packages/google-sign-in/`)
starts two separate backend processes on `driftless_test` (an
`ATTACHMENTS_DIR` of their own, `NODE_ENV=development` so the mailer is the
SMTP one, output captured) under advisory locks 5005004, 5005003 and 5005002,
in that order, let go when each first answers: one with `GOOGLE_*` pointing at
the fake OpenID provider (`createFakeOidcProvider()`, started in the test's own
process on 127.0.0.1), one with none. **It needs Mailpit** (`docker compose up
-d`; `MAILPIT_URL` overrides `http://127.0.0.1:8025`), read through its HTTP
API for the run's own recipients (`google-sign-in-process-<run>-`) only. The
calls are those of the frontend's route handlers: `POST /auth/google/authorization`,
the provider's `authorize(url)`, then `POST /auth/google` (and, for the
settings, `POST /account/google/pending`), driven with HTTP and y-websocket
clients (closes 4401). It covers: with no `GOOGLE_*` `GET /auth/google` is
`{ enabled: false }` and every other Google route 404; a new address 201 with
no password (`hasPassword` false, the identity row, password sign-in the 401
of an unknown address), and the same `sub` 200 into the same account after the
account's address was changed; a bad nonce, `aud`, issuer, signature, key,
`alg` (none and HS256), expiry, a missing nonce, a client nonce or PKCE
verifier that is not the token's, `email_verified: false` (422) and a failing
provider (502), each with no session, no user and no identity; a taken
address as 409 `link-required` with nothing written, the link's wrong password
the 401 body of sign-in, the right one a session and the `google-linked` mail
with the masked address, the link spent (404 `link-expired`), "Forgot
password?" the ordinary reset mail, and the three 409s of the link
(`already-linked`, `account-changed`, `identity-taken`) with nothing written;
an account with no password refusing the email change, the deletion, the
password change and the disconnect with 409 `password-required`, writing
nothing, and "Set a password" by mail (the link from Mailpit sets it, ends the
session and closes its connection with 4401, works once, a second request is
409 `password-already-set`); the link in the settings (pending, wrong
password 403, then the password) and the disconnect (wrong password 403, then
204: the other session's connection closed with 4401, the current one alive,
`google-linked` and `google-unlinked` mails, a second disconnect 409
`not-linked`); the deletion of the account removing its identity; and the
limiters: 429 with `Retry-After` on `authorization` (60 a minute per address),
`POST /auth/google` and `link` (the shared sign-in address bucket of 20) and on
`/account/google/pending` (the profile bucket) and `link` / `disconnect` (the
shared password bucket). At the end every mail of the run is checked (one
recipient, the account's own address, no Cc or Bcc, no Google name, subject,
address or code) and so is everything the two processes printed (no code,
token, `sub`, address or name; the captured output holds the
`id-token-rejected` event, so the capture works). `pnpm e2e:google-sign-in`
(Playwright, `e2e/google-sign-in/`, not part of `pnpm test`, the gate or CI;
ports 3100/3101 as `e2e:history` (`E2E_FRONTEND_PORT` / `E2E_BACKEND_PORT`),
the fake provider as its own process on 3102 (`E2E_GOOGLE_PORT`, the script of
`pnpm --filter @driftless/backend google:fake-provider`), the backend's mail
to Mailpit, users `e2e-google-sign-in-<tag>-`, deleted at the end by
`backend/src/scripts/e2e-google-sign-in-database.ts`; screenshots in
`e2e/google-sign-in/results/`) runs six tests in order: "Continue with Google"
on `/sign-up` after another user signed in with the form (documents open,
`meta.lastUser` of `driftless-local-copies` and the session marker of
`driftless-offline` name the new user, the account has no password) and the same
Google signing in again to the same account; an address that has a password
(the link screen names it, Cancel deletes the `google-link` cookie, a wrong
password is an alert, the right one signs in, the `google-linked` mail); the
provider's `access_denied` (`google-cancelled`) and a tampered `state` on the
callback (`google-failed`, no session); `/settings` of an account with no
password ("Set a password first" in Email and Delete account, "Email me a
link", the mail's link opened in a browser with nobody signed in, the new
password signing in, the first session ended); `/settings` of an account with a
password (Connect Google through the flow and the password, "Google: <address>",
Disconnect by the password, "Not connected", the other session's token 401);
and the mails of the run (one recipient each, no Google name, address or
`sub`). Google off in the browser (no buttons) is not run: it needs a second
frontend and backend, and the process test holds the backend's side. Known
limit found there: a signed-in browser that opens a "Set a password" link and
confirms it goes to `/sign-in` with no `status` line, since its own session was
ended by the confirmation and the proxy redirects it on first.

Password reset and the sign-in limits (ADR-0024, decisions 1, 3-8; ticket
account/03; `backend/src/packages/password-reset/`, migration `0020`). Table
`password_reset_tokens` (`id`, `user_id` cascade, `token_hash` unique,
`expires_at`, `created_at`): a token is `Token.generate()` (32 bytes,
base64url), only its SHA-256 is stored, it lives one hour
(`PASSWORD_RESET_TOKEN_LIFETIME_MS`) and works once. Two routes of the `auth`
controller take no session, bodies `z.strictObject` up to 4 KiB (413 before
the read, 422 off the schema): `POST /auth/password-reset/request { email }`
always answers 202 `{ message: "If an account exists for this address, we
sent a link" }` (`AuthMessage.PASSWORD_RESET_REQUESTED`); for an unknown
address `PasswordResetService.request` does the same lookup and makes a token
and its hash, but writes and sends nothing; for a known one it deletes the
user's earlier tokens, inserts the new one in one transaction and, after the
commit, sends the `password-reset` mail through `notifyDetached` with the link
`FRONTEND_ORIGIN/reset-password#token=<token>` (the token only in the fragment:
no server log, no `Referer`). `POST /auth/password-reset/confirm { token,
password }` (password by the sign-up rules, `userNewPasswordValidationSchema`,
shared with sign-up) answers 204; an unknown, expired and used token are one 400
`{ code: "invalid-token", message }` (`PasswordResetErrorCode`). It checks the
token with one read before argon2id hashes the password, then in one
transaction deletes the token (`consume`: `DELETE … WHERE token_hash AND
expires_at > now RETURNING user_id`, so a token taken twice at once works once),
sets the hash (`UserRepository.updatePasswordHash`), deletes the user's other
tokens and every session (`SessionService.revokeAllOfUser`: `DELETE …
RETURNING token_hash`); after the commit `announceRevoked` calls
`onSessionRevoked` for each hash (the room registry closes their connections
with 4401; a throwing listener is logged and the rest are still told) and the
`password-changed` mail goes to the account's address. Nobody is signed in.
Mails are plain text and never name the person. **Rate limits**
(`RateLimiter` and `ProcessRateLimiter`, `backend/src/libs/packages/rate-limiter/`,
moved from `notifications` and given a window: `{ limit, windowMs, now }`, a
bucket per key refilled evenly, `retryAfterSeconds` = window / limit; the
process one writes one `console.warn` a window, a fixed text, when it is
empty; `RateLimitedError` → 429 `{ message: "Too many attempts. Try again
later." }` with `Retry-After`): reset request 10 an hour per client address
(429, `Retry-After: 360`), 3 an hour per normalized email and 1000 an hour per
process (both answer the same 202 and write and send nothing, so the earlier
link keeps working; the process one is spent only by a mail that would go
out); reset confirm 10 a minute per client address (429, `Retry-After: 6`)
and 600 a minute per process (a warning, never a refusal); sign-in 20 per 15
minutes per client address (`Retry-After: 45`), 10 per 15 minutes per
normalized email (`Retry-After: 90`), checked after the 422 and before the
password, and 3000 an hour per process (a warning only); the 401 of a wrong
password is unchanged. Limits live in `PasswordResetLimit` and `SignInLimit`;
the services take `limits` and `now` for tests. **The client address**: the
backend sees only the Next server, so the sign-in, sign-up and reset actions
send `X-Driftless-Client-Address` (the first address of the request's
`X-Forwarded-For`, which Next sets from the socket when no proxy did) and
`X-Driftless-User-Agent` (at most 512 characters; the new session keeps it,
"Account settings" below) through `getForwardedClientHeaders` (`frontend/src/packages/users/libs/helpers/`,
`AuthForwardedHeader` in shared). The backend reads the address with
`getClientAddress`: trimmed, lower-cased, printable ASCII up to 64
characters, else `unknown`, one shared bucket. The address is a key in
memory only, never stored or logged, and anyone can forge it while no trusted
proxy in front of Next sets `X-Forwarded-For` (an accepted limit of ADR-0024,
decision 7). **Pages**: `/forgot-password` (`AppRoute.FORGOT_PASSWORD`,
signed-out in `APP_ROUTE_ACCESS`; `ForgotPasswordForm`) sends
`userPasswordResetRequestAction` and shows the one sentence ("… It works for an
hour.") whatever the address; a 429 or a failure stays in the form with the
address kept. `/reset-password` (`AppRoute.RESET_PASSWORD`, open to everyone:
a link may be opened where someone is signed in) answers with
`Referrer-Policy: no-referrer` (`next.config.ts` `headers`, and
`metadata.referrer`); `ResetPasswordForm` renders "Checking the link…" on
the server and in the first browser render, reads `#token=` after mount
through `useSyncExternalStore` (a store per mounted form), takes the fragment
out of the address bar with `history.replaceState`, and sends the token only in
`userPasswordResetConfirmAction`'s body; no or a malformed token, or the
backend's `invalid-token`, shows "This link is invalid or has expired. Request
a new one." with a link to `/forgot-password`; success goes to
`/sign-in?status=password-changed`, where the page says "Password changed.
Sign in with the new password." (`SIGN_IN_STATUS_MESSAGES`). Both pages use
the sign-in aside.

Google sign-in on the backend (ADR-0026; ticket google-sign-in/02; the interface is "Google sign-in in the interface" below;
`backend/src/packages/google-sign-in/`, `backend/src/libs/packages/oidc-client/`,
`backend/src/libs/packages/fake-oidc-provider/`; migration `0023`). Table
`user_identities` (`user_id` cascades on user delete, `provider` `google` by a
check, `subject` the provider's `sub`, `email` the address Google reported at
the link, checks on all three; unique `(provider, subject)` and unique
`(user_id, provider)`, so a Google subject belongs to one account and an
account has one Google identity). **`users.password_hash` is nullable**: an
account made through Google has no password. `UserEntity.getPasswordHash()`
answers `string | null` and `hasPassword()` says which; `GET /auth/me` carries
`hasPassword`. Four places read the hash and none lets `null` reach
`encrypt.verify`: password sign-in (a `null` hash is verified against
`DUMMY_PASSWORD_HASH` like an unknown email, a match with it never counts, so the
answer and the timing are a plain 401), and `POST /account/password`,
`POST /account/email` and `POST /account/delete`, which answer 409 `{ code:
"password-required" }` (`AccountErrorCode.PASSWORD_REQUIRED`) right after the
429 and the read of the user, before `same-email` and `email-mismatch`, and write
nothing. Environment (Zod): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (both or
neither: one alone stops the start) and `GOOGLE_ISSUER` (default
`https://accounts.google.com`; https with no trailing slash, query or fragment,
http only outside production, which is how the fake provider is used); all
empty means Google is off and `config.google` is `null`; the redirect URI is
`FRONTEND_ORIGIN` + `/api/auth/google/callback`. Off, `GET /auth/google` answers
`{ enabled: false }` and the other two routes 404. Routes of the `auth`
controller: `GET /auth/google` (`{ enabled }`), `POST /auth/google/authorization
{ state, nonce, codeChallenge }` → `{ url }` (the authorization URL; the PKCE
verifier stays with Next) and `POST /auth/google { code, codeVerifier, nonce }`;
bodies `z.strictObject`, 4 KiB. Order of refusals: 404 (off), 413, 422, 429 (the
sign-in buckets of password sign-in, **shared**: `createSignInLimiters`, per
client address and per normalized email), the provider's errors (502
`google-unavailable`, 401 `google-rejected`, 422 `email-unverified`), then the
database. Outcomes of `POST /auth/google`: a known `sub` signs in (200, even if
the account's address changed since); a new address makes the user with no
password, the identity and the session in one transaction (201); an address
taken by an account that has no Google identity is 409 `link-required` with
`{ linkToken, email }` and nothing written (ticket 03 spends the token); one
taken by an account with another Google identity is 409 `already-linked`. Two
sign-ins racing for one new address end on the unique indexes and are re-read:
the loser gets `already-linked` or `link-required` by what the winner is, never
a 500. `OidcClient` (`openid-client` 6.9.0, pinned) discovers the issuer (cached
an hour, one request in flight), calls `enableNonRepudiationChecks` in that one
place (without it a forged signature is accepted; tests push `bad-signature` and
`unknown-kid` through the real exchange), exchanges the code with PKCE, and
checks `iss`, `aud`/`azp`, `exp` (60 s tolerance), `nonce`, `alg` and
`email_verified`; the library's JWKS cache is 300 s. `PendingLinkStore` keeps a
pending link in memory only: keyed by the SHA-256 of the token, 10 minutes, one
use, one entry per `(kind, subject)`, at most 1000. Logs hold an event name and
a reason, never a code, token, `sub`, email or name. **The fake provider**
(`createFakeOidcProvider`, a `Bun.serve` on 127.0.0.1) serves discovery,
`/authorize`, `/token`, `/jwks` and `/__control/*`, signs with a key made at
start and can be told to misbehave (`bad-signature`, `unknown-kid`, `wrong-aud`,
`wrong-iss`, `wrong-nonce`, `expired`, `email-unverified`, `alg-none`, `alg-hs256`
and others); every test of the epic runs on it, never on the real Google, and
`pnpm --filter @driftless/backend google:fake-provider` starts it alone for the
e2e of ticket 07. **Link at sign-in** (ticket google-sign-in/03; the screen is
"Google sign-in in the interface" below): `POST /auth/google/link { linkToken, password }` (`AuthApiPath.GOOGLE_LINK`,
`googleLinkRequestValidationSchema`: `linkToken` 43 base64url characters, `password` read by length;
`z.strictObject`, 4 KiB, 404 with Google off) links the Google identity of a pending link made by the 409
`link-required` to that account, by its password. Order of refusals: 413, 422, 429 (the sign-in bucket of the
client address), 404 `link-expired` (`PendingLinkStore.peek`; unknown, expired, spent or a link of the settings
kind), 429 (the sign-in bucket of the link's address, the map password sign-in uses; the process bucket only
warns), 409 `account-changed` (the account is gone or its address is no longer the link's), 401 (the body of a
wrong password at `POST /auth/sign-in`; an account with no password is verified against
`DUMMY_PASSWORD_HASH`, the same 401), then the link is spent (`take`; a parallel request that spent it first is
404) and one transaction answers 409 `already-linked`, 409 `identity-taken` (the unique indexes decide a
race) or inserts the `user_identities` row (the Google address at that moment) and the session (the
forwarded user agent) and answers 200 with the body of a sign-in. A spent link is: success and the three 409s;
a typo (401), 422, 429 and 404 leave it. After the commit the `google-linked` mail goes to the account's
address through `notifyDetached` (`getGoogleLinkedMail`, `google-sign-in/libs/helpers/`), the Google address
masked by `maskEmail`, no name. Logs hold `link-refused` and a reason. Tests: `google-sign-in.test.ts`, `pending-link-store.test.ts`, `pending-link-store.test.ts`,
`oidc-client.test.ts`, `fake-oidc-provider.test.ts`, the config and entity cases.
A real sign-in with Google is not tested (the owner's step).

Google in the account settings and "Set a password" (ADR-0026, decisions 3 and 5-9; ticket
google-sign-in/04; no migration; the screen is "Google in the settings' interface" below). Routes of the `account` controller,
`AccountApiPath.GOOGLE` (`/google`), `GOOGLE_PENDING`, `GOOGLE_DISCONNECT` and `PASSWORD_SETUP`
(`/password/setup`), all behind `sessionPlugin`, bodies `z.strictObject` up to 4 KiB (413 before the read, 422
`{ message }` off the schema). The four `/account/google*` routes are 404 with Google off, **before** the
session is read (the controller's `isGoogleEnabled`; `AccountService` takes its `google` collaborators,
`identityRepository`, `oidcClient` and `pendingLinkStore`, only then); `password/setup` is not a Google route
and always exists. `GET /account/google` → `{ identity: { email, linkedAt } | null, hasPassword }`, a read with
no bucket. `POST /account/google/pending { code, codeVerifier, nonce }` (the fields and the exchange of `POST
/auth/google`, the `OidcClient`) spends the `PROFILE` bucket, then 409 `already-linked` before any call to
Google, 502 `google-unavailable` / 401 `google-rejected` / 422 `email-unverified`, 409 `identity-taken` (the
subject is already known), and keeps a `settings` pending link of the caller in the shared
`PendingLinkStore`; the answer is `{ linkToken, email }` (the Google address, normalized), nothing is written
to the database. `POST /account/google { linkToken, password }` (`AccountService.linkGoogle`): the `PASSWORD`
bucket (5 in 15 minutes per user, **shared** with the password change, the email change and the deletion,
wrong guesses count), 401 for an account gone, **409 `password-required`** for an account with no password
(before the link is read), 404 `link-expired` (unknown, expired, spent, another caller's or a sign-in link;
nothing spent), 403 `wrong-password` (the link stays), then the link is spent and in one transaction 409
`already-linked` or `identity-taken` (the unique indexes decide a race; the refusals spend the link) or the
identity, answer 200 `{ identity: { email, linkedAt } }`; after the commit the `google-linked` mail goes to the
account's address. `POST /account/google/disconnect { password }` (a `POST`, not a `DELETE` with a body:
decision 6): the `PASSWORD` bucket, 401, 409 `password-required`, 409 `not-linked`
(`GoogleSignInErrorCode.NOT_LINKED`), 403 `wrong-password`, then in one transaction the identity is deleted
(`UserIdentityRepository.deleteByUserId`) and every other session (`SessionService.revokeOthersOfUser`);
after the commit `announceRevoked` closes their connections (4401), the current session stays, and the
`google-unlinked` mail goes to the account, the Google address masked, answer 204. `POST
/account/password/setup` (no body, an empty one or `{}`; `AccountService.requestPasswordSetup`): the
`PASSWORD` bucket, 401, then **409 `password-already-set`** (`AccountErrorCode`) for an account that has a
password, then `PasswordResetService.requestSetup`: the reset's per-address bucket (3 an hour, **shared** with
anonymous requests for the same address) and then the process bucket, **429 with `Retry-After`** when either is
empty (unlike the anonymous request, whose 202 hides the state; the earlier token stays valid), else a token
in `password_reset_tokens` (the same table, hash, one hour and one use as a reset), the `password-setup` mail
with the link `FRONTEND_ORIGIN/reset-password#token=` and 202 `{ message }`. The link is confirmed by the
existing `POST /auth/password-reset/confirm`, which sets the password and ends every session. **The anonymous
`POST /auth/password-reset/request` picks the kind by the account's state** (no password: `password-setup`,
else `password-reset`; the answer and the buckets are the same). The mails (`getGoogleUnlinkedMail`,
`getPasswordSetupMail`, texts of ADR-0026, decision 4) go through `notifyDetached` to the account's address,
the Google address only as `maskEmail`, no name. The 409 `password-required` of the email change, the deletion
and the password change (`requirePasswordHash`, ticket 02) is now final: the one check, right after the 429
and the read of the user, before the body's own refusals and before `encrypt.verify`. An email change keeps the
Google identity (the subject signs in to the same account). Logs hold an event name and a reason only. Tests:
`account-google.test.ts` (the fake provider and `InMemoryMailer`).

Google sign-in in the interface (ADR-0026, decision 11; ticket google-sign-in/05;
`frontend/src/packages/google-sign-in/`, `frontend/src/_pages/(auth)/`,
`frontend/src/_pages/auth-complete/`; no migration, no backend change). The
browser never talks to the backend or to a secret: two route handlers and one
screen carry the flow, against the backend of "Google sign-in on the backend"
above. **Enabled**: `getGoogleEnabled` (`packages/google-sign-in/api/`,
`GET /auth/google`, `cache()` per render) is read by `/sign-in` and `/sign-up`;
an error or an answer off the schema is "off", and then the pages are as they
were. On: `GoogleButton` draws "Continue with Google" as a plain `<a>` (not a
`Link`, which would prefetch a route handler) to `/api/auth/google/start?next=`
(`next` only when `getSafeNextPath` accepts it) and an "or" separator before the
form. **`GET /api/auth/google/start`** (`getGoogleStartResponse`) reads only
`next`, through `getSafeNextPath`, and `intent`, which counts only as `link`
("Google in the settings' interface" below; anything else is a plain sign-in), asks `POST /auth/google/authorization {}`
with the forwarded client headers, keeps `{ state, nonce, codeVerifier, next,
intent }` in the cookie `google-oauth` (httpOnly, SameSite=Lax because the
callback is a top-level navigation from another site, `Path=/api/auth/google`,
10 minutes, `Secure` outside development) and answers 302 to the backend's
`url`; a 404 or 502 of the backend is `/sign-in?status=google-unavailable`,
anything else `google-failed`. **`GET /api/auth/google/callback`**
(`getGoogleCallbackResponse`) reads and deletes `google-oauth` in every outcome;
a missing or broken cookie (Zod), a `state` that is missing, empty, repeated or
different (`isSameState`: both hashed, `timingSafeEqual`), an `error` from
Google (`access_denied` is `google-cancelled`, any other `google-failed`) and a
missing or repeated `code` end without calling the backend and without a
session. Otherwise `POST /auth/google { code, codeVerifier, nonce }` with
`X-Driftless-Client-Address` and `X-Driftless-User-Agent`
(`getForwardedClientHeaders`, now also exported by `packages/users/api/`); it
reads the body itself through `requestApiStream`, since `requestApi` keeps only a
refusal's message and `code`, and 409 `link-required` also carries the token. A
200 or 201 opens the session with `startSession` (the session package stays the
only writer of `session` and `session-expires`) and goes to
`/auth/complete?next=`; 409 `link-required` sets the cookie `google-link`
(`{ linkToken, email }`, httpOnly, Lax, `Path=/`, 10 minutes, Zod on read, a
broken one counts as missing) and goes to `/sign-in/link-google?next=`; the rest
are statuses of `/sign-in` (`GoogleSignInStatus`, with `next` kept): 409
`already-linked` `google-already-linked`, 422 `email-unverified`
`google-email-unverified`, 502 `google-unavailable` `google-unavailable`, and
401, 429 and anything unexpected `google-failed`. The redirects carry a relative
`Location`. `proxy.ts`'s matcher is unchanged: both handlers are outside
`APP_ROUTE_ACCESS` and check their cookies themselves; the service worker
already ignores `/auth/*` and `/api/*` (`get-request-route.test.ts` names
`/auth/complete` and both handlers). **`/auth/complete`**
(`AppRoute.AUTH_COMPLETE`, `SIGNED_IN`) is a server component that asks
`getCurrentUser()` (so neither id nor address is in the URL; no session is
sign-in, a rejected one `/session-expired`) and gives `{ userId, email, next }`
to `AuthCompleteClient`, which does what the sign-in form does after its action:
`writeLastUser` over any earlier user, `recordSessionMarker`, each bounded by
`LAST_USER_WRITE_TIMEOUT` (`settleWithin`), then `router.replace(next or "/")`
(checked again); it runs once under Strict Mode and shows "Signing you in…".
**`/sign-in/link-google`** (`AppRoute.SIGN_IN_LINK_GOOGLE`, `SIGNED_OUT`, with
the sign-in aside) reads `google-link` on the server (none: back to `/sign-in`),
says "An account with <address> already exists. Enter its password to connect
Google." and holds `LinkGoogleForm`: a password field, "Connect Google"
(one request at a time, `aria-disabled`), "Forgot password?" to
`/forgot-password?source=google-link` and "Cancel" (`googleLinkCancelAction`
deletes the cookie, back to `/sign-in`). `googleLinkAction(password, next)`
reads the token from the cookie (the browser never holds it), sends
`POST /auth/google/link` and answers: success (the session by `startSession`,
cookie deleted, the form goes to `/auth/complete?next=`); a wrong password
(401), 422, 429 and a failure to reach the backend stay on the screen as a
`role="alert"` with the text kept and the link unspent; a 404 `link-expired` and
a 409 `account-changed` (`google-link-expired`), `already-linked`
(`google-already-linked`) or `identity-taken` (`google-identity-taken`) spent the
link, so the cookie is deleted and the answer is a `/sign-in?status=` path.
**`/forgot-password`** is now a server component with `searchParams`: with
`?source=google-link` it reads `google-link` and hands the form `defaultEmail`
(a flag in the URL, never the address; editable; no flag or a broken cookie is
the empty field of before). **Statuses** (`SignInStatus`, `SIGN_IN_STATUS_MESSAGES`):
`google-failed`, `google-cancelled`, `google-unavailable`,
`google-email-unverified`, `google-already-linked`, `google-identity-taken`,
`google-link-expired`, shown in the sign-in page's `role="status"` line; none
names its cause in more detail than the person needs. Tests:
`get-google-start-response.test.ts`, `get-google-callback-response.test.ts`,
`get-google-enabled.test.ts`, `google-link.action.test.ts`,
`link-google.test.tsx`, `auth-complete.test.tsx`, the Google cases of
`sign-in.test.tsx`, `sign-up.test.tsx` and `reset-password.test.tsx`
(forgot-password), `get-access-redirect.helper.test.ts`,
`sw/get-request-route.test.ts`. A real sign-in with Google is the owner's step.

Google in the settings' interface (ADR-0026, decisions 5-9 and 11; ticket
google-sign-in/06; `frontend/src/_pages/settings/`, `frontend/src/packages/google-sign-in/`,
`frontend/src/packages/users/`; no migration, no backend change). **The link
flow.** `GET /api/auth/google/start?intent=link&next=/settings`: only the value
`link` makes a settings link (any other `intent` is a plain sign-in); with no
`session` cookie it goes to `/sign-in?next=/settings` and asks nothing, else it
makes the same `POST /auth/google/authorization {}` request, keeps `intent:
"link"` and `next: null` in `google-oauth` and returns to `/settings` whatever
`next` says (a failure of the start is `/settings?google=unavailable|failed`).
`GET /api/auth/google/callback` reads the intent from the cookie only; for a
link it calls `POST /account/google/pending { code, codeVerifier, nonce }` with
the session (`requestApiStreamWithSession`, called with `isUnauthorizedPassedOn`
since a 401 of this route is either a dead session, which goes to
`/session-expired?next=/settings`, or the provider's `google-rejected`, which is
`failed`), keeps `{ linkToken, email }` in the same `google-link` cookie and goes
to `/settings?google=confirm`; the other outcomes are `?google=` `cancelled`
(`access_denied`), `failed`, `unavailable`, `email-unverified`, `already-linked`
and `identity-taken` (`GoogleSettingsStatus`). **The page.** `SettingsPage`
reads `GET /account/google` (`accountGoogleGetAction`: `identity`, `hasPassword`;
404 or a failed read is "Google off": the section is not drawn and the account
is taken to have a password), `?google=` (only the listed values) and, for
`confirm`, the address of the `google-link` cookie (`getGoogleLink`). The
"Google" row of the Sign-in card (`ConnectedAccountsSection`, a region named
by its h3, after Email and Password) says "<address>." or "Not connected.". Connect Google (an account with a
password) is a plain link into the flow; at `?google=confirm` the section asks
for the current password and `accountGoogleLinkAction` reads the token from the
cookie on the server and sends `POST /account/google { linkToken, password }`;
the address shown comes only from the answer, in a polite `role="status"`
line, then `router.refresh()`. A wrong password or 429 is a `role="alert"` with
the password kept and the link unspent; `identity-taken`, `already-linked` and
`link-expired` (and a missing cookie) spent it: the cookie is deleted, the
section says so and offers Connect Google again; Cancel deletes the cookie
(`googleLinkCancelAction`). "Disconnect" opens the row's form ("Cancel"
closes it), which asks the password
(`accountGoogleDisconnectAction`, `POST /account/google/disconnect`), shows "Not
connected" only after the answer, says "Your other sessions were signed out." and
reads the sessions again. `?google=failed|cancelled|unavailable|email-unverified|already-linked|identity-taken`
is a status line. **No password.** The Password row says the account has
none and its "Set a password" opens one button, "Email me a link" (`accountPasswordSetupAction`, `POST
/account/password/setup`; the server's message in a status line, 429 and the
rest in an alert; a 409 `password-already-set` brings the ordinary change
form). Email, Delete account and Disconnect show "Set a password first to
change your email" / "… to delete your account" / "… to disconnect Google" with a
link to `#password-section` (`PASSWORD_SECTION_ID`) and no fields, and so does
a 409 `password-required` the server answers (the password was removed in another tab:
`AccountDeletionRefusal` gained `password-required`). `requestAccount` maps the new
codes (`password-required`, `password-already-set`, `already-linked`,
`identity-taken`, `not-linked`, `link-expired`) before the status, and a 409 with
a code it does not know is `error`: only an uncoded 409 is the email change's
`email-taken`. Every form is one request at a time (`aria-disabled`, a second
submit is ignored) and focus goes to the section's heading after a change. Tests:
`account-settings-google.test.tsx`, `account-actions.test.ts`, the link cases of
`get-google-start-response.test.ts` and `get-google-callback-response.test.ts`.

The welcome document (ticket demo-content/03;
`backend/src/packages/welcome-document/`). Every new account starts with one
document, "Welcome to Driftless": two sentences on what Driftless is, a
checklist of things to try (share, Version history, a comment, a label,
Publish to web, offline), an info callout, a table of shortcuts, a TypeScript
code block and a link. It is made only when an account is made:
`AuthService.signUp` (email and password) and the first `POST /auth/google`
that creates the account (`GoogleSignInService.createAccount`). A sign-in to an
existing account, a known Google subject and linking Google to an existing
account (`POST /auth/google/link`, the settings link) make none, and existing
accounts never get one. Both services take an `IAccountCreatedListener`
(`packages/auth/libs/interfaces/`) through `setAccountCreatedListener`; the
`welcome-document` barrel hands them `WelcomeDocumentService` (documents
import auth, so it cannot be a constructor argument), and
`server-application.ts` imports that barrel. The listener runs after the
account's transaction commits and is awaited, so the first Documents page
already lists the document; `notifyAccountCreated` logs a failure
(`console.error("account created listener failed", toSafeLogEntry(error))`)
and the sign-up answers as usual, with the account and its session. The
document is made the way `POST /documents` makes one: a Y.Doc state handed to
`DocumentService.create`, so its title, excerpt, search columns and history
are those of any document. The text is the constant
`WELCOME_DOCUMENT_CONTENT` (`libs/constants/welcome-document-content.constant.ts`),
edited there without touching the logic; `welcome-document.test.ts` checks it
against `documentContentValidationSchema`. Backend suites whose fixture
account must start empty call `removeWelcomeDocument(userId)`
(`~/libs/test-helpers/test-helpers`) after the sign-up: it fails unless the
account holds exactly the welcome document, then deletes it.

The second table is `sessions` (`backend/src/packages/sessions/`: model,
entity, repository, service with `create`, `findValid`, `revoke`,
`revokeAllOfUser`, `revokeOthersOfUser`, `revokeOfUser`, `listOfUser`, `touch`
and `announceRevoked`; `user_agent` and `last_used_at` since ticket account/04,
"Account settings" above; cascades on user delete). A session token is 32 random bytes from
`backend/src/libs/packages/token/`; only its SHA-256 hash is stored, and the
raw token leaves the backend once, in the sign-up or sign-in response
(`AuthSessionResponseDto`). Each frontend server action checks that response
against `authSessionResponseValidationSchema` (a mismatch becomes the generic
error result) and maps it to the client DTO `{ message, userId, email }`
(the user's id is no secret: the form writes it as the local copies' last
signed-in user), so the token never reaches the browser.

On the frontend the token lives in one httpOnly cookie, `session` (`Secure`
outside development, `SameSite=Lax`, `expires` from the backend's
`session.expiresAt`). `frontend/src/libs/packages/session/` is the only code
that reads, sets or deletes it and the only code that adds
`Authorization: Bearer` to a backend request (`requestApiWithSession`); a 401
there redirects to the `/session-expired` route handler, which deletes the
cookie once the backend confirms the rejection and sends the user to
`/sign-in` (it keeps the user's local copies of unsent changes; only Sign
out deletes them, see "Sign out deletes the user's local copies"). `frontend/src/proxy.ts` (Next 16's name for middleware) redirects
by the access map `APP_ROUTE_ACCESS` next to `AppRoute`: signed-in users away
from `/sign-in` and `/sign-up` (to `/`), signed-out users away from `/`,
`/documents/:id`, `/documents/new` and `/share/:token` to
`/sign-in?next=<path and query>` (no `next` for bare `/`; a key there may hold
`:name` segments, each matching one path segment).

The return path `next` (ADR-0008, decision 2) is read in three places — the
`/sign-in` and `/sign-up` pages (from `searchParams`, passed to the form and
to the link between the two screens), the forms (which navigate there after
success, else to `/`) and `/session-expired` (which passes it on to
`/sign-in`; from its query, else from the `next` of a Referer that is a
`/session-expired` URL: after a server action's 401, Next 16's router puts
`/session-expired?next=…` into the address bar and fetches
`/session-expired?_rsc=…` without the query; a Referer naming any other
page gives no `next`; ticket collaboration-debt/01) — and each goes through
`getSafeNextPath`
(`frontend/src/libs/helpers/`): a string that starts with `/`, not `//` or
`/\`, with no control characters, else `null`. `getPathWithNext` builds the
`?next=` URLs with the same check. The sign-in and sign-up actions do not
navigate; the forms do. `requestApiWithSession(path, options, next)` puts
the calling page's path into both redirects (`/sign-in?next=`,
`/session-expired?next=`) so an expired cookie does not lose it; a live
session at `/session-expired` still goes to `/`. `/share/[token]`
(`frontend/src/_pages/share/`) is a server component that joins only when
the request's `Sec-Fetch-Site` is `same-origin` (the router's navigation,
e.g. back from sign-in) or `none` (a typed URL, a bookmark): it calls
`joinShareLink` (`frontend/src/packages/documents/api/`, not `cache()`d,
since the join writes) and redirects to `/documents/<documentId>`. For
`cross-site`, `same-site` or no header it renders an invitation ("You've
been invited to a document", "Open document"), whose form posts to the
server action `shareLinkJoinAction` (token bound with `.bind`, shape
checked in the action; Next's Origin check guards it): the session cookie
is `SameSite=Lax`, so joining on a cross-site GET would let any site make
a visitor a member of its document (refines ADR-0008 decision 3; the
ticket's «Решения»). A 404 renders "This link no longer works" with
status 200 and a link to `/`, other failures go to `app/error.tsx`.
`requestApi` (`frontend/src/libs/packages/api/`) returns unchecked JSON with the
HTTP status and never parses an empty body (204); callers validate the data
with the shared Zod schema. Details: `.claude/architecture.md` §5, "Route
groups, layouts and auth".

Sign-in answers an unknown email and a wrong password with the same 401 and
the same body (`UserValidationMessage.INVALID_CREDENTIALS`): `AuthService.signIn`
rejects both with the domain `InvalidCredentialsError`, and with no user it
still verifies the password against `DUMMY_PASSWORD_HASH`
(`backend/src/packages/auth/libs/constants/`), an argon2id hash with Bun's
default cost, so the response time does not reveal which emails exist. A route
that needs a signed-in user lists `sessionPlugin` (exported by the auth barrel,
built by `backend/src/libs/plugins/session/`) before its handler: it reads
`Authorization: Bearer <token>`, finds a valid session by the token's SHA-256
(`expires_at <= now` counts as expired) and puts the typed `user` and
`sessionToken` on the Hono context (`SessionEnv`). A missing or malformed
header and an unknown, revoked or expired token all get one 401
`{ message: "Authentication required" }` with `WWW-Authenticate: Bearer`.
`backend/src/packages/auth/auth.service.ts` creates the user and the session in
one transaction (`database.transaction(callback)`; repositories take the
executor it hands over as an optional last argument). Services know nothing
about HTTP: a taken email rejects with the domain `UserEmailTakenError`, and
the auth controller maps it to an `HttpError` 409 with
`UserValidationMessage.EMAIL_TAKEN`. Controllers and plugins throw `HttpError`
(`backend/src/libs/exceptions/`) for errors the client should see; its status
excludes codes without a body (204), and it may carry response headers. The
server application's `onError` answers them with `{ message }` and those
headers, lets Hono's
`HTTPException` through with its own status and body, and answers any other
error with a bare 500. Its log line holds only `toSafeLogEntry(error)` (error
name, SQLSTATE, constraint name): a Drizzle query error's message and params
carry the row being written, email and password hash included. `HttpCode`
lives in `backend/src/libs/enums/` and moves to `shared` once the frontend
needs it. The shared schemas reject control characters (U+0000–U+001F,
U+007F) in names and emails, and sign-up a full name over 100 characters
(`UserValidationRule.FULL_NAME_MAX_LENGTH`, "Full name must be at most
100 characters": presence sends the name in every message).
