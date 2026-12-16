# Output format

Return a single JSON object: one verdict per finding, the chains found, and the batch summary. Keys stay in English; the text values are in the report's language (French by default). The caller renders it for people and may store it as `verdicts.json`.

```json
{
  "mode": "full | light",
  "verdicts": [
    {
      "id": "the id of the input record, unchanged",
      "merged_ids": ["other source ids merged into this one in step 1"],
      "restatement": {
        "cause": "the defect",
        "trigger": "the request or input that sets it off",
        "impact": "what the attacker gets",
        "attacker": "anonymous | user | other-tenant | tenant-admin | operator | infrastructure"
      },
      "input_controller": "who really supplies the value, and how much the system trusts them",
      "before": "what that party can already do without the defect",
      "gain": "what the defect adds, or nothing",
      "blast_radius": "other-tenants | other-users | own | none",
      "preconditions": "what must be true first, or none",
      "route": "fast | deep",
      "route_reason": "why this route",
      "path": [
        { "hop": "what happens at this step", "at": "file:line", "protection": "the protection met, or none", "effect": "stops | narrows | does-not-apply" }
      ],
      "objections": [
        { "question": "a devil's advocate question that mattered", "answer": "the answer", "at": "file:line" }
      ],
      "verdict": "vrai positif | faux positif | à confirmer",
      "kind": "exploitable | primitive | blocked | not-security",
      "severity": "critique | haute | moyenne | basse",
      "claimed_severity": "the severity the source gave",
      "would_need": "primitive only: the other flaw or condition the attack needs",
      "would_give": "primitive only: what the attacker gets with it",
      "reason": "one or two sentences: the fact that decides",
      "evidence": "file:line of the code that decides",
      "production_fact": {
        "question": "the question for the owner, or aucun : exploitable tel quel",
        "if_yes": "what a yes means",
        "if_no": "what a no means",
        "check": "the read-only command or dashboard page that answers it",
        "status": "question ouverte | vérifié | aucun",
        "result": "vérifié only: what the check showed, without any secret value"
      }
    }
  ],
  "chains": [
    {
      "id": "C-1",
      "links": ["ids of the findings it joins, in attack order"],
      "story": "how the gain of each link meets the precondition of the next",
      "verdict": "vrai positif | faux positif",
      "severity": "critique | haute | moyenne | basse",
      "reason": "the fact that decides",
      "evidence": "file:line of each step",
      "production_fact": "same shape as above"
    }
  ],
  "summary": {
    "total": 0,
    "vrai_positif": { "exploitable": 0, "primitive": 0 },
    "faux_positif": { "blocked": 0, "not-security": 0 },
    "a_confirmer": 0,
    "by_severity": { "critique": 0, "haute": 0, "moyenne": 0, "basse": 0 },
    "severity_changed": 0,
    "deep_route": 0,
    "merged": 0,
    "chains": 0,
    "open_questions": 0
  }
}
```

Rules:

- `kind` is `exploitable` or `primitive` for a `vrai positif`, `blocked` or `not-security` for a `faux positif`, and empty for `à confirmer`.
- `à confirmer` exists in light mode only. Full mode always rules `vrai positif` or `faux positif`.
- `by_severity` counts the `vrai positif` verdicts and the chains, at the severity given in step 5.
- In light mode, only `id`, `restatement`, `path`, `verdict`, `kind`, `severity`, `reason` and `evidence` are required; `production_fact` is filled when the caller asks for it.
- No secret value anywhere: file, line, variable name and kind of secret only.

## Mapping to Cloudflare's second check

When the findings came from Cloudflare's reviewers (`source: cloudflare`), each verdict converts to a row of Cloudflare's second-check reply, under the same `id`:

| Our field | Cloudflare field |
|---|---|
| `vrai positif` + `exploitable` | `verdict: confirmed` |
| `vrai positif` + `primitive` | `verdict: primitive`, with `would_need` and `would_give` |
| `faux positif` + `blocked` | `verdict: refuted` |
| `faux positif` + `not-security` | `verdict: not-security` |
| `à confirmer` (light mode only) | `verdict: unclear` |
| `severity` `critique`, `haute`, `moyenne`, `basse` | `critical`, `high`, `medium`, `low` |
| `input_controller`, `before`, `gain`, `blast_radius`, `preconditions`, `reason`, `evidence` | same names, same meaning |
| `production_fact.question` | kept for the report's facts for the owners |

A chain maps to a new finding for Cloudflare's chain step, not to a verdict row.
