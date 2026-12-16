# The deployment question

The code shows a flaw; production decides whether it is exploitable today. For every finding, name the **deployment fact**: the one fact about the running system that the repository cannot settle and that turns the finding from dormant into active.

## How to write it

- One fact, phrased as a question the owner can answer: "La politique RLS de la table `invoices` est-elle active sur la base de production ?"
- What each answer means: "Exploitable si oui ; dormante sinon."
- How the owner can check it, read only: the dashboard page to open, or a read-only command (`SELECT`, `GET`, `describe`, `list`).
- When the code alone settles it, say so: "Aucun : exploitable tel quel" (a live key committed to a public repository, a route with no auth check deployed by the same code).

## Common facts

- Is the migration that enables RLS, or the rule file, the one applied in production? The live schema can differ from the repository.
- Is this environment variable set in production, and to which kind of key (test or live, anon or `service_role`)?
- Is the route reachable from the internet, or behind a VPN, an access proxy, basic auth or an IP allowlist?
- Are preview deployments public, and do they use production keys?
- Is the webhook signing secret set in production?
- Are debug mode and source maps off in the production build?
- Is the vulnerable dependency version the one actually deployed, and is the vulnerable feature enabled?
- Does the AI or SMS provider account have a spend cap?
- Which origins does the production CORS configuration actually allow?

## Production stays untouched

Never run a command against a production server, database or service without the user's explicit agreement in this conversation, and then only a read-only command that you showed first. Without that agreement, leave the fact as an open question in the report.
