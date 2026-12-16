# Browser sessions and passwords

Four web points that the vibe-security sheets do not cover, rewritten from the browser-session and password classes of Cloudflare's skill: CSRF, CORS with cookies, password hashing, and the session lifecycle.

## CSRF

It applies only when the browser sends the credential **by itself**: a cookie, HTTP basic auth, a client certificate. A bearer token that the front end's JavaScript puts in an `Authorization` header cannot be forged cross-site.

- List every route that changes state and is authenticated that way: forms, JSON and multipart endpoints, method-override routes, and any `GET` route that writes, sends or logs out.
- Each one needs at least one of: an anti-CSRF token bound to the session and checked on the server (a missing or empty token must fail); an exact check of the `Origin` header against an allowlist; a session cookie with `SameSite=Lax` or `Strict` **and** no state change on `GET` **and** no less trusted sibling subdomain (SameSite does not separate subdomains of the same site).
- Framework defaults: Express, Flask, Fastify and Next.js route handlers (`app/api/`, `pages/api/`) have no CSRF protection. Next.js Server Actions accept only `POST` and compare `Origin` with the host: look at `serverActions.allowedOrigins`. Django, Rails, Spring and Laravel protect by default: look for the exemptions (`@csrf_exempt`, `skip_forgery_protection`, `csrf().disable()`, `VerifyCsrfToken::$except`).
- Login and OAuth callbacks run before any session exists: they need a `state` value or pre-session token bound to this browser, or an attacker can sign the victim into the attacker's account.
- A double-submit cookie that is not signed with a server key is beaten by anyone who can set a cookie on the parent domain.

A finding names the credential the browser sends, the route, the cross-site request that works, and the missing check.

## CORS with cookies

A CORS setting is a finding only when all three hold:

1. the response allows credentials (`Access-Control-Allow-Credentials: true`, `credentials: true`, `supports_credentials=True`);
2. the allowed origin is reflected from the request or matched loosely: `origin: true`, a callback that always accepts, `endsWith("example.com")`, an unanchored regex, `null` accepted;
3. the route returns private data or changes state for the signed-in user.

A bare `*` with credentials is refused by browsers: on its own it is a configuration smell, not an exploit. Look in every place CORS is set: the `cors` middleware, `next.config.*` headers, `vercel.json`, middleware, edge functions (Supabase functions often set `*` by hand), `flask-cors`, `django-cors-headers`, `rack-cors`, the reverse proxy.

Fix: an explicit list of exact origins.

## Password hashing

Skip this part when authentication is fully delegated (Supabase Auth, Firebase Auth, Clerk, Auth0, a SSO provider); keep only the flows the app wrote itself.

- Passwords are stored with a slow, salted password hash: Argon2id, scrypt, bcrypt (cost 10 or more) or PBKDF2 with a high iteration count. MD5, SHA-1 or SHA-256 alone, reversible encryption and plain text are findings.
- Verification goes through the library's own verify function, not a string comparison of hashes.
- bcrypt ignores everything after 72 bytes: long passphrases are silently truncated unless the app limits or pre-processes them.
- Every path that sets a password (sign-up, change, admin reset, import, migration of old hashes) uses the same hashing and policy. A change needs the current password or a fresh login. Reset tokens are random, single use, short lived, and invalidated once used or when a new one is issued.
- No password in logs, URLs, analytics events or error messages.

## Session lifecycle

- Session cookies carry `HttpOnly`, `Secure` and `SameSite`, with the narrowest `Domain` and `Path` that work.
- The session id changes at login and at every privilege change (role switch, MFA completed, impersonation). Otherwise an id planted before login stays valid after it (session fixation).
- Logout, password change, account deactivation and role removal end the sessions and refresh tokens they should. With stateless JWTs: short lifetime and a way to revoke.
- The cookie holds an opaque id, or data signed or encrypted with a server key. A cookie the client can read and edit, such as a plain user id or role, must never select the account.
- The signing secret is not committed and not a default (`keyboard cat`, `changeme`, the framework's example value). `express-session` with its default `MemoryStore` is not for production.
- Refresh tokens are single use: each refresh issues a new one, and reuse of an old one revokes the family.
