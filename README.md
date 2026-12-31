# gmail-drafts

The Gmail **draft** lifecycle over plain REST, as one runtime-neutral ES module.
Consumed as a git submodule by [swg-tasks](https://github.com/scottgwald/swg-tasks)
(Cloudflare Worker) and by a local Bun MCP server, so both run the same code.

```js
import { createDraftOps, gmailRestApi } from "./vendor/gmail-drafts/gmail-drafts.js";

const api = gmailRestApi(() => getAccessToken());   // one account
const drafts = createDraftOps(api);

await drafts.reply(threadId, body);        // To = counterparty, From = the thread's send-as alias
await drafts.reply(threadId, body, { attachments: [{ name, mime, bytes }], html });   // files and an html body in the same call
await drafts.compose(to, subject, body);
await drafts.forward({ messageId }, to, body);     // or { threadId }: the original below, its files carried over
await drafts.attach(draftId, [{ name, mime, bytes }]);
await drafts.list();                       // { drafts: [{draft_id, thread_id, to, subject}], total }
await drafts.get(draftId);                 // headers + plain-text body
await drafts.update(draftId, body, to, subject);   // to/subject optional; keeps threadId + headers
await drafts.delete(draftId);
```

`api(path, opts)` is any authenticated Gmail REST call relative to
`users/me/` that returns parsed JSON (`{}` for an empty body); `gmailRestApi`
builds one from a token getter. Only `fetch`, `TextEncoder`/`TextDecoder`
and `btoa`/`atob` are used.

## Rules baked in

- **reply** addresses the last message *without* the `SENT` label (Reply-To,
  else From), not the last message overall, which would self-address the
  draft whenever you spoke last. `From:` is the last `SENT` message's From,
  so alias-run threads keep their alias. In-Reply-To/References chain to the
  newest message; `threadId` is always sent.
- **reply** quotes the thread's *last* message (your own, when you wrote
  last) the way Gmail's reply does: `> ` lines in text/plain, and in
  text/html Gmail's wrapper (`div.gmail_quote` with a `gmail_attr` line and
  a `blockquote.gmail_quote`) around the message's own html part — which
  Gmail folds behind its three dots. The foreign html goes through
  `cleanQuotedHtml` first (no script, style, iframe, object, embed, form,
  `on*=` attribute or `javascript:` url; cut at 200 KB). `References` is the
  quoted message's own chain plus its Message-ID. A draft sitting on the
  thread is not a message of it. `quote: false` leaves the quote out.
- **update** keeps a quote the draft holds (`keepDraftQuote`): the new text
  replaces what was written above it; `get` says `has_quote`.
- **update** re-reads the draft's metadata first and carries `threadId` and
  From/To/Subject/In-Reply-To/References forward; a bare PUT would silently
  detach the draft from its conversation.
- **update** and **attach** keep the draft's inline parts (a signature logo,
  a pasted picture: `multipart/related` around the alternative, each with its
  Content-ID) and every header they do not write themselves, except the MIME
  ones and the ones Gmail stamps on each save (Message-ID, Date, Received).
  **attach** leaves the draft's text and html as they are and replaces a file
  of the same name.
- **forward** writes the original below the body the way Gmail's forward
  does: the "Forwarded message" lines, the message's text, and in the html
  part its own html (cleaned) inside Gmail's `gmail_quote` wrapper. The
  original's attachments and inline pictures are carried over; the draft
  stays on the original's thread.
- **html**: `reply`, `compose`, `update` and `forward` take the body as html
  (`opts.html`); it goes through `cleanQuotedHtml`, and the text part is
  derived from it when no text is given.
- **delete** tolerates the 204 empty body.
- An id fills one segment of a path: `.`, `..` and an empty id are refused
  before any call.
- **Draft-only by construction.** No function builds a URL containing
  `send`; the test asserts it across the whole lifecycle. Do not add one.

## Test

```
npm test          # node test/gmail-drafts.test.mjs
bun test/gmail-drafts.test.mjs
```
