// Walks the whole draft lifecycle against a recording fake `api`, then the
// REST adapter against a fake fetch. Plain asserts, no framework: runs under
// `node test/gmail-drafts.test.mjs` and `bun test/gmail-drafts.test.mjs`.
import assert from "node:assert";
import { createDraftOps, gmailRestApi, gmailRawMime, mailBodyText, quotedPrintable, htmlOfText, flowedText, mailAttachments, mailInlineCount, mimeHeaderEncode, mimeHeaderDecode, mimeAddressEncode, mimeAddressDecode,
  cleanQuotedHtml, gmailQuoteHtml, htmlQuoteBlock, textQuoteTail, keepDraftQuote, QUOTE_HTML_MAX, mimeOfName, mailInlineParts, mailOtherHeaders, bodyOfHtml } from "../gmail-drafts.js";

const b64url = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
const b64u = (s) => Buffer.from(s).toString("base64url");
const hdrs = (o) => Object.entries(o).map(([name, value]) => ({ name, value }));
// the quoted-printable text back, and the two parts of the alternative
const qpDecode = (s) => Buffer.from(s.replace(/=\r\n/g, "").replace(/=([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), "binary").toString("utf8").replace(/\r\n/g, "\n");
const partsOf = (mime) => {
  const b = mime.match(/multipart\/alternative; boundary="([^"]+)"/)[1];
  const chunks = mime.split(`--${b}`).slice(1, -1).map((c) => c.split("\r\n\r\n").slice(1).join("\r\n\r\n").replace(/\r\n$/, ""));
  return { text: qpDecode(chunks[0]), html: qpDecode(chunks[1]) };
};

const M2_HTML = '<html><head><title>t</title><style>p{color:red}</style></head><body bgcolor="#fff"><div dir="ltr">My <b>own</b> last message<br>'
  + '<a href="https://x.de/p?a=1&amp;b=2" onclick="steal()" target="_blank">second</a> line <img src="cid:ii_logo" alt="logo" width="20">'
  + '<script>alert(1)</script><a href="javascript:alert(2)">bad</a></div></body></html>';
const M2_CLEAN = '<div dir="ltr">My <b>own</b> last message<br><a href="https://x.de/p?a=1&amp;b=2" target="_blank">second</a> line <img src="cid:ii_logo" alt="logo" width="20"><a>bad</a></div>';
const QUOTE_OPEN = '<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">';
const QUOTE_BQ = '<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">';
const QUOTE_END = "</blockquote></div>";

const calls = [];
const api = async (path, opts = {}) => {
  const method = opts.method || "GET";
  const body = opts.body ? JSON.parse(opts.body) : null;
  calls.push({ path, method, body });
  if (path.startsWith("threads/th3")) {
    return { messages: [
      { id: "m1", labelIds: ["INBOX"], payload: { headers: hdrs({ From: "Counter Party <cp@x.de>", Subject: "Hello", "Message-ID": "<mid1@x>", Date: "Mon, 2 Nov 2026 10:00:00 +0100" }) } },
      { id: "m2", labelIds: ["SENT"], payload: { headers: hdrs({ From: "Scott Greenwald <scottgwald@gmail.com>", To: "Counter Party <cp@x.de>", Subject: "Re: Hello", "Message-ID": "<mid9@x>",
        References: "<mid0@x> <mid1@x>", Date: "Tue, 3 Nov 2026 08:30:00 +0100" }) } },
    ] };
  }
  if (path === "messages/m1?format=full") {
    return { id: "m1", payload: { mimeType: "text/plain", body: { data: b64u("Original line one\nline two") },
      headers: hdrs({ From: "Counter Party <cp@x.de>", Date: "Mon, 2 Nov 2026 10:00:00 +0100" }) } };
  }
  // swg-tasks rev10 B3: the thread's last message, as Gmail hands it over in
  // full — an alternative of text and html (formatting, a link, an inline
  // picture, and things that must not survive the quote)
  if (path === "messages/m2?format=full") {
    return { id: "m2", payload: { mimeType: "multipart/alternative",
      headers: hdrs({ From: "Scott Greenwald <scottgwald@gmail.com>", Date: "Tue, 3 Nov 2026 08:30:00 +0100" }),
      parts: [
        { mimeType: "text/plain", body: { data: b64u("My own last message\nsecond line\n") } },
        { mimeType: "text/html", body: { data: b64u(M2_HTML) } },
      ] } };
  }
  if (path === "drafts" && method === "POST") return { id: "drX", message: { id: "mX", threadId: body.message.threadId || "tNew" } };
  if (path === "drafts?maxResults=15") return { drafts: [{ id: "drX" }, { id: "drBroken" }] };
  if (path === "drafts/drBroken?format=full") throw new Error("gmail drafts/drBroken 404");
  if (path === "drafts/drX?format=full") {
    return { id: "drX", message: { id: "mX", threadId: "th3", labelIds: ["DRAFT"], internalDate: "1793692800000", sizeEstimate: 2345, payload: {
      headers: hdrs({ From: "Scott Greenwald <scottgwald@gmail.com>", To: "Counter Party <cp@x.de>", Cc: "Third <t@x.de>", Bcc: "Me <me@x.de>",
        "Reply-To": "replies@x.de", Subject: "Re: Hello", Date: "Tue, 3 Nov 2026 09:00:00 +0100", "Message-ID": "<draft1@mail.gmail.com>", "In-Reply-To": "<mid9@x>", References: "<mid1@x> <mid9@x>" }),
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "text/html", body: { data: b64u("<p>Hi &amp; bye</p>") } },
        { mimeType: "application/pdf", filename: "keep.pdf", body: { attachmentId: "attK", size: 7 } },
        { mimeType: "image/png", filename: "logo.png", headers: hdrs({ "Content-ID": "<logo>" }), body: { attachmentId: "attL", size: 3 } },
      ],
    } } };
  }
  if (path === "messages/mX/attachments/attK") return { size: 7, data: b64u("PDFDATA") };
  if (path === "messages/mX/attachments/attL") return { size: 3, data: b64u("PNG") };
  // swg-tasks cov1 G3: a message to forward (text, html with a picture by cid, the picture, a file), its thread, and a draft with a header of its own
  if (path === "messages/mF?format=full" || path === "threads/thF?format=full") {
    const mF = { id: "mF", threadId: "thF", labelIds: ["INBOX"], payload: { mimeType: "multipart/mixed",
      headers: hdrs({ From: "=?UTF-8?B?" + Buffer.from("Zoë Example").toString("base64") + "?= <zoe@example.com>", To: "Pat Example <pat@example.com>", Cc: "Third <third@example.com>",
        Subject: "Hello", Date: "Mon, 28 Dec 2026 10:00:00 +0100", "Message-ID": "<mF@example.com>", References: "<m0@example.com>" }),
      parts: [{ mimeType: "multipart/related", parts: [
        { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64u("The original text\nsecond line\n") } },
          { mimeType: "text/html", body: { data: b64u('<div>The <b>original</b> text<br>second line <img src="cid:logoF"><script>x()</script></div>') } }] },
        { mimeType: "image/png", filename: "logo.png", headers: hdrs({ "Content-ID": "<logoF>", "Content-Disposition": 'inline; filename="logo.png"' }), body: { attachmentId: "attFL", size: 3 } }] },
      { mimeType: "application/pdf", filename: "terms.pdf", body: { attachmentId: "attFP", size: 5 } }] } };
    if (path.startsWith("messages/")) return mF;
    return { id: "thF", messages: [mF,
      { id: "mS", threadId: "thF", labelIds: ["SENT"], payload: { mimeType: "text/plain", body: { data: b64u("My answer") },
        headers: hdrs({ From: "Pat Alias <alias@example.com>", To: "Zoe <zoe@example.com>", Subject: "Re: Hello", Date: "Tue, 29 Dec 2026 09:00:00 +0100", "Message-ID": "<mS@example.com>", References: "<m0@example.com> <mF@example.com>" }) } },
      { id: "mD", threadId: "thF", labelIds: ["DRAFT"], payload: { mimeType: "text/plain", body: { data: b64u("a draft on the thread") }, headers: hdrs({ Subject: "Re: Hello" }) } }] };
  }
  if (path === "messages/mF/attachments/attFL") return { size: 3, data: b64u("PNG") };
  if (path === "messages/mF/attachments/attFP") return { size: 5, data: b64u("TERMS") };
  if (path === "drafts/drH?format=full") {
    return { id: "drH", message: { id: "mH", threadId: "thH", labelIds: ["DRAFT"], payload: { mimeType: "multipart/mixed",
      headers: hdrs({ "MIME-Version": "1.0", Date: "Tue, 29 Dec 2026 09:00:00 +0100", "Message-ID": "<drH@mail.gmail.com>", From: "Pat Example <pat@example.com>", To: "Zoe <zoe@example.com>",
        Subject: "With a logo", "X-Marker": "kept\r\n folded value", "List-Unsubscribe": "<mailto:off@example.com>", "Content-Type": "multipart/mixed; boundary=x", Received: "by a host" }),
      parts: [{ mimeType: "multipart/related", parts: [
        { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64u("draft text\n\n-- \nPat") } },
          { mimeType: "text/html", body: { data: b64u('<div>draft <i>text</i></div><div><img src="cid:sig1"> Pat <img src="cid:sig2"></div>') } }] },
        { mimeType: "image/png", filename: "sig.png", headers: hdrs({ "Content-ID": "<sig1>" }), body: { attachmentId: "attHS", size: 3 } },
        { mimeType: "image/gif", filename: "", headers: hdrs({ "Content-ID": "<sig2>", "Content-Disposition": "inline" }), body: { data: b64u("GIF"), size: 3 } }] },
      { mimeType: "application/pdf", filename: "keep.pdf", body: { attachmentId: "attHK", size: 4 } }] } } };
  }
  if (path === "messages/mH/attachments/attHS") return { size: 3, data: b64u("SIG") };
  if (path === "messages/mH/attachments/attHK") return { size: 4, data: b64u("KEEP") };
  if (path === "drafts/drH" && method === "PUT") return { id: "drH", message: { threadId: body.message.threadId } };
  if (path === "drafts/drX" && method === "PUT") return { id: "drX", message: { threadId: body.message.threadId } };
  if (path === "drafts/drX" && method === "DELETE") return {};
  throw new Error("unexpected call " + method + " " + path);
};

