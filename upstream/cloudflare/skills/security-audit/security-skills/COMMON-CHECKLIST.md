# Common checklist
Signals: supabase, firebase, firestore, convex, vite_, next_public_, expo_public_, react_app_, service_role, stripe, paddle, lemonsqueezy, openai, anthropic, langchain, ollama, genai, mistral, llm, generate_text, stream_text, mcp, ratelimit, rate_limit, upstash, next_auth, nextauth, server_action, async_storage, secure_store
Source: SKILL.md

<!-- The companion rubric of security-skills (UPSTREAM.md, hooks): the common checklist of the element-security:checklist brick, condensed for one unit packet. Each section names its sheets of the brick in Source: lines, which stay out of the packet; tests/rubrics.test.cjs checks that they exist. The planner reads it through security-skills/rubrics.cjs. -->

## Core

These checks come from the common checklist of security-skills, for the stacks that AI assistants often generate. The browser, the mobile bundle and the request body belong to the attacker: a price, user id, role, plan or counter that only they hold is chosen by the attacker. A rule in a prompt, a hidden button or a TypeScript type is not a control; only a check that the server runs counts. When the live system decides whether a defect is exploitable (which key a variable holds in production, whether a migration or a policy is applied, whether a preview is public), name that fact.

## Public environment variables and secrets
Signals: vite_, next_public_, expo_public_, react_app_, service_role, secret, sk_live, private_key, api_key
Source: vibe-security/secrets-and-env.md, vibe-security/mobile.md

- `NEXT_PUBLIC_`, `VITE_`, `EXPO_PUBLIC_` and `REACT_APP_` variables are copied into the browser or app bundle at build time: anyone reads them. Only publishable values belong there (Supabase anon key, Stripe `pk_` key, Firebase client config). A `service_role` key, a Stripe `sk_` key, a model provider key, a database URL or a signing secret behind such a prefix is a defect.
- A key, token or password written in the code or in a tracked `.env` file is leaked even after deletion: it stays in the git history until it is rotated.
- A mobile bundle holds no secret either: third-party calls that need a key go through the backend. Tokens live in the secure store, not in `AsyncStorage`.

## Supabase, Firebase and Convex access rules
Signals: supabase, rls, policy, policies, auth_uid, security_definer, storage, bucket, firestore, firebase, convex, mutation
Source: vibe-security/database-security.md

- With the public anon key, anyone queries each table that the API exposes. Each table of the `public` schema needs RLS enabled and its own policies, junction and log tables too; a migration that creates a table without `ENABLE ROW LEVEL SECURITY` leaves it open.
- `USING (true)` or `USING (auth.uid() IS NOT NULL)` on select, update or delete lets every account reach every row. Insert and update policies need `WITH CHECK` on the owner column, or a user writes rows as another user.
- A user who can update a row of their own profile can set `is_admin`, `credits` or `plan` unless column grants or a private table forbid it.
- `SECURITY DEFINER` functions in `public` bypass RLS and are callable by anyone; storage buckets need their own policies.
- Firebase rules `if true` or `if request.auth != null` open everything; subcollections need their own rules. Convex public `query` and `mutation` check the identity and the owner of the resource.

## Payments
Signals: stripe, checkout, webhook, price, amount, subscription, paddle, lemonsqueezy, invoice
Source: vibe-security/payments.md

- The amount, the price, the plan and the user of a checkout come from the server's own data (a Stripe Price id looked up by product id), never from the request body or the metadata that the client sends.
- A payment webhook verifies its signature on the raw body (`constructEvent` with `request.text()` or `express.raw`) before it acts; a parsed body breaks the check, and a missing check lets anyone grant a plan.
- Access to paid features reads the subscription state that the webhooks keep in the database, on each request, not a flag set at login or held by the client.

## Rate limits and spend caps
Signals: ratelimit, rate_limit, limiter, throttle, login, signup, register, otp, magic_link, send_email, sendgrid, resend, twilio, sms, upload, openai, anthropic
Source: vibe-security/rate-limiting.md

- Login, sign-up, password reset, one-time codes, e-mail and SMS sending, uploads and every route that calls a model need a limit per account and per IP address. Without it, an attacker guesses passwords, sends spam through the app, or spends the owner's money.
- A counter that the client can reset (a public Supabase table, a cookie, local storage) is no limit.
- Each loop or route that calls a paid model has a per-user quota that the server enforces; the provider's spend cap is the last wall, not the only one.

## AI chains and model calls
Signals: openai, anthropic, llm, prompt, completion, tool, tools, function_call, mcp, agent, embedding, generate_text, stream_text, langchain, rag, retrieval
Source: ai-chains.md, vibe-security/ai-integration.md

- Map the chain, even across files: which texts reach each prompt (messages, uploads, retrieved documents, e-mails, web pages, tool results), who can write each text, and what the model can do next (tools, database writes, messages, fetches) with whose rights.
- A defect is a writer with fewer rights than the session that runs the model who, through text alone, makes it act or read beyond that writer's own rights: an outside e-mail read by an agent with a service key, a user's comment read by an admin's assistant, retrieval without the tenant in its query.
- Tool handlers check the rights of the requesting user on the actual arguments. Model output is untrusted: no raw HTML, no images or links to URLs it chose, nothing passed to SQL, shell, paths or `eval`.
- The provider key stays on the server.

## Browser sessions, CSRF and CORS
Signals: cookie, session, csrf, cors, credentials, same_site, bcrypt, argon2, password, express_session, jwt
Source: web-sessions.md, vibe-security/authentication.md

- A route that changes state and trusts a cookie the browser sends by itself needs an anti-CSRF token, an exact `Origin` check, or `SameSite` with no state change on `GET`. Express, Flask, Fastify and Next.js route handlers have none by default.
- CORS is a defect when credentials are allowed with an origin that is reflected or loosely matched, on a route with private data.
- Passwords use Argon2id, scrypt or bcrypt through the library's verify function; reset tokens are random, single use and short lived.
- The session id changes at login and at privilege changes; logout and password change end sessions. JWTs go through `verify` with fixed algorithms, never `decode` alone.

## Server routes and server actions
Signals: server_action, use_server, middleware, route_handler, next_auth, nextauth, auth, prisma, drizzle, query_raw_unsafe, zod
Source: vibe-security/authentication.md, vibe-security/data-access.md

- Server Actions and API route handlers are public endpoints that anyone can call: each one validates its input at run time, authenticates, and checks that the user owns the resource it touches.
- Next.js middleware is a convenience, not the only check: the action, the handler or the data function checks again.
- No request body reaches an ORM filter or raw SQL unvalidated (`findFirst({ where: req.body })`, `$queryRawUnsafe`).
