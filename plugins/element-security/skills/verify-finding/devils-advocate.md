# Devil's advocate

Answer each question from the code, with a file and line, or write that you could not. A question you cannot answer is a reason to go deeper, never a reason to decide.

## Against the finding

1. Does the code really do what the pattern suggests, or does it only look like the dangerous version? Read the call, its arguments and the library's documented behaviour.
2. Is the value really chosen by the attacker, or by a trusted component (the server's session, a constant, a value already checked upstream)?
3. Is every condition of the attack shown, or assumed? Name the ones you have not seen in the code.
4. Is there a protection on the path you skipped: a middleware mounted higher up, a guard in a layout or a router group, an RLS policy, a database constraint, a framework default, a config file?
5. Is the missing control the primary one, or only one layer of defence in depth while the primary control holds?
6. Is the impact real for this application (a real user's data, real money, a real action), or only theoretical?
7. Does the attacker already have this power by a path the design gives them? Then the gain is nothing.
8. Did the developers leave a reason for this behaviour (a comment, a doc, a test) that holds?
9. Does the runtime, the platform or the hosting configuration in the repository already block it?

## Against dismissing it

1. Did you dismiss it because the exploit looks complicated? Complicated is not impossible.
2. Is the protection you rely on actually in the code you read, on this path, for this method and this role? Reread it now.
3. Does the protection cover every route to the same action (API route, Server Action, job, webhook, retry), or only the one you traced?
4. Does a validation stop the attack, or only make it harder (a length limit, a regex an attacker can satisfy, a client-side check)?
5. Can this weakness serve as a step in another finding of the same batch?

## Forbidden excuses

If one of these thoughts drives your verdict, stop and redo the full path for this specific finding.

- "It looks dangerous, so it is a vulnerability." A pattern is a lead, not a proof.
- "The code looks unsafe; no need to trace the data." Every verdict needs the path.
- "Similar code was vulnerable elsewhere." Each instance has its own path and its own protections.
- "This is obviously critical." Rate the gain you proved, not the class name.
- "There must be a check somewhere." A protection you have not read does not exist.
- "The framework surely handles it." Name the default and the version, or count it as absent.
- "The remaining findings look the same, I will go faster." Each one gets its own steps.
- "The scanner (or the pentester, or the first reviewer) says so." Their claim is the input, not the evidence.
- "To be thorough, I will just run it and see." Never run the project's code, nor anything against production without the user's agreement.