const ops = createDraftOps(api);

// reply: counterparty + alias + threading; the thread's LAST message quoted
// in Gmail's format (D4 b; swg-tasks rev10 B3) — here Scott's own, since he
// wrote last: "> " lines in the text, Gmail's wrapper around the message's
// own html (cleaned) in the html
{
  const r = await ops.reply("th3", "hello again");
  assert.equal(r.draftId, "drX");
  assert(r.to.includes("cp@x.de"), "targets the counterparty, not the last (own) message: " + r.to);
  assert(r.from && r.from.includes("scottgwald@gmail.com"), "adopts the thread's send-as alias");
  assert.equal(r.subject, "Re: Hello");
  assert.equal(r.quoted, true);
  assert(/metadataHeaders=References/.test(calls.find((c) => c.path.startsWith("threads/th3")).path), "the thread read asks for References");
  assert(calls.some((c) => c.path === "messages/m2?format=full") && !calls.some((c) => c.path === "messages/m1?format=full"), "the last message is fetched in full, not the counterparty's");
  const post = calls.filter((c) => c.path === "drafts" && c.method === "POST").pop();
  assert.equal(post.body.message.threadId, "th3", "threadId sent with the draft");
  const mime = b64url(post.body.message.raw);
  assert(mime.includes("From: Scott Greenwald <scottgwald@gmail.com>\r\n"), "From header in MIME");
  assert(mime.includes("To: Counter Party <cp@x.de>\r\n"));
  assert(!/^(Cc|Bcc):/m.test(mime), "no Cc / Bcc when none given");
  assert(mime.includes("In-Reply-To: <mid9@x>\r\n") && mime.includes("References: <mid0@x> <mid1@x> <mid9@x>\r\n"), "threads to the newest message; References = its own chain, then its id: " + mime.slice(0, 400));
  const parts = partsOf(mime);
  assert.equal(parts.text, "hello again\n\nOn Tue, 3 Nov 2026 08:30:00 +0100, Scott Greenwald <scottgwald@gmail.com> wrote:\n> My own last message\n> second line", "the body, then the quote: " + JSON.stringify(parts.text));
  assert.equal(parts.html, "<p>hello again</p>\n" + QUOTE_OPEN + "On Tue, 3 Nov 2026 08:30:00 +0100, Scott Greenwald &lt;scottgwald@gmail.com&gt; wrote:" + QUOTE_BQ + M2_CLEAN + QUOTE_END,
    "the new text, then Gmail's wrapper around the message's own html: " + parts.html);
  assert(!/<script|onclick|javascript:|<style|<title/i.test(parts.html), "nothing active in the quote");
  assert.equal(htmlQuoteBlock(parts.html), parts.html.slice("<p>hello again</p>\n".length), "the block a later update keeps");
  console.log("reply: pass");
}

