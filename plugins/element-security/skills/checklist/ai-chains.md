# AI chains

Read this sheet whenever the code sends text to a model: chat, summaries, classification, retrieval (RAG), agents, tool or function calling, MCP clients or servers, scheduled jobs that read e-mails, tickets or web pages.

The vibe-security AI sheet checks keys, caps, prompt layout and output rendering one call at a time. This sheet asks the question those checks miss, because its pieces are usually spread over several files:

**Who can write a text that a model will read, and what can that model do afterwards?**

## Draw the map

Build four lists before judging anything. Keep file and line for each entry.

1. **Texts that reach a prompt.** For every model call, every source of text it reads: the user's message, uploaded files, retrieved documents, database rows, e-mails, form fields, web pages fetched, file names, tool results, memory, earlier model replies.
2. **Who writes each text.** The same user, another user of the same account or tenant, any visitor, an outside sender (incoming e-mail, webhook, scraped page, third-party API), an administrator.
3. **What each model can do.** Its tools and functions, MCP servers, database writes, messages or e-mails it can send, URLs it can fetch, code or commands it can run, files it can write, and where its output is shown (a page that renders Markdown images or links can leak data to an outside server).
4. **Which identity acts.** For each tool: does it act with the rights of the user who triggered the run, or with a service key, an admin token or a database role that bypasses access rules?

Then walk backwards: from each tool that changes something, to every text that can choose its arguments, to every writer of that text.

## When it is a finding

A chain is a finding when **a writer with fewer rights than the session that runs the model** can, through text alone, choose an action or reach data that this writer could not reach directly. Typical shapes:

- an outside e-mail, ticket or web page is summarised by an agent that can write to the database, send messages or call an API with a service key;
- a user's profile, comment or document is later read by an admin's assistant that has more rights;
- retrieval or a cache returns another tenant's documents because the query or cache key lacks the tenant;
- the model can read secrets or other users' data, and its output goes somewhere the writer can read (a rendered image URL, a link, an outgoing message).

Report the whole chain as one finding, with a file and line for each piece: where the text is written, where the prompt is assembled, the tool handler that acts. Rate it by its end effect.

## What is not a finding

- A user who makes the model do what that user could already do directly.
- Persuasive text with no capability behind it: no tool, no write, no data the writer should not see, no rendering that leaks.
- A rule in the system prompt is **not** a control. Only checks enforced in code count.

## Controls that count

- The tool handler re-checks the requesting user's rights on the actual arguments (resource owner, tenant), instead of trusting the model.
- Flows that read third-party text get read-only tools, or no tools.
- A human approval that shows and binds the exact action and arguments, not a generic "continue?".
- Output encoded for where it goes: no raw HTML, no auto-loaded images from model-chosen URLs, no model output pasted into SQL, shell commands, paths or URLs.
- Per-user and global spend limits on every loop that can call the model or send messages repeatedly.
