# Framework defaults added by security-skills

<!-- Sections that framework-defaults.cjs reads after those of ../FRAMEWORK-DEFAULTS.md (UPSTREAM.md, hooks), in the same format. A `Replaces:` line names a section of ../FRAMEWORK-DEFAULTS.md that this section takes the place of, in a unit where both are found. -->

## Next.js
Files: next.config.js, next.config.mjs, next.config.cjs, next.config.ts

- Public values: every `NEXT_PUBLIC_` variable and every key of the `env` option of `next.config` is copied into the browser bundle at build time.
- Server Actions and route handlers (`app/**/route.ts`, `pages/api/`) are public endpoints: none checks the session or the owner by itself. Server Actions compare `Origin` with the host; `serverActions.allowedOrigins` widens that check.
- Middleware is not the only check: before 12.3.5, 13.5.9, 14.2.25 and 15.2.3 a request with the `x-middleware-subrequest` header skipped it on a self-hosted server. Read the version in the lockfile.
- `images.remotePatterns` or `images.domains` with a wide host (`**`) makes the image optimizer fetch from any host.
- No security header is set by default: `headers()` sets CSP, frame and HSTS headers for the paths that its sources match. `productionBrowserSourceMaps: true` publishes the source.
- `rewrites` to an outside host proxy requests there with the cookies of the visitor.

## Supabase
Files: supabase/config.toml, supabase/migrations/*.sql, supabase/seed.sql

- Exposed schemas (`[api] schemas`, `public` by default): each table needs `enable row level security` and its own policies; `using (true)` or a policy without `with check` on insert and update opens the rows to every account.
- Views bypass RLS unless they are created with `security_invoker = true`. `security definer` functions in an exposed schema are callable by anyone through RPC; they need `set search_path = ''` and their own checks.
- Storage: a bucket with `public = true` serves its files without a session; `storage.objects` needs policies on the owner's folder.
- Edge functions: `verify_jwt = false` in `[functions.<name>]` lets anyone call the function.
- Auth: `enable_signup` is on by default, so anyone can make an account; with `enable_confirmations` off, an unconfirmed e-mail signs in. `config.toml` sets the local stack: the hosted project keeps its own settings, a fact for the owners.
- The `service_role` key bypasses RLS: only server code holds it.

## Vercel
Files: vercel.json
Imports: "headers", "rewrites", "redirects", "crons", "env", "build", "routes", "functions", "cleanUrls", "trailingSlash", "framework", "regions", "git", "buildCommand", "outputDirectory"
Replaces: Other serverless and static-hosting platforms
<!-- A vercel.json that sets none of the Imports: keys (an empty object) keeps the generic section of ../FRAMEWORK-DEFAULTS.md. -->

- Hosts: preview and branch URLs (`*.vercel.app`) are reachable unless Deployment Protection covers them, which `vercel.json` does not show. Preview deployments get the variables of the Preview environment: they must not hold production keys.
- `headers`: each rule sets headers for the paths that its `source` matches; a path that no rule matches gets no CSP or frame header from this file.
- `rewrites` and `redirects` whose destination takes a path or query value can send a visitor, or proxy a request, to another host.
- `crons`: a cron path is a public route; its handler checks the `Authorization: Bearer` value against `CRON_SECRET`.
- Secrets: a secret value in `env` or `build.env` of the file is in the repository.