// the quote's fallbacks (swg-tasks rev10 B3): a message with no html part is
// wrapped as the html of its text; one with html only gives the "> " lines
// from that html; a message with no body is not quoted; a draft sitting on
// the thread is neither answered nor quoted, and nobody is addressed from it
{
  const mk = (last, full, extra = []) => {
    const seen = [];
    const fake = async (path, opts = {}) => {
      seen.push({ path, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
      if (path.startsWith("threads/")) return { messages: [...last, ...extra] };
      if (path.startsWith("messages/")) { const f = full[path.slice(9).split("?")[0]]; if (!f) throw new Error("gmail 404"); return f; }
      return { id: "dQ", message: { threadId: "tQ" } };
    };
    return { ops: createDraftOps(fake), seen, raw: () => b64url(seen.filter((c) => c.path === "drafts").pop().body.message.raw) };
  };
  const inc = (id, mid, more = {}) => ({ id, labelIds: ["INBOX"], payload: { headers: hdrs({ From: "=?UTF-8?B?" + Buffer.from("Müller, Zoë").toString("base64") + "?= <z@x.de>", Subject: "S", "Message-ID": mid, Date: "Wed, 4 Nov 2026 09:00:00 +0100", ...more }) } });
  // text only: the wrapper holds the html of the text; the attribution names the sender decoded
  let t = mk([inc("p1", "<p1@x>")], { p1: { id: "p1", payload: { mimeType: "text/plain", body: { data: b64u("a <b> line\n\nsecond para") }, headers: hdrs({}) } } });
  let r = await t.ops.reply("tQ", "ok");
  let parts = partsOf(t.raw());
  assert.equal(r.quoted, true);
  assert.equal(parts.text, 'ok\n\nOn Wed, 4 Nov 2026 09:00:00 +0100, "Müller, Zoë" <z@x.de> wrote:\n> a <b> line\n> \n> second para'.replace("> \n", ">\n"), JSON.stringify(parts.text));
  assert.equal(parts.html, "<p>ok</p>\n" + QUOTE_OPEN + "On Wed, 4 Nov 2026 09:00:00 +0100, &quot;Müller, Zoë&quot; &lt;z@x.de&gt; wrote:" + QUOTE_BQ + "<p>a &lt;b&gt; line</p>\n<p>second para</p>" + QUOTE_END, parts.html);
  assert(t.raw().includes("In-Reply-To: <p1@x>\r\nReferences: <p1@x>\r\n"), "no chain of its own: References is its id");
  // html only: the text quote comes from the html, the html quote is the html, cleaned
  t = mk([inc("p2", "<p2@x>")], { p2: { id: "p2", payload: { mimeType: "text/html", body: { data: b64u("<div>Hello <i>there</i></div><div>second</div>") }, headers: hdrs({}) } } });
  r = await t.ops.reply("tQ", "ok");
  parts = partsOf(t.raw());
  assert.equal(parts.text, 'ok\n\nOn Wed, 4 Nov 2026 09:00:00 +0100, "Müller, Zoë" <z@x.de> wrote:\n> Hello there\n> second', JSON.stringify(parts.text));
  assert(parts.html.endsWith(QUOTE_BQ + "<div>Hello <i>there</i></div><div>second</div>" + QUOTE_END), parts.html);
  // no body at all, and a message that cannot be read: not quoted, the draft is the text alone
  t = mk([inc("p3", "<p3@x>")], { p3: { id: "p3", payload: { mimeType: "multipart/mixed", parts: [], headers: hdrs({}) } } });
  r = await t.ops.reply("tQ", "ok");
  assert.deepEqual([r.quoted, partsOf(t.raw()).text, partsOf(t.raw()).html], [false, "ok", "<p>ok</p>"]);
  t = mk([inc("p4", "<p4@x>")], {});
  r = await t.ops.reply("tQ", "ok");
  assert.deepEqual([r.quoted, partsOf(t.raw()).html], [false, "<p>ok</p>"]);
  // a draft on the thread (an earlier reply, unsent): the message before it is the last one
  const draft = { id: "d9", labelIds: ["DRAFT"], payload: { headers: hdrs({ From: "Scott <me@x.de>", To: "z@x.de", Subject: "Re: S", "Message-ID": "<d9@mail.gmail.com>" }) } };
  t = mk([inc("p5", "<p5@x>", { References: "<p0@x>" })], { p5: { id: "p5", payload: { mimeType: "text/plain", body: { data: b64u("real last") }, headers: hdrs({}) } } }, [draft]);
  r = await t.ops.reply("tQ", "ok");
  assert.equal(r.to, "=?UTF-8?B?" + Buffer.from("Müller, Zoë").toString("base64") + "?= <z@x.de>", "addressed from the incoming message, not from the draft");
  assert(t.raw().includes("In-Reply-To: <p5@x>\r\nReferences: <p0@x> <p5@x>\r\n") && partsOf(t.raw()).text.endsWith("> real last"), "the draft is neither answered nor quoted: " + t.raw().slice(0, 300));
  assert(!t.seen.some((c) => c.path.startsWith("messages/d9")), "the draft is not fetched");
  // a long References chain is folded between ids, every line within 78 characters; it reads back whole
  const chain = Array.from({ length: 30 }, (_, i) => `<a-rather-long-message-id-${i}@mail.example.org>`);
  t = mk([inc("p6", "<p6@x>", { References: chain.join(" ") })], { p6: { id: "p6", payload: { mimeType: "text/plain", body: { data: b64u("x") }, headers: hdrs({}) } } });
  await t.ops.reply("tQ", "ok");
  const head = t.raw().slice(0, t.raw().indexOf("\r\nMIME-Version"));
  assert(head.split("\r\n").every((l) => l.length <= 78), "folded: " + head.split("\r\n").map((l) => l.length).join(","));
  assert.equal(head.slice(head.indexOf("References: ") + 12).replace(/\r\n /g, " "), [...chain, "<p6@x>"].join(" "));
  assert(!t.seen.some((c) => /send/i.test(c.path)), "nothing sends");
  console.log("reply: the quote's fallbacks, a draft on the thread, a folded References: pass");
}

// cleanQuotedHtml (swg-tasks rev10 B3): nothing active survives, the rest does
{
  const c = cleanQuotedHtml;
  assert.equal(c("<p>plain <b>bold</b> &amp; <i>it</i></p>"), "<p>plain <b>bold</b> &amp; <i>it</i></p>", "harmless html is what it was");
  assert.equal(c("a<script>x</script>b<SCRIPT type='x'>y</SCRIPT >c<style>p{}</style>d<iframe src=x>z</iframe>e<object data=x><param></object>f<embed src=x>g<form action=x><input name=q></form>h"), "abcdefgh", "script, style, iframe, object, embed, form: out with their content");
  assert.equal(c("keep<script>never closed <b>x</b>"), "keep", "an unclosed script takes the rest");
  assert.equal(c("a<form action=x>b <b>c</b>"), "ab <b>c</b>", "an unclosed form loses its tag only");
  assert.equal(c("<html><head><meta charset=utf-8><body><p>a head that never closes</p>"), "<p>a head that never closes</p>", "an unclosed head too");
  assert.equal(c("a</script>b</form>c"), "abc", "a stray end tag of a dropped element goes");
  assert.equal(c('<a href="https://x.de" onclick="x()" ONMOUSEOVER=y() onload=\'z("a")\'>l</a>'), '<a href="https://x.de">l</a>', "on*= attributes out, quoted or not");
  assert.equal(c('<a title="a > b" onclick="x()">l</a>'), '<a title="a > b">l</a>', "a > inside a quoted value does not end the tag");
  assert.equal(c("<img src=x onerror=alert(1)>"), '<img src="x">', "an unquoted handler goes, the tag is written again");
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', ' java\tscript:alert(1)', 'java&#115;cript:alert(1)', 'jav&#x61;script&colon;alert(1)', 'java&NewLine;script:alert(1)', 'vbscript:x']) {
    assert.equal(c(`<a href="${bad}" class="k">l</a>`), '<a class="k">l</a>', "a javascript: url goes, however it is spelt: " + bad);
  }
  assert.equal(c('<div style="background:url(javascript:x)">a</div><p style="color:red">b</p>'), '<div>a</div><p style="color:red">b</p>', "a style that holds one goes, another style stays");
  assert.equal(c('<img src="cid:ii_abc123" alt="x"><img src="https://x.de/a.png">'), '<img src="cid:ii_abc123" alt="x"><img src="https://x.de/a.png">', "cid: images stay as they are");
  assert.equal(c("<!DOCTYPE html><html lang=en><head><meta charset=utf-8><title>T</title><link rel=stylesheet href=x></head><body class=b><!-- note --><p>x</p><?xml version='1.0'?></body></html>"), "<p>x</p>", "the document shell is unwrapped, comments go");
  assert.equal(c("1 < 2 and <3 <b>ok</b>"), "1 &lt; 2 and &lt;3 <b>ok</b>", "a < that opens no tag is text");
  assert.equal(c('<p class=a id="b" hidden data-x=\'he said "hi"\'>x<br/></p>'), '<p class="a" id="b" hidden data-x=\'he said "hi"\'>x<br /></p>', "attributes are written again as they were read");
  assert.equal(c('<a href="x" onclick="never ends>text'), "", "a tag that never ends takes the rest");
  assert.equal(c("<svg><script>x</script><circle r=1 onclick=x /></svg>"), '<svg><circle r="1" /></svg>', "inside svg too");
  assert.equal(c(null), "");
  { // a mail built to be slow is not: 20 000 forms that never close, 300 000 stray "<"
    const t0 = performance.now(); // (a monotonic clock: the wall clock of a test machine may step)
    assert.equal(c("<form>x".repeat(20000)), "x".repeat(20000));
    assert.equal(c("<".repeat(300000), 12), "&lt;&lt;&lt;<br>[…]");
    assert(performance.now() - t0 < 2000, "linear in the input: " + Math.round(performance.now() - t0) + " ms");
  }
  // the cut: 200 KB of html, a visible mark, never inside a tag or an entity
  assert.equal(QUOTE_HTML_MAX, 200 * 1024);
  const big = "<p>" + "x".repeat(1000) + "</p>";
  const cut = c(big.repeat(300));
  assert(cut.length <= QUOTE_HTML_MAX + 10 && cut.endsWith("<br>[…]"), "cut at 200 KB with the mark: " + cut.length + " " + cut.slice(-20));
  assert.equal(c(big.repeat(100)), big.repeat(100), "under the limit: whole, no mark");
  assert.equal(c('<p>abc</p><a href="https://x.de/long">l</a>', 12), "<p>abc</p><br>[…]", "a tag that does not fit is left out whole");
  assert.equal(c("<p>abcdefgh</p>", 8), "<p>abcde<br>[…]", "text is cut where the limit falls");
  assert.equal(c("<p>ab&amp;cd</p>", 8), "<p>ab<br>[…]", "not inside an entity");
  // the wrapper and the two readers of a draft's quote
  assert.equal(gmailQuoteHtml('On Mon, "A, B" <a@x> wrote:', "<p>q</p>"), QUOTE_OPEN + "On Mon, &quot;A, B&quot; &lt;a@x&gt; wrote:" + QUOTE_BQ + "<p>q</p>" + QUOTE_END);
  assert.equal(htmlQuoteBlock("<p>new</p>\n" + gmailQuoteHtml("On x wrote:", "<p>q</p>")), gmailQuoteHtml("On x wrote:", "<p>q</p>"));
  assert.equal(htmlQuoteBlock('<div dir="ltr">hi</div><br><div class="gmail_quote"><div class="gmail_attr">On … wrote:<br></div><blockquote class="gmail_quote">q</blockquote></div>'),
    '<div class="gmail_quote"><div class="gmail_attr">On … wrote:<br></div><blockquote class="gmail_quote">q</blockquote></div>', "Gmail's older wrapper too");
  assert.equal(htmlQuoteBlock('<p>x</p><blockquote class="gmail_quote">q</blockquote><div class="gmail_quote_container">y</div>'), "", "a blockquote alone, or another class, is no quote block");
  assert.equal(htmlQuoteBlock("<p>a</p><blockquote>b</blockquote>"), "");
  assert.deepEqual(textQuoteTail("new text\n\nOn Mon, A <a@x> wrote:\n> one\n> two\n"), { head: "new text", tail: "On Mon, A <a@x> wrote:\n> one\n> two" });
  assert.deepEqual(textQuoteTail("new\n\nOn Mon, Nov 2, 2026 at 10:00 AM A <a@x>\nwrote:\n\n> one\n>\n> two"), { head: "new", tail: "On Mon, Nov 2, 2026 at 10:00 AM A <a@x>\nwrote:\n\n> one\n>\n> two" }, "Gmail's own wrapped attribution");
  assert.deepEqual(textQuoteTail("line\n> a quote without attribution"), { head: "line", tail: "> a quote without attribution" });
  assert.deepEqual(textQuoteTail("> quoted first\nthen my answer"), { head: "> quoted first\nthen my answer", tail: "" }, "a quote that is not the tail is the writer's own");
  assert.deepEqual(textQuoteTail("no quote at all\n"), { head: "no quote at all", tail: "" });
  console.log("the quote: cleanQuotedHtml, the 200 KB cut, Gmail's wrapper, the readers: pass");
}

// reply with cc / bcc, and without the quote
{
  const r = await ops.reply("th3", "no quote", { cc: "Third <t@x.de>", bcc: "me@x.de", quote: false });
  assert.deepEqual([r.cc, r.bcc, r.quoted], ["Third <t@x.de>", "me@x.de", false]);
  const mime = b64url(calls.filter((c) => c.path === "drafts" && c.method === "POST").pop().body.message.raw);
  assert(mime.includes("Cc: Third <t@x.de>\r\nBcc: me@x.de\r\n"), "Cc and Bcc headers: " + mime.slice(0, 200));
  assert.equal(partsOf(mime).text, "no quote", "nothing quoted");
  console.log("reply with cc/bcc, no quote: pass");
}

// reply on a thread with no SENT message: no From header at all
{
  const noSent = async (path) => path.startsWith("threads/") ? { messages: [
    { id: "a", labelIds: ["INBOX"], payload: { headers: hdrs({ From: "A <a@x>", Subject: "S", "Message-ID": "<a@x>" }) } } ] }
    : path.startsWith("messages/") ? {} : { id: "d2", message: { threadId: "t" } };
  const r = await createDraftOps(noSent).reply("t", "x");
  assert.equal(r.from, undefined);
  assert.equal(r.quoted, false, "a message with no text is not quoted");
  console.log("reply without alias: pass");
}

// reply on a thread that holds only your own message (swg-tasks rev8 B3):
// the draft goes to the people that message went to — its To and its Cc —
// not back to you; an explicit cc wins over the inherited one
{
  const ownCalls = [];
  const ownApi = async (path, opts = {}) => {
    ownCalls.push({ path, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
    if (path.startsWith("threads/")) {
      return { messages: [
        { id: "o1", labelIds: ["SENT"], payload: { headers: hdrs({ From: "Scott Greenwald <scottgwald@gmail.com>", To: "Counter Party <cp@x.de>, Second <s@x.de>", Cc: "Third <t@x.de>",
          Subject: "=?UTF-8?B?R3LDvMOfZQ==?= aus Berlin", "Message-ID": "<own1@x>", Date: "Mon, 2 Nov 2026 10:00:00 +0100" }) } } ] };
    }
    if (path === "messages/o1?format=full") {
      return { id: "o1", payload: { mimeType: "text/plain", body: { data: b64u("My first note") },
        headers: hdrs({ From: "Scott Greenwald <scottgwald@gmail.com>", Date: "Mon, 2 Nov 2026 10:00:00 +0100" }) } };
    }
    return { id: "drOwn", message: { threadId: "tOwn" } };
  };
  const own = createDraftOps(ownApi);
  let r = await own.reply("tOwn", "following up");
  assert.deepEqual([r.to, r.cc, r.own_thread, r.subject, r.from], ["Counter Party <cp@x.de>, Second <s@x.de>", "Third <t@x.de>", true, "Re: Grüße aus Berlin", "Scott Greenwald <scottgwald@gmail.com>"], JSON.stringify(r));
  assert(/metadataHeaders=To&metadataHeaders=Cc/.test(ownCalls[0].path), "the thread read asks for To and Cc");
  let mime = b64url(ownCalls.filter((c) => c.path === "drafts").pop().body.message.raw);
  assert(mime.includes("To: Counter Party <cp@x.de>, Second <s@x.de>\r\nCc: Third <t@x.de>\r\n"), "To and Cc of the own message: " + mime.slice(0, 240));
  assert(!/^To: .*scottgwald@gmail\.com/m.test(mime), "not addressed to yourself");
  assert(mime.includes("Subject: =?UTF-8?B?" + Buffer.from("Re: Grüße aus Berlin").toString("base64") + "?=\r\n"), "the subject, decoded and encoded once: " + mime.slice(0, 300));
  assert(mime.includes("In-Reply-To: <own1@x>\r\n"), "threads to your own message");
  assert.equal(partsOf(mime).text, "following up\n\nOn Mon, 2 Nov 2026 10:00:00 +0100, Scott Greenwald <scottgwald@gmail.com> wrote:\n> My first note");
  r = await own.reply("tOwn", "with another cc", { cc: "Other <o@x.de>", quote: false });
  assert.deepEqual([r.to, r.cc], ["Counter Party <cp@x.de>, Second <s@x.de>", "Other <o@x.de>"], "an explicit cc wins");
  mime = b64url(ownCalls.filter((c) => c.path === "drafts").pop().body.message.raw);
  assert(mime.includes("Cc: Other <o@x.de>\r\n") && !mime.includes("Third"), mime.slice(0, 240));
  // a thread with an incoming message is answered as before (no own_thread)
  const r3 = await ops.reply("th3", "as before", { quote: false });
  assert.deepEqual([r3.to, r3.own_thread, r3.cc], ["Counter Party <cp@x.de>", undefined, undefined]);
  assert(!ownCalls.some((c) => c.path.includes("send")), "nothing ever sends");
  console.log("reply on your own thread: pass");
}

// compose
{
  const r = await ops.compose("new@x.de", "Hello", "fresh draft");
  assert.equal(r.draftId, "drX");
  const post = calls.filter((c) => c.path === "drafts" && c.method === "POST").pop();
  assert.equal(post.body.message.threadId, undefined, "compose has no threadId");
  const mime = b64url(post.body.message.raw);
  assert(!mime.includes("From:"), "no From header when none given");
  assert(mime.startsWith("To: new@x.de\r\nSubject: Hello\r\n"));
  const r2 = await ops.compose("new@x.de", "Hello", "with cc", { cc: "c@x.de", bcc: "b@x.de" });
  assert.deepEqual([r2.cc, r2.bcc], ["c@x.de", "b@x.de"]);
  assert(b64url(calls.filter((c) => c.path === "drafts" && c.method === "POST").pop().body.message.raw).startsWith("To: new@x.de\r\nCc: c@x.de\r\nBcc: b@x.de\r\nSubject: Hello\r\n"));
  console.log("compose: pass");
}

// list: hydrated with the draft's fields, and a failed hydrate still emits the bare id
{
  const r = await ops.list();
  assert.equal(r.total, 2);
  // (rev8 B5: from, saved, attachment_count and first_line joined the row)
  assert.deepEqual(r.drafts[0], { draft_id: "drX", thread_id: "th3", from: "Scott Greenwald <scottgwald@gmail.com>", to: "Counter Party <cp@x.de>", subject: "Re: Hello",
    cc: "Third <t@x.de>", bcc: "Me <me@x.de>", reply_to: "replies@x.de", date: "Tue, 3 Nov 2026 09:00:00 +0100", in_reply_to: "<mid9@x>",
    attachments: [{ id: "attK", name: "keep.pdf", mime: "application/pdf", size: 7 }],
    saved: "2026-11-03T08:00:00.000Z", attachment_count: 1, first_line: "Hi & bye" });
  assert.deepEqual(r.drafts[1], { draft_id: "drBroken" });
  console.log("list: pass");
}

// get: html fallback stripped to text, the fields, the inline logo left out
{
  const r = await ops.get("drX");
  assert.equal(r.thread_id, "th3");
  assert.equal(r.body, "Hi & bye");
  assert.deepEqual([r.cc, r.bcc, r.reply_to, r.date, r.in_reply_to, r.body_truncated], ["Third <t@x.de>", "Me <me@x.de>", "replies@x.de", "Tue, 3 Nov 2026 09:00:00 +0100", "<mid9@x>", false]);
  assert.deepEqual(r.attachments, [{ id: "attK", name: "keep.pdf", mime: "application/pdf", size: 7 }]);
  // rev8 B5: everything about the draft, in one answer
  assert.deepEqual(r, { draft_id: "drX", thread_id: "th3", message_id: "mX", from: "Scott Greenwald <scottgwald@gmail.com>",
    to: "Counter Party <cp@x.de>", subject: "Re: Hello", cc: "Third <t@x.de>", bcc: "Me <me@x.de>", reply_to: "replies@x.de",
    date: "Tue, 3 Nov 2026 09:00:00 +0100", saved: "2026-11-03T08:00:00.000Z",
    rfc_message_id: "<draft1@mail.gmail.com>", in_reply_to: "<mid9@x>", references: "<mid1@x> <mid9@x>",
    labels: ["DRAFT"], size: 2345, has_html: true, has_quote: false,
    attachments: [{ id: "attK", name: "keep.pdf", mime: "application/pdf", size: 7 }], inline_count: 1,
    body: "Hi & bye", body_chars: 8, body_truncated: false }, JSON.stringify(r));
  // a long body is cut at 4000 and says so; full returns all of it; a bare draft has quiet defaults
  const longApi = async (path) => ({ id: "drL", message: { id: "mL", payload: { mimeType: "text/plain", body: { data: b64u("z".repeat(5000)) },
    headers: hdrs({ To: "a@x", Subject: "=?UTF-8?B?R3LDvMOfZQ==?=" }) } } });
  const cut = await createDraftOps(longApi).get("drL");
  assert.deepEqual([cut.body.length, cut.body_chars, cut.body_truncated, cut.full], [4000, 5000, true, undefined]);
  const whole = await createDraftOps(longApi).get("drL", { full: true });
  assert.deepEqual([whole.body.length, whole.body_chars, whole.body_truncated, whole.full], [5000, 5000, false, true]);
  assert.deepEqual([cut.subject, cut.thread_id, cut.saved, cut.rfc_message_id, cut.references, cut.labels, cut.size, cut.has_html, cut.has_quote, cut.inline_count, cut.attachments],
    ["Grüße", null, "", "", "", [], 0, false, false, 0, []], "a draft with nothing else: " + JSON.stringify({ ...cut, body: "" }));
  assert.equal(mailInlineCount({ parts: [{ mimeType: "text/plain", headers: hdrs({ "Content-Disposition": "inline" }), body: { data: "eA" } },
    { mimeType: "image/png", filename: "l.png", headers: hdrs({ "Content-ID": "<l>" }), body: { attachmentId: "2" } },
    { mimeType: "image/gif", headers: hdrs({ "Content-Disposition": "inline" }), body: { data: "eA" } },
    { mimeType: "application/pdf", filename: "a.pdf", headers: hdrs({ "Content-Disposition": "attachment" }), body: { attachmentId: "1" } }] }), 2, "the text itself and a real attachment are not inline parts");
  console.log("get: pass");
}

// update: keeps thread + headers (Cc, Bcc, Reply-To) + the attachments it did
// not touch, overrides only what's given
{
  const r = await ops.update("drX", "new text");
  assert.equal(r.threadId, "th3");
  const put = calls.filter((c) => c.method === "PUT").pop();
  assert.equal(put.body.message.threadId, "th3", "update keeps the thread");
  const mime = b64url(put.body.message.raw);
  assert(mime.includes("To: Counter Party <cp@x.de>\r\nCc: Third <t@x.de>\r\nBcc: Me <me@x.de>\r\nReply-To: replies@x.de\r\n"), "Cc, Bcc, Reply-To kept: " + mime.slice(0, 300));
  assert(mime.includes("In-Reply-To: <mid9@x>\r\n"));
  assert(/multipart\/mixed; boundary="mixed-/.test(mime) && mime.includes('filename="keep.pdf"') && mime.includes(Buffer.from("PDFDATA").toString("base64")), "the attachment rides along, inside the mixed part: " + mime.slice(0, 400));
  // (swg-tasks cov1 G3: the inline logo stays on the draft, as an inline part - it was dropped before)
  assert(!/Content-Disposition: attachment; filename="logo\.png"/.test(mime) && /multipart\/related; boundary="rel-/.test(mime)
    && mime.includes('Content-Disposition: inline; filename="logo.png"\r\nContent-ID: <logo>\r\n'), "the inline logo is no attachment, and it rides along inline");
  assert.equal(partsOf(mime).text, "new text");
  assert(calls.some((c) => c.path === "messages/mX/attachments/attK"), "the attachment's bytes were fetched again");
  await ops.update("drX", "t2", "other@x.de", "New subject", { cc: "" });
  const mime2 = b64url(calls.filter((c) => c.method === "PUT").pop().body.message.raw);
  assert(mime2.includes("To: other@x.de\r\n") && mime2.includes("Subject: New subject\r\n") && !/^Cc:/m.test(mime2) && mime2.includes("Bcc: Me <me@x.de>\r\n"), "to/subject replaced, cc cleared, bcc kept: " + mime2.slice(0, 300));
  console.log("update: pass");
}

// update keeps the quote a draft holds (swg-tasks rev10 B3): the html is the
// new text's html plus the div.gmail_quote block unchanged; the text keeps
// its "> " tail unless the new text brings one; get says has_quote
{
  const block = gmailQuoteHtml("On Tue, 3 Nov 2026 08:30:00 +0100, Scott Greenwald <scottgwald@gmail.com> wrote:", M2_CLEAN);
  const tail = "On Tue, 3 Nov 2026 08:30:00 +0100, Scott Greenwald <scottgwald@gmail.com> wrote:\n> My own last message\n> second line";
  const qCalls = [];
  const held = { text: "first version\n\n" + tail, html: "<p>first version</p>\n" + block };
  const qApi = async (path, opts = {}) => {
    qCalls.push({ path, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
    if (path === "drafts/dQ?format=full") return { id: "dQ", message: { id: "mQ", threadId: "tQ", payload: { mimeType: "multipart/mixed",
      headers: hdrs({ From: "Scott <me@x.de>", To: "cp@x.de", Subject: "Re: Hello", "In-Reply-To": "<mid9@x>", References: "<mid0@x> <mid1@x> <mid9@x>" }),
      parts: [{ mimeType: "multipart/alternative", parts: [
        { mimeType: "text/plain", body: { data: b64u(held.text) } }, { mimeType: "text/html", body: { data: b64u(held.html) } }] },
      { mimeType: "application/pdf", filename: "keep.pdf", body: { attachmentId: "attQ", size: 7 } }] } } };
    if (path === "messages/mQ/attachments/attQ") return { size: 7, data: b64u("PDFDATA") };
    return { id: "dQ", message: { threadId: "tQ" } };
  };
  const qOps = createDraftOps(qApi);
  const lastPut = () => b64url(qCalls.filter((c) => c.method === "PUT").pop().body.message.raw);
  const got = await qOps.get("dQ");
  assert.deepEqual([got.has_quote, got.has_html, got.body], [true, true, held.text], "get: has_quote, the body with its tail");
  // a new text without a quote: the tail and the block stay
  await qOps.update("dQ", "second version\n\nwith two paragraphs");
  let parts = partsOf(lastPut());
  assert.equal(parts.text, "second version\n\nwith two paragraphs\n\n" + tail, JSON.stringify(parts.text));
  assert.equal(parts.html, "<p>second version</p>\n<p>with two paragraphs</p>\n" + block, parts.html);
  assert(lastPut().includes("In-Reply-To: <mid9@x>\r\nReferences: <mid0@x> <mid1@x> <mid9@x>\r\n") && lastPut().includes('filename="keep.pdf"'), "thread headers and the attachment as before");
  // the body read with get, edited and handed back (it carries the tail): the quote stands once, in both parts
  await qOps.update("dQ", got.body.replace("first version", "third version"));
  parts = partsOf(lastPut());
  assert.equal(parts.text, "third version\n\n" + tail);
  assert.equal(parts.html, "<p>third version</p>\n" + block, "the tail is not rendered a second time: " + parts.html);
  assert.equal((parts.html.match(/gmail_quote_container/g) || []).length, 1);
  // … also when get had cut the body short (inside the quote): the whole tail is back, once
  await qOps.update("dQ", "fourth version\n\n" + tail.slice(0, tail.length - 9));
  parts = partsOf(lastPut());
  assert.deepEqual([parts.text, parts.html], ["fourth version\n\n" + tail, "<p>fourth version</p>\n" + block], JSON.stringify(parts.text));
  // a new text that ends in a "> " line of its own (not the draft's quote): it is the writer's, in both parts, and the quote follows
  await qOps.update("dQ", "see what she wrote:\n> something else entirely");
  parts = partsOf(lastPut());
  assert.equal(parts.text, "see what she wrote:\n> something else entirely\n\n" + tail);
  assert.equal(parts.html, "<p>see what she wrote:<blockquote>something else entirely</blockquote></p>\n" + block, parts.html);
  // a draft without a quote is rebuilt from its text, as it always was
  assert.deepEqual(keepDraftQuote({ mimeType: "text/plain", body: { data: b64u("plain") } }, "new"), { text: "new", html: undefined });
  assert.deepEqual(keepDraftQuote({ mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64u("a\n> b") } }, { mimeType: "text/html", body: { data: b64u("<p>a<blockquote>b</blockquote></p>") } }] }, "new"),
    { text: "new", html: undefined }, "a bare blockquote (a draft of before) is no kept quote");
  // a draft Gmail itself saved: its wrapper, a text tail with a blank line after the attribution
  held.html = '<div dir="ltr">typed in Gmail</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Mon, Nov 2, 2026 at 10:00 AM A &lt;<a href="mailto:a@x">a@x</a>&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div dir="ltr">orig</div></blockquote></div>';
  held.text = "typed in Gmail\n\nOn Mon, Nov 2, 2026 at 10:00 AM A <a@x> wrote:\n\n> orig\n";
  await qOps.update("dQ", "retyped");
  parts = partsOf(lastPut());
  assert.equal(parts.text, "retyped\n\nOn Mon, Nov 2, 2026 at 10:00 AM A <a@x> wrote:\n\n> orig");
  assert.equal(parts.html, "<p>retyped</p>\n" + held.html.slice(held.html.indexOf('<div class="gmail_quote')), "Gmail's own block, byte for byte");
  assert(!qCalls.some((c) => /send/i.test(c.path)), "nothing sends");
  console.log("update keeps the quote; get has_quote: pass");
}

// delete
{
  await ops.delete("drX");
  assert(calls.some((c) => c.method === "DELETE" && c.path === "drafts/drX"), "delete hit the API");
  console.log("delete: pass");
}

// The hard boundary.
// swg-tasks cov1 G3: files and an html body in the same call, forward, what update and attach keep
{
  const lastRaw = (m) => b64url(calls.filter((c) => c.method === m).pop().body.message.raw);
  const file = (name, text, mime) => ({ name, mime: mime || mimeOfName(name), bytes: new TextEncoder().encode(text) });
  const b64 = (t) => Buffer.from(t).toString("base64");
  // the type table
  assert.deepEqual(["a.docx", "a.xlsx", "a.pptx", "a.zip", "a.eml", "a.ics", "a.heic", "a.mp3", "a.mp4", "a.wav", "a.html", "A.PDF", "a.unknown", "noext"].map(mimeOfName),
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      "application/zip", "message/rfc822", "text/calendar", "image/heic", "audio/mpeg", "video/mp4", "audio/wav", "text/html", "application/pdf", "application/octet-stream", "application/octet-stream"]);
  // an inline part: related around the alternative, inside the mixed part when there are files
  const rel = b64url(gmailRawMime([["To", "a@x"]], "body", { html: '<p>body <img src="cid:pic1"></p>', inline: [{ name: "pic.png", mime: "image/png", cid: "<pic1>", bytes: new TextEncoder().encode("PNG") }], attachments: [file("f.txt", "hi")] }));
  assert(/^To: a@x\r\nMIME-Version: 1\.0\r\nContent-Type: multipart\/mixed; boundary="mixed-[a-z0-9]+"\r\n\r\n--mixed-[a-z0-9]+\r\nContent-Type: multipart\/related; boundary="rel-[a-z0-9]+"\r\n\r\n--rel-[a-z0-9]+\r\nContent-Type: multipart\/alternative/.test(rel), rel.slice(0, 300));
  assert(rel.includes('Content-Type: image/png; name="pic.png"\r\nContent-Disposition: inline; filename="pic.png"\r\nContent-ID: <pic1>\r\nX-Attachment-Id: pic1\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64("PNG") + "\r\n--rel-"), rel);
  assert(/--rel-[a-z0-9]+--\r\n--mixed-[a-z0-9]+\r\nContent-Type: text\/plain; name="f\.txt"/.test(rel), "the file follows the related part");
  const relOnly = b64url(gmailRawMime([["To", "a@x"]], "body", { inline: [{ name: "pic.png", mime: "image/png", cid: "pic1", bytes: new Uint8Array(1) }] }));
  assert(/^To: a@x\r\nMIME-Version: 1\.0\r\nContent-Type: multipart\/related/.test(relOnly) && !/multipart\/mixed/.test(relOnly), "no files: the related part is the message");
  // the readers
  const pl = { parts: [{ mimeType: "application/pdf", filename: "a.pdf", body: { attachmentId: "1", size: 2 } }, { mimeType: "image/png", filename: "l.png", headers: hdrs({ "Content-ID": "<l>" }), body: { attachmentId: "2", size: 3 } },
    { mimeType: "image/gif", filename: "", headers: hdrs({ "Content-Disposition": "inline" }), body: { data: b64u("GIF") } }] };
  assert.deepEqual(mailAttachments(pl, { inline: true }), [{ id: "1", name: "a.pdf", mime: "application/pdf", size: 2 }, { id: "2", name: "l.png", mime: "image/png", size: 3, inline: true }], "inline parts are listed on request, marked");
  assert.deepEqual(mailInlineParts(pl), [{ id: "2", data: null, name: "l.png", mime: "image/png", cid: "l" }, { id: null, data: b64u("GIF"), name: "", mime: "image/gif", cid: "" }]);
  assert.deepEqual(mailOtherHeaders({ headers: hdrs({ From: "a@x", "X-A": "1", Date: "d", "Message-ID": "<i>", "Content-Type": "t", Received: "r", "X-Gm-Message-State": "s", "Bad Name": "x", "X-B": "two\r\n lines" }) }, ["From"]), [["X-A", "1"], ["X-B", "two lines"]]);
  assert.deepEqual(bodyOfHtml("", '<p onclick="x()">Hi <b>there</b></p><script>bad()</script>'), { text: "Hi there", html: "<p>Hi <b>there</b></p>" });
  assert.deepEqual(bodyOfHtml("as text", "  "), { text: "as text", html: undefined });
  // reply with files and an html body, in one call
  let r = await ops.reply("th3", "", { html: "<p>Hello <b>again</b></p><script>bad()</script>", attachments: [file("plan.docx", "DOCX")] });
  let mime = lastRaw("POST");
  assert.equal(r.draftId, "drX");
  assert(/multipart\/mixed; boundary="mixed-/.test(mime) && mime.includes('Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document; name="plan.docx"\r\nContent-Disposition: attachment; filename="plan.docx"\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64("DOCX")), "the file is on the draft: " + mime.slice(0, 300));
  let parts = partsOf(mime);
  assert(parts.html.startsWith("<p>Hello <b>again</b></p>\n" + QUOTE_OPEN) && !/script/.test(parts.html), "the html body as given, nothing active, then the quote: " + parts.html.slice(0, 120));
  assert(parts.text.startsWith("Hello again\n\nOn Tue, 3 Nov 2026"), "the text part is derived from the html: " + parts.text.slice(0, 60));
  // compose with files and an html body
  r = await ops.compose("new@x.de", "Subject", "the text I wrote", { html: "<h1>Title</h1><p>the html I wrote</p>", attachments: [file("a.zip", "ZIP"), file("b.ics", "ICS")] });
  mime = lastRaw("POST");
  parts = partsOf(mime);
  assert.deepEqual([parts.text, parts.html], ["the text I wrote", "<h1>Title</h1><p>the html I wrote</p>"]);
  assert(mime.includes('Content-Type: application/zip; name="a.zip"') && mime.includes('Content-Type: text/calendar; name="b.ics"'), "both files, typed by the table");
  // forward by message id: Gmail's forwarded block, the original's file and inline picture, on its thread
  r = await ops.forward({ messageId: "mF" }, "New Person <new@example.com>", "FYI, see below.", { cc: "c@example.com", attachments: [file("extra.txt", "EXTRA")] });
  assert.deepEqual(r, { draftId: "drX", to: "New Person <new@example.com>", subject: "Fwd: Hello", cc: "c@example.com", forwarded: "mF", threadId: "thF", attachments: ["terms.pdf", "extra.txt"], inline_count: 1 });
  let post = calls.filter((c) => c.path === "drafts" && c.method === "POST").pop();
  assert.equal(post.body.message.threadId, "thF", "the draft stays on the original's thread");
  mime = b64url(post.body.message.raw);
  assert(mime.startsWith("To: New Person <new@example.com>\r\nCc: c@example.com\r\nSubject: Fwd: Hello\r\nIn-Reply-To: <mF@example.com>\r\nReferences: <m0@example.com> <mF@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed"), "no From for a message that was not sent from here: " + mime.slice(0, 260));
  parts = partsOf(mime);
  const FWD_HEAD = ["---------- Forwarded message ---------", "From: Zoë Example <zoe@example.com>", "Date: Mon, 28 Dec 2026 10:00:00 +0100", "Subject: Hello", "To: Pat Example <pat@example.com>", "Cc: Third <third@example.com>"];
  assert.equal(parts.text, "FYI, see below.\n\n" + FWD_HEAD.join("\n") + "\n\nThe original text\nsecond line", JSON.stringify(parts.text));
  const FWD_HTML = QUOTE_OPEN + FWD_HEAD.map((l) => l.replace(/</g, "&lt;").replace(/>/g, "&gt;")).join("<br>") + '<br></div><br><br><div>The <b>original</b> text<br>second line <img src="cid:logoF"></div></div>';
  assert.equal(parts.html, "<p>FYI, see below.</p>\n" + FWD_HTML, parts.html);
  assert(mime.includes('filename="terms.pdf"\r\nContent-Transfer-Encoding: base64\r\n\r\n' + b64("TERMS")) && mime.includes('filename="extra.txt"') && mime.includes("Content-ID: <logoF>\r\n") && mime.includes(b64("PNG")), "the original's file, the added one and the inline picture");
  // forward by thread: its last message that is no draft; From is the alias the thread shows; no body: the block alone
  r = await ops.forward({ threadId: "thF" }, "new@example.com", "");
  assert.deepEqual([r.forwarded, r.from, r.subject, r.attachments, r.inline_count], ["mS", "Pat Alias <alias@example.com>", "Fwd: Re: Hello", [], 0]);
  mime = lastRaw("POST");
  parts = partsOf(mime);
  assert(mime.startsWith("From: Pat Alias <alias@example.com>\r\nTo: new@example.com\r\nSubject: Fwd: Re: Hello\r\nIn-Reply-To: <mS@example.com>\r\n") && /Content-Type: multipart\/alternative/.test(mime.split("\r\n")[7] || mime), mime.slice(0, 300));
  assert(parts.text.startsWith("---------- Forwarded message ---------\nFrom: Pat Alias <alias@example.com>\n") && parts.text.endsWith("\n\nMy answer") && parts.html.startsWith(QUOTE_OPEN + "---------- Forwarded message ---------<br>"), parts.text);
  // a later update of a forward draft keeps the forwarded block in both parts
  assert.deepEqual(textQuoteTail("my words\n\n" + FWD_HEAD.join("\n") + "\n\nThe original text"), { head: "my words", tail: FWD_HEAD.join("\n") + "\n\nThe original text" });
  const fwdPayload = { mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64u("FYI\n\n" + FWD_HEAD.join("\n") + "\n\nThe original text") } }, { mimeType: "text/html", body: { data: b64u("<p>FYI</p>\n" + FWD_HTML) } }] };
  assert.deepEqual(keepDraftQuote(fwdPayload, "changed my mind"), { text: "changed my mind\n\n" + FWD_HEAD.join("\n") + "\n\nThe original text", html: "<p>changed my mind</p>\n" + FWD_HTML });
  // update keeps the inline parts and every header it did not write (not the MIME ones, not the ones Gmail stamps)
  await ops.update("drH", "new text");
  mime = lastRaw("PUT");
  assert(mime.startsWith("From: Pat Example <pat@example.com>\r\nTo: Zoe <zoe@example.com>\r\nSubject: With a logo\r\nX-Marker: kept folded value\r\nList-Unsubscribe: <mailto:off@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"mixed-"), mime.slice(0, 300));
  assert(!/^(Date|Message-ID|Received):/mi.test(mime) && (mime.match(/^MIME-Version:/gm) || []).length === 1, "Gmail's own stamps and the old MIME headers are not carried");
  assert(mime.includes('Content-Disposition: inline; filename="sig.png"\r\nContent-ID: <sig1>\r\n') && mime.includes(b64("SIG")) && mime.includes("Content-ID: <sig2>\r\n") && mime.includes(b64("GIF")), "both inline parts ride along (one by its attachment id, one by its own bytes)");
  assert(mime.includes('filename="keep.pdf"') && partsOf(mime).text === "new text");
  await ops.update("drH", "", undefined, undefined, { html: "<p>the <u>new</u> html</p>" });
  parts = partsOf(lastRaw("PUT"));
  assert.deepEqual([parts.text, parts.html], ["the new html", "<p>the <u>new</u> html</p>"]);
  // attach: the draft's text and html as they are, its inline parts, its files, its headers; a file of the same name is replaced
  r = await ops.attach("drH", [file("keep.pdf", "NEWER"), file("more.xlsx", "XLSX")]);
  assert.deepEqual(r, { draftId: "drH", threadId: "thH", attached: ["keep.pdf", "more.xlsx"] });
  const put = calls.filter((c) => c.method === "PUT").pop();
  assert.equal(put.body.message.threadId, "thH");
  mime = b64url(put.body.message.raw);
  parts = partsOf(mime);
  assert.deepEqual([parts.text, parts.html], ["draft text\n\n--\nPat", '<div>draft <i>text</i></div><div><img src="cid:sig1"> Pat <img src="cid:sig2"></div>'], "the body is not rewritten");
  assert(mime.includes("Content-ID: <sig1>\r\n") && mime.includes("X-Marker: kept folded value\r\n") && mime.includes(b64("NEWER")) && !mime.includes(b64("KEEP")) && (mime.match(/filename="keep\.pdf"/g) || []).length === 1 && mime.includes('filename="more.xlsx"'), "inline parts, headers, the new files; the old keep.pdf replaced");
  console.log("cov1 G3: files and html in one call, forward, update and attach keep inline parts and headers, the type table: pass");
}
// swg-tasks cov1 G-fix 6: "." and ".." are no ids - no call is made with one
{
  const before = calls.length;
  for (const run of [() => ops.delete(".."), () => ops.delete("."), () => ops.get(".."), () => ops.update("..", "x"), () => ops.attach("..", []), () => ops.reply("..", "x"),
    () => ops.forward({ messageId: ".." }, "a@x.de", ""), () => ops.forward({ threadId: "." }, "a@x.de", ""), () => ops.delete("")]) {
    await assert.rejects(run, /gmail-drafts: ".*" is not an id/);
  }
  assert.equal(calls.length, before, "nothing was asked of Gmail");
  console.log("ids: a dot segment is no id: pass");
}
assert(!calls.some((c) => c.path.includes("send")), "nothing ever sends");
console.log("no send path: pass");

// MIME (D3, 2026-11-04): multipart/alternative — text/plain format=flowed +
// quoted-printable, a minimal html — UTF-8 survives, empty headers dropped,
// a 10 000-character paragraph has no hard break in either part, "<" is
// escaped in the html, attachments put the alternative inside a mixed part
{
  const long = "y".repeat(10000);
  const mime = b64url(gmailRawMime([["From", ""], ["To", "a@x"], ["Subject", "Grüße"]], `ß€ a <b> & c\n\n${long}\n\n> quoted\nhttps://x.de/p?q=1&r=2.`));
  // (the Subject is an RFC 2047 encoded-word since swg-tasks rev8 B3 — it used to go as raw UTF-8)
  assert(mime.startsWith('To: a@x\r\nSubject: =?UTF-8?B?R3LDvMOfZQ==?=\r\nMIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary="alt-'), mime.slice(0, 160));
  assert(mime.includes('Content-Type: text/plain; charset="UTF-8"; format=flowed; delsp=yes\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n'));
  assert(mime.includes('Content-Type: text/html; charset="UTF-8"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n'));
  assert(mime.split("\r\n").every((l) => l.length <= 76), "every encoded line fits 76 characters");
  const parts = partsOf(mime);
  assert.equal(parts.text, `ß€ a <b> & c\n\n${long}\n\n> quoted\nhttps://x.de/p?q=1&r=2.`, "the text part decodes to the body, the long paragraph on one line");
  assert.equal(parts.html, `<p>ß€ a &lt;b&gt; &amp; c</p>\n<p>${long}</p>\n<p><blockquote>quoted</blockquote><a href="https://x.de/p?q=1&amp;r=2">https://x.de/p?q=1&amp;r=2</a>.</p>`, "the html: escaped, paragraphs, the quote, the link: " + parts.html.slice(0, 120));
  assert.equal(quotedPrintable("a = b\ntrailing \n"), "a =3D b\r\ntrailing=20\r\n", "= and a trailing blank encoded; the hard breaks stay");
  assert.equal(flowedText(" leading\nFrom here\n> q \nplain  "), "  leading\n From here\n> q\nplain", "space-stuffed, trailing blanks gone, quotes kept");
  const mixed = b64url(gmailRawMime([["To", "a@x"]], "body", { attachments: [{ name: "f.txt", mime: "text/plain", bytes: new TextEncoder().encode("hi") }] }));
  assert(/^To: a@x\r\nMIME-Version: 1\.0\r\nContent-Type: multipart\/mixed; boundary="mixed-[a-z0-9]+"\r\n\r\n--mixed-[a-z0-9]+\r\nContent-Type: multipart\/alternative/.test(mixed), "the alternative sits inside the mixed part: " + mixed.slice(0, 200));
  assert(mixed.includes('Content-Disposition: attachment; filename="f.txt"\r\nContent-Transfer-Encoding: base64\r\n\r\naGk=\r\n--mixed-'), mixed);
  assert.equal(mailBodyText({ mimeType: "text/plain", body: { data: Buffer.from("plain ü").toString("base64url") } }), "plain ü");
  assert.deepEqual(mailAttachments({ parts: [{ mimeType: "application/pdf", filename: "a.pdf", body: { attachmentId: "1", size: 2 } }, { mimeType: "image/png", filename: "l.png", headers: hdrs({ "Content-ID": "<l>" }), body: { attachmentId: "2" } }] }),
    [{ id: "1", name: "a.pdf", mime: "application/pdf", size: 2 }]);
  console.log("mime: pass");
}

// Headers (swg-tasks rev8 B3): a non-ASCII Subject is RFC 2047 encoded-words
// — every line within 76 characters, split between characters, decoding
// back to the text; ASCII is untouched; an already-encoded value is not
// encoded twice (update re-emits what it read); a non-ASCII file name is an
// RFC 2231 parameter beside an ASCII stand-in
{
  assert.equal(mimeHeaderEncode("Plain subject, no change"), "Plain subject, no change");
  assert.equal(mimeHeaderEncode("Grüße"), "=?UTF-8?B?R3LDvMOfZQ==?=");
  assert.equal(mimeHeaderDecode("=?UTF-8?B?R3LDvMOfZQ==?="), "Grüße");
  assert.equal(mimeHeaderDecode("=?utf-8?Q?Gr=C3=BC=C3=9Fe_aus?= Berlin"), "Grüße aus Berlin", "Q words too");
  assert.equal(mimeHeaderDecode("=?UTF-8?B?R3LDvA==?=\r\n =?UTF-8?B?w59l?="), "Grüße", "the blank between two words goes");
  assert.equal(mimeHeaderDecode("=?x-nope?B?AAAA?= stays"), "=?x-nope?B?AAAA?= stays", "an unknown charset is left alone");
  assert.equal(mimeHeaderEncode("=?UTF-8?B?R3LDvMOfZQ==?="), "=?UTF-8?B?R3LDvMOfZQ==?=", "not encoded twice");
  const long = "Übergabe — Vertragsentwurf für das Büro in Köln, 日本語のテキスト 🎉 und noch ein langer Schluss";
  const encd = mimeHeaderEncode(long);
  assert(encd.split("\r\n ").length > 2 && encd.split("\r\n ").every((w) => /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/.test(w) && w.length <= 75), "folded encoded-words of at most 75: " + encd);
  assert.equal(mimeHeaderDecode(encd), long, "it decodes back, no character split across words");
  const mime = b64url(gmailRawMime([["To", "a@x"], ["Subject", long]], "x"));
  assert(mime.split("\r\n").every((l) => l.length <= 76 && /^[\x00-\x7f]*$/.test(l)), "the head is ASCII, every line within 76");
  assert.equal(mimeHeaderDecode(mime.slice(mime.indexOf("Subject: ") + 9, mime.indexOf("\r\nMIME-Version"))), long);
  // update: the Subject the draft holds (encoded or not) goes out encoded once
  const upCalls = [];
  const upApi = async (path, opts = {}) => {
    upCalls.push({ path, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
    if (path === "drafts/dU?format=full") return { id: "dU", message: { id: "mU", threadId: "tU", payload: { mimeType: "text/plain", body: { data: b64u("old") },
      headers: hdrs({ To: "a@x", Subject: upApi.subject }) } } };
    return { id: "dU", message: { threadId: "tU" } };
  };
  for (const held of ["Re: Grüße", "=?UTF-8?B?" + Buffer.from("Re: Grüße").toString("base64") + "?="]) {
    upApi.subject = held;
    await createDraftOps(upApi).update("dU", "new");
    const m2 = b64url(upCalls.filter((c) => c.method === "PUT").pop().body.message.raw);
    assert(m2.includes("Subject: =?UTF-8?B?" + Buffer.from("Re: Grüße").toString("base64") + "?=\r\n"), "update re-emits " + held + ": " + m2.slice(0, 120));
  }
  await createDraftOps(upApi).update("dU", "new", "", "Ein neuer Betreff: Übersicht");
  assert.equal(mimeHeaderDecode(/Subject: (.*)\r\n/.exec(b64url(upCalls.filter((c) => c.method === "PUT").pop().body.message.raw))[1]), "Ein neuer Betreff: Übersicht");
  // file names
  const att = b64url(gmailRawMime([["To", "a@x"]], "body", { attachments: [
    { name: "Übersicht 2026.pdf", mime: "application/pdf", bytes: new TextEncoder().encode("hi") },
    { name: 'a "quoted" name.txt', mime: "text/plain", bytes: new TextEncoder().encode("hi") }] }));
  assert(att.includes('Content-Type: application/pdf; name="_bersicht 2026.pdf";\r\n name*=UTF-8\'\'%C3%9Cbersicht%202026.pdf\r\n'
    + 'Content-Disposition: attachment; filename="_bersicht 2026.pdf";\r\n filename*=UTF-8\'\'%C3%9Cbersicht%202026.pdf\r\n'), "an RFC 2231 name beside the ASCII stand-in: " + att.slice(att.indexOf("application/pdf") - 20, att.indexOf("application/pdf") + 260));
  assert(att.includes('Content-Disposition: attachment; filename="a \\"quoted\\" name.txt"\r\n'), "quotes in an ASCII name are escaped");
  assert(att.split("\r\n").every((l) => /^[\x00-\x7f]*$/.test(l)), "no raw non-ASCII byte in any header");
  console.log("headers: subject encoded-words, file names: pass");
}

// Address headers (swg-tasks rev9 B2): in To / Cc / Bcc / From / Reply-To a
// non-ASCII display name is RFC 2047 encoded-words, mailbox by mailbox — the
// <addr> never, an ASCII mailbox byte for byte, a quoted name with a comma
// one mailbox; what a draft holds encoded goes out again as it is; list and
// get show the names decoded
{
  const ew = (t) => "=?UTF-8?B?" + Buffer.from(t).toString("base64") + "?=";
  // ASCII: byte for byte, whatever it holds
  for (const plain of ["Counter Party <cp@x.de>", "a@x", "a@x, b@y", '"Party, Counter" <cp@x.de>,  Second <s@x.de>', "", ew("Jörg") + " <j@x.de>"]) {
    assert.equal(mimeAddressEncode(plain), plain, "unchanged: " + plain);
  }
  // the spec's case: the quoted non-ASCII name is encoded without its quotes, the ASCII mailbox is untouched
  assert.equal(mimeAddressEncode('"Jörg Müller" <j@x.de>, Ana <a@x.de>'), ew("Jörg Müller") + " <j@x.de>, Ana <a@x.de>");
  assert.equal(mimeAddressEncode("Jörg Müller <j@x.de>"), ew("Jörg Müller") + " <j@x.de>", "an unquoted name");
  assert.equal(mimeAddressEncode('Ana <a@x.de>, "Müller, Jörg" <j@x.de>,Zoë<z@x.de>'), "Ana <a@x.de>, " + ew("Müller, Jörg") + " <j@x.de>," + ew("Zoë") + " <z@x.de>", "a comma inside quotes does not split; a missing blank before < is added");
  assert.equal(mimeAddressEncode('"Jörg \\"the\\" Müller" <j@x.de>'), ew('Jörg "the" Müller') + " <j@x.de>", "escaped quotes inside the name");
  assert.equal(mimeAddressEncode("jörg@x.de, Ana <a@x.de>"), "jörg@x.de, Ana <a@x.de>", "a bare address is never encoded");
  assert.equal(mimeAddressEncode("Ana <ana@köln.example>"), "Ana <ana@köln.example>", "nor is the address in angle brackets");
  assert.equal(mimeAddressEncode("Jörg <j@köln.example>"), ew("Jörg") + " <j@köln.example>", "the name is, the address beside it is not");
  assert.equal(mimeAddressEncode(ew("Jörg") + " Müller <j@x.de>"), ew("Jörg Müller") + " <j@x.de>", "a half-encoded name is decoded first, encoded once");
  const longName = "Übergabe — Vertragsentwurf für das Büro in Köln, 日本語のテキスト und noch ein langer Schluss";
  const longEnc = mimeAddressEncode(`"${longName}" <l@x.de>`);
  assert(longEnc.endsWith("?= <l@x.de>") && longEnc.split("\r\n ").length > 2 && longEnc.split("\r\n ").every((w) => /^[\x21-\x7e ]+$/.test(w) && w.length <= 76), "a long name folds between encoded-words: " + longEnc);
  assert.equal(mimeHeaderDecode(longEnc.slice(0, longEnc.lastIndexOf(" <"))), longName);
  // back for display
  assert.equal(mimeAddressDecode(ew("Jörg Müller") + " <j@x.de>, Ana <a@x.de>"), "Jörg Müller <j@x.de>, Ana <a@x.de>");
  assert.equal(mimeAddressDecode(ew("Müller, Jörg") + " <j@x.de>"), '"Müller, Jörg" <j@x.de>', "a decoded name with a comma is quoted again");
  assert.equal(mimeAddressDecode('"' + ew("Jörg") + '" <j@x.de>'), "Jörg <j@x.de>", "an encoded-word some senders put in quotes");
  assert.equal(mimeAddressDecode('"Party, Counter" <cp@x.de>'), '"Party, Counter" <cp@x.de>', "nothing encoded: as it is");
  for (const v of ['"Jörg Müller" <j@x.de>, Ana <a@x.de>', '"Müller, Jörg" <j@x.de>', "Zoë <z@x.de>, b@y"]) {
    assert.equal(mimeAddressEncode(mimeAddressDecode(mimeAddressEncode(v))), mimeAddressEncode(v), "shown, handed back, the same on the wire: " + v);
  }
  // the message: every address header, and only those
  const mime = b64url(gmailRawMime([["From", "Jörg Müller <me@x.de>"], ["To", '"Jörg Müller" <j@x.de>, Ana <a@x.de>'], ["Cc", "Zoë <z@x.de>"], ["Bcc", "René <r@x.de>"],
    ["Reply-To", "Büro <b@x.de>"], ["Subject", "plain"], ["References", "<id@x>"]], "x"));
  assert(mime.startsWith(`From: ${ew("Jörg Müller")} <me@x.de>\r\nTo: ${ew("Jörg Müller")} <j@x.de>, Ana <a@x.de>\r\nCc: ${ew("Zoë")} <z@x.de>\r\nBcc: ${ew("René")} <r@x.de>\r\nReply-To: ${ew("Büro")} <b@x.de>\r\nSubject: plain\r\nReferences: <id@x>\r\nMIME-Version: 1.0\r\n`), mime.slice(0, 400));
  assert(mime.slice(0, mime.indexOf("MIME-Version")).split("\r\n").every((l) => /^[\x00-\x7f]*$/.test(l)), "no raw non-ASCII byte in the head");
  assert(b64url(gmailRawMime([["To", "Counter Party <cp@x.de>"], ["Subject", "s"]], "x")).startsWith("To: Counter Party <cp@x.de>\r\nSubject: s\r\n"), "an ASCII To is the bytes it always was");
  // the ops: compose encodes; update re-emits what the draft holds, encoded once; list and get show the names
  const adCalls = [];
  const held = { From: ew("Jörg Müller") + " <me@x.de>", To: ew("Müller, Jörg") + " <j@x.de>, Ana <a@x.de>", Cc: ew("Zoë") + " <z@x.de>", Subject: "s" };
  const adApi = async (path, opts = {}) => {
    adCalls.push({ path, method: opts.method || "GET", body: opts.body ? JSON.parse(opts.body) : null });
    if (path === "drafts/dA?format=full") return { id: "dA", message: { id: "mA", threadId: "tA", payload: { mimeType: "text/plain", body: { data: b64u("old") }, headers: hdrs(held) } } };
    if (path.startsWith("drafts?")) return { drafts: [{ id: "dA" }] };
    return { id: "dA", message: { threadId: "tA" } };
  };
  const adOps = createDraftOps(adApi);
  const cr = await adOps.compose('"Jörg Müller" <j@x.de>, Ana <a@x.de>', "Hallo", "x", { cc: "Zoë <z@x.de>" });
  assert.equal(cr.to, '"Jörg Müller" <j@x.de>, Ana <a@x.de>', "the answer names the recipients as they were given");
  assert(b64url(adCalls.filter((c) => c.method === "POST").pop().body.message.raw).startsWith(`To: ${ew("Jörg Müller")} <j@x.de>, Ana <a@x.de>\r\nCc: ${ew("Zoë")} <z@x.de>\r\nSubject: Hallo\r\n`), "compose encodes the names");
  await adOps.update("dA", "new");
  const upRaw = b64url(adCalls.filter((c) => c.method === "PUT").pop().body.message.raw);
  assert(upRaw.startsWith(`From: ${held.From}\r\nTo: ${held.To}\r\nCc: ${held.Cc}\r\nSubject: s\r\n`), "update re-emits the held headers, not encoded twice: " + upRaw.slice(0, 300));
  const got = await adOps.get("dA");
  assert.deepEqual([got.from, got.to, got.cc], ["Jörg Müller <me@x.de>", '"Müller, Jörg" <j@x.de>, Ana <a@x.de>', "Zoë <z@x.de>"], "get shows the names: " + JSON.stringify([got.from, got.to, got.cc]));
  const li = (await adOps.list()).drafts[0];
  assert.deepEqual([li.from, li.to, li.cc], [got.from, got.to, got.cc], "list too");
  await adOps.update("dA", "new", got.to);
  assert(b64url(adCalls.filter((c) => c.method === "PUT").pop().body.message.raw).includes(`\r\nTo: ${held.To}\r\n`), "the shown To handed back is the same header again");
  assert(!adCalls.some((c) => /send/i.test(c.path)), "nothing sends");
  console.log("headers: address display names encoded, addresses never: pass");
}

// REST adapter: bearer token, 204 empty body tolerated, non-2xx throws
{
  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, init });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/boom")) return new Response("nope", { status: 403 });
    return Response.json({ ok: 1 });
  };
  const rest = gmailRestApi(async () => "TOK", { fetch: fakeFetch });
  assert.deepEqual(await rest("drafts/x", { method: "DELETE" }), {});
  assert.deepEqual(await rest("drafts"), { ok: 1 });
  assert.equal(seen[0].url, "https://gmail.googleapis.com/gmail/v1/users/me/drafts/x");
  assert.equal(seen[0].init.headers.Authorization, "Bearer TOK");
  await assert.rejects(() => rest("boom"), /gmail boom 403: nope/);
  assert(!seen.some((s) => s.url.includes("/send")), "adapter never sends");
  console.log("rest adapter: pass");
}

console.log("ALL PASS");
