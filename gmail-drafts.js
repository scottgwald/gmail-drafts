// gmail-drafts — the Gmail DRAFT lifecycle over plain REST, runtime-neutral.
//
// One source for two runtimes (a Cloudflare Worker and a Bun MCP server):
// only fetch-era globals are used (TextEncoder/TextDecoder, btoa/atob), and
// every Gmail call goes through an injected `api(path, opts)`.
//
// Draft-only BY CONSTRUCTION: no function here builds a URL containing
// "send"; the test walks the whole lifecycle and asserts that. Keep it so.

// ── MIME ───────────────────────────────────────────────────────────────────

const bytesToB64 = (bytes) => {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64url = (s) => s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64urlToBytes = (s) => {
  const b = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const boundary = (tag) => `${tag}-${(globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
  ? globalThis.crypto.randomUUID() : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 16)}`;

// Quoted-printable (RFC 2045 §6.7) over UTF-8: "=", non-printables and a
// line's trailing blank are =XX; encoded lines stay under 76 characters by
// soft breaks ("=" + CRLF), which a decoder removes — the text's own line
// breaks are the only hard ones. A 10 000-character paragraph decodes back
// to one line.
export function quotedPrintable(text) {
  const bytes = new TextEncoder().encode(String(text).replace(/\r\n?/g, "\n"));
  const hex = (b) => "=" + b.toString(16).toUpperCase().padStart(2, "0");
  const out = [];
  let line = "";
  const push = (tok) => {
    if (line.length + tok.length > 73) {
      if (/[ \t]$/.test(line)) line = line.slice(0, -1) + hex(line.charCodeAt(line.length - 1));
      out.push(line + "=");
      line = "";
    }
    line += tok;
  };
  const endLine = () => {
    if (/[ \t]$/.test(line)) line = line.slice(0, -1) + hex(line.charCodeAt(line.length - 1));
    out.push(line);
    line = "";
  };
  for (const b of bytes) {
    if (b === 0x0a) { endLine(); continue; }
    if ((b >= 33 && b <= 126 && b !== 61) || b === 32 || b === 9) push(String.fromCharCode(b));
    else push(hex(b));
  }
  endLine();
  return out.join("\r\n");
}

// The text/plain part's text under format=flowed (RFC 3676): trailing
// blanks go (a trailing blank would read as a soft break), a line that
// starts with a blank or "From " is space-stuffed; a line starting with ">"
// is a quote, which is what it means.
export function flowedText(text) {
  return String(text).replace(/\r\n?/g, "\n").split("\n")
    .map((l) => l.replace(/[ \t]+$/, ""))
    .map((l) => (/^( |From )/.test(l) ? " " + l : l))
    .join("\n");
}

// The smallest honest html of a plain-text body: paragraphs (blank-line
// separated) → <p>, single newlines → <br>, URLs → <a>, "> " quote lines →
// <blockquote>; nothing else, no CSS. Escaped first.
export function htmlOfText(text) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const link = (s) => s.replace(/https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]]/g, (m) => `<a href="${m}">${m}</a>`);
  return String(text).replace(/\r\n?/g, "\n").trim().split(/\n{2,}/).map((p) => {
    const parts = [];
    let quote = null;
    for (const l of p.split("\n")) {
      const q = l.match(/^>\s?(.*)$/);
      if (q) { (quote || (quote = [])).push(link(esc(q[1]))); continue; }
      if (quote) { parts.push(`<blockquote>${quote.join("<br>")}</blockquote>`); quote = null; }
      parts.push(link(esc(l)));
    }
    if (quote) parts.push(`<blockquote>${quote.join("<br>")}</blockquote>`);
    return "<p>" + parts.map((x, i) => (i && !x.startsWith("<blockquote>") && !parts[i - 1].startsWith("<blockquote>") ? "<br>" : "") + x).join("") + "</p>";
  }).join("\n");
}

// A header value for the wire (RFC 2047): ASCII goes as it is; anything else
// as UTF-8 "B" encoded-words of at most 75 characters each, split between
// characters and folded (CRLF + blank), so "Grüße" reads the same in every
// client instead of arriving as raw bytes a reader has to guess the charset
// of. A value that already holds encoded-words is decoded first, so a header
// read back from a draft and written again is not encoded twice.
export function mimeHeaderEncode(value) {
  const v = mimeHeaderDecode(String(value == null ? "" : value)).replace(/[\r\n]+/g, " ");
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  const te = new TextEncoder();
  const words = [];
  let chunk = [];
  for (const ch of v) {
    const b = te.encode(ch);
    if (chunk.length + b.length > 39) { words.push(chunk); chunk = []; } // 39 bytes: a 64-character word, so "Subject: " + word stays within 76
    chunk.push(...b);
  }
  if (chunk.length) words.push(chunk);
  return words.map((w) => `=?UTF-8?B?${bytesToB64(Uint8Array.from(w))}?=`).join("\r\n ");
}
// The reverse: encoded-words ("B" and "Q", any charset the runtime decodes)
// back to text; blanks between two adjacent encoded-words go, as the RFC
// says. A word that cannot be decoded stays as it is.
export function mimeHeaderDecode(value) {
  const s = String(value == null ? "" : value);
  if (!s.includes("=?")) return s;
  const word = /=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g;
  return s.replace(/(\?=)\s+(?==\?[^?\s]+\?[bBqQ]\?)/g, "$1").replace(word, (m, charset, enc, text) => {
    try {
      const bytes = /b/i.test(enc) ? b64urlToBytes(text)
        : Uint8Array.from(text.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))), (c) => c.charCodeAt(0));
      return new TextDecoder(charset.split("*")[0].toLowerCase(), { fatal: true }).decode(bytes);
    } catch {
      return m;
    }
  });
}
// An address header (To, Cc, Bcc, From, Reply-To) cut into its mailboxes at
// the commas that stand outside a quoted string, an <angle address> and a
// (comment), so "Müller, Jörg" <j@x.de> is one mailbox.
function splitMailboxes(v) {
  const out = [];
  let cur = "", quoted = false, angle = 0, paren = 0;
  for (let i = 0; i < v.length; i++) {
    const ch = v[i];
    if (quoted) {
      cur += ch;
      if (ch === "\\" && i + 1 < v.length) cur += v[++i];
      else if (ch === '"') quoted = false;
      continue;
    }
    if (ch === '"' && !paren) quoted = true;
    else if (ch === "(") paren++;
    else if (ch === ")" && paren) paren--;
    else if (ch === "<" && !paren) angle++;
    else if (ch === ">" && angle && !paren) angle--;
    else if (ch === "," && !angle && !paren) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}
// One mailbox as [blanks before, display-name phrase, " <addr>" with its
// blanks], or null when it does not end in an <angle address>.
const mailboxParts = (piece) => piece.match(/^(\s*)([\s\S]*?)(\s*<[^<>]*>\s*)$/);
// A display-name phrase without its quotes: "a \"b\" c" → a "b" c.
const unquotePhrase = (p) => p.trim().replace(/"((?:[^"\\]|\\.)*)"/g, (m, inner) => inner.replace(/\\(.)/g, "$1"));
// An address header for the wire (swg-tasks rev9 B2): in each mailbox only
// the display name is encoded, as RFC 2047 encoded-words, and only when it
// is not ASCII — never the <addr>, and an encoded-word never stands inside
// quotes, so the name loses them. A header that is all ASCII goes out byte
// for byte as it came (an already encoded one among them, so nothing is
// encoded twice); so does an ASCII mailbox beside a non-ASCII one, and a
// bare address without a name.
export function mimeAddressEncode(value) {
  const raw = String(value == null ? "" : value);
  if (/^[\x00-\x7f]*$/.test(raw)) return raw;
  return splitMailboxes(raw.replace(/[\r\n]+/g, " ")).map((piece) => {
    const m = mailboxParts(piece);
    if (!m || /^[\x00-\x7f]*$/.test(m[2])) return piece;
    return m[1] + mimeHeaderEncode(unquotePhrase(m[2])) + (/^\s/.test(m[3]) ? m[3] : " " + m[3]);
  }).join(",");
}
// The reverse, for showing a draft's address headers: an encoded display
// name back to text — in quotes again when it holds a character that would
// change the header's meaning (a comma, a quote, a bracket …), so what is
// shown can be handed back as a recipient. Everything else as it is.
export function mimeAddressDecode(value) {
  const s = String(value == null ? "" : value);
  if (!s.includes("=?")) return s;
  return splitMailboxes(s).map((piece) => {
    const m = mailboxParts(piece);
    if (!m || !m[2].includes("=?")) return piece;
    const name = mimeHeaderDecode(unquotePhrase(m[2]));
    if (name === m[2].trim()) return piece;
    return m[1] + (/[()<>[\]:;@\\,."]/.test(name) ? `"${name.replace(/[\\"]/g, "\\$&")}"` : name) + m[3];
  }).join(",");
}
// An attachment's name as MIME parameters: ASCII in a quoted string; else an
// ASCII stand-in plus the real name as an RFC 2231 extended parameter
// (name*=UTF-8''percent-encoded), which is what clients read first.
function mimeNameParam(key, name) {
  const n = String(name == null ? "" : name).replace(/[\r\n]+/g, " ");
  const quoted = (t) => `${key}="${t.replace(/[\\"]/g, "\\$&")}"`;
  if (/^[\x20-\x7e]*$/.test(n)) return quoted(n);
  const pct = Array.from(new TextEncoder().encode(n), (b) =>
    ((b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b === 45 || b === 46 || b === 95 ? String.fromCharCode(b) : "%" + b.toString(16).toUpperCase().padStart(2, "0"))).join("");
  return `${quoted(n.replace(/[^\x20-\x7e]/g, "_"))};\r\n ${key}*=UTF-8''${pct}`;
}

// RFC 2822 message → base64url (RFC 4648 §5, no padding), the `raw` Gmail
// wants. Headers with an empty value are dropped entirely (an empty `From:`
// would override the account's send-as). The body goes as
// multipart/alternative — text/plain (format=flowed, quoted-printable) plus
// the html of htmlOfText — so Gmail's web view wraps it like any mail
// instead of showing a text/plain-only draft at a fixed width (D3,
// 2026-11-04); with opts.attachments ([{name, mime, bytes}]) the
// alternative sits inside a multipart/mixed with the files. UTF-8 is
// encoded before base64 — btoa on a raw JS string mangles non-ASCII. A
// non-ASCII Subject goes as RFC 2047 encoded-words and a non-ASCII file
// name as an RFC 2231 parameter (mimeHeaderEncode, mimeNameParam); in an
// address header a non-ASCII display name is encoded, the address never
// (mimeAddressEncode).
// opts.html (swg-tasks rev10 B3): the html part as the caller built it — a
// reply's new text plus the quoted message in Gmail's own wrapper — instead
// of the html derived from bodyText. A References chain is folded between
// its ids (CRLF + blank) once the line passes 78 characters.
// opts.inline (swg-tasks cov1 G3): [{name, mime, bytes, cid}] — the pictures
// the html shows by cid: (a signature logo, a pasted picture). They ride in a
// multipart/related around the alternative, each with its Content-ID; with
// attachments the related part sits inside the mixed one.
const ADDRESS_HEADER_RE = /^(from|to|cc|bcc|reply-to|sender)$/i;
const foldIds = (key, value) => {
  const ids = String(value).replace(/[\r\n]+/g, " ").trim().split(/\s+/);
  let line = `${key}:`, out = "";
  for (const id of ids) {
    if (line.length + 1 + id.length > 78 && line !== `${key}:`) { out += line + "\r\n"; line = " " + id; } else line += " " + id;
  }
  return (out + line).slice(key.length + 2);
};
export function gmailRawMime(headers, bodyText, opts = {}) {
  const lines = [];
  for (const [k, v] of headers) {
    if (v) lines.push(`${k}: ${/^subject$/i.test(k) ? mimeHeaderEncode(v) : ADDRESS_HEADER_RE.test(k) ? mimeAddressEncode(v) : /^references$/i.test(k) ? foldIds(k, v) : v}`);
  }
  lines.push("MIME-Version: 1.0");
  const alt = boundary("alt");
  const altPart = [
    `Content-Type: multipart/alternative; boundary="${alt}"`, "",
    `--${alt}`, 'Content-Type: text/plain; charset="UTF-8"; format=flowed; delsp=yes', "Content-Transfer-Encoding: quoted-printable", "",
    quotedPrintable(flowedText(bodyText)),
    `--${alt}`, 'Content-Type: text/html; charset="UTF-8"', "Content-Transfer-Encoding: quoted-printable", "",
    quotedPrintable(typeof opts.html === "string" && opts.html ? opts.html : htmlOfText(bodyText)),
    `--${alt}--`,
  ];
  const files = Array.isArray(opts.attachments) ? opts.attachments : [];
  const inline = Array.isArray(opts.inline) ? opts.inline : [];
  let bodyPart = altPart;
  if (inline.length) {
    const rel = boundary("rel");
    bodyPart = [`Content-Type: multipart/related; boundary="${rel}"`, "", `--${rel}`, ...altPart];
    for (const f of inline) {
      const cid = String(f.cid || "").replace(/^<|>$/g, "").replace(/[\r\n]+/g, "");
      bodyPart.push(`--${rel}`, `Content-Type: ${f.mime || "application/octet-stream"}; ${mimeNameParam("name", f.name || "inline")}`,
        `Content-Disposition: inline; ${mimeNameParam("filename", f.name || "inline")}`, ...(cid ? [`Content-ID: <${cid}>`, `X-Attachment-Id: ${cid}`] : []),
        "Content-Transfer-Encoding: base64", "", bytesToB64(f.bytes));
    }
    bodyPart.push(`--${rel}--`);
  }
  if (!files.length) {
    lines.push(...bodyPart);
  } else {
    const mixed = boundary("mixed");
    lines.push(`Content-Type: multipart/mixed; boundary="${mixed}"`, "", `--${mixed}`, ...bodyPart);
    for (const f of files) {
      lines.push(`--${mixed}`, `Content-Type: ${f.mime || "application/octet-stream"}; ${mimeNameParam("name", f.name)}`,
        `Content-Disposition: attachment; ${mimeNameParam("filename", f.name)}`, "Content-Transfer-Encoding: base64", "", bytesToB64(f.bytes));
    }
    lines.push(`--${mixed}--`);
  }
  lines.push("");
  return b64url(bytesToB64(new TextEncoder().encode(lines.join("\r\n"))));
}

// ── Message helpers ────────────────────────────────────────────────────────

export const mailHeader = (msg, name) =>
  ((msg?.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase()) || {}).value || "";

const MAIL_ENTITIES = {
  nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'",
  szlig: "ß", auml: "ä", ouml: "ö", uuml: "ü", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç",
  euro: "€", pound: "£", copy: "©", reg: "®", trade: "™", deg: "°", sect: "§", middot: "·", bull: "•",
  mdash: "—", ndash: "–", rsquo: "'", lsquo: "'", rdquo: "”", ldquo: "“", hellip: "…", laquo: "«", raquo: "»",
};

export function mailPartText(payload, want) {
  if (!payload) return "";
  if (payload.mimeType === want && payload.body?.data) {
    try {
      return new TextDecoder().decode(b64urlToBytes(payload.body.data));
    } catch {
      return "";
    }
  }
  for (const p of payload.parts || []) {
    const t = mailPartText(p, want);
    if (t) return t;
  }
  return "";
}

export function mailHtmlToText(html) {
  const s = html
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(?:br|hr)\b[^>]*>|<\/(?:p|div|tr|li|h[1-6]|table|blockquote)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return " "; } })
    .replace(/&#(\d+);/g, (_, n) => { try { return String.fromCodePoint(+n); } catch { return " "; } })
    .replace(/&([a-z]+[0-9]*);/gi, (m, k) => MAIL_ENTITIES[k.toLowerCase()] ?? m)
    .replace(/&amp;/gi, "&");
  return s.replace(/[ \t​‌͏]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

// Plain text of a message: the text/plain part, else text/html stripped.
export function mailBodyText(payload) {
  const plain = mailPartText(payload, "text/plain");
  if (plain) return plain;
  const html = mailPartText(payload, "text/html");
  return html ? mailHtmlToText(html) : "";
}

// The real attachments of a message: parts with a file name and an
// attachment id, inline ones (a Content-ID, an inline disposition) left out.
// opts.inline (swg-tasks cov1 G2): the inline ones are listed too, marked
// inline: true — a picture inside the body can be asked for like a file.
export function mailAttachments(payload, opts = {}) {
  const out = [];
  const walk = (p) => {
    if (!p) return;
    const hdr = (n) => ((p.headers || []).find((h) => h.name.toLowerCase() === n.toLowerCase()) || {}).value || "";
    const inline = /^inline/i.test(hdr("Content-Disposition")) || !!hdr("Content-ID");
    if (p.body && p.body.attachmentId && (p.filename || (inline && opts.inline))) {
      if (!inline) out.push({ id: p.body.attachmentId, name: p.filename, mime: p.mimeType || "application/octet-stream", size: p.body.size || 0 });
      else if (opts.inline) out.push({ id: p.body.attachmentId, name: p.filename || "", mime: p.mimeType || "application/octet-stream", size: p.body.size || 0, inline: true });
    }
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}

// A file's type by its name (swg-tasks cov1 G3) — what a draft says about a
// file it carries; a name it does not know is application/octet-stream.
const MIME_BY_EXT = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", heic: "image/heic",
  md: "text/markdown", txt: "text/plain", csv: "text/csv", json: "application/json", html: "text/html", htm: "text/html", ics: "text/calendar", eml: "message/rfc822",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", zip: "application/zip",
  m4a: "audio/mp4", webm: "audio/webm", mp3: "audio/mpeg", wav: "audio/wav", mp4: "video/mp4",
};
export function mimeOfName(name) {
  const ext = (String(name == null ? "" : name).match(/\.([A-Za-z0-9]+)$/) || [])[1];
  return (ext && MIME_BY_EXT[ext.toLowerCase()]) || "application/octet-stream";
}

// The inline parts of a message — a signature logo, a pasted picture: a
// Content-ID or an inline disposition on a part that is a file, not the text.
export function mailInlineCount(payload) {
  let n = 0;
  const walk = (p) => {
    if (!p) return;
    const hdr = (k) => ((p.headers || []).find((h) => h.name.toLowerCase() === k.toLowerCase()) || {}).value || "";
    const file = !!p.filename || !!(p.body && p.body.attachmentId) || !/^(text|multipart)\//i.test(p.mimeType || "text/plain");
    if (file && (/^inline/i.test(hdr("Content-Disposition")) || !!hdr("Content-ID"))) n++;
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return n;
}
// The inline parts themselves (swg-tasks cov1 G3), as a rebuilt draft needs
// them: {id (the attachment id, when the bytes are not in the part), data
// (the bytes as base64url, when they are), name, mime, cid}.
export function mailInlineParts(payload) {
  const out = [];
  const walk = (p) => {
    if (!p) return;
    const hdr = (k) => ((p.headers || []).find((h) => h.name.toLowerCase() === k.toLowerCase()) || {}).value || "";
    const file = !!p.filename || !!(p.body && p.body.attachmentId) || !/^(text|multipart)\//i.test(p.mimeType || "text/plain");
    const cid = hdr("Content-ID");
    if (file && (/^inline/i.test(hdr("Content-Disposition")) || !!cid) && p.body && (p.body.attachmentId || p.body.data)) {
      out.push({ id: p.body.attachmentId || null, data: p.body.attachmentId ? null : p.body.data, name: p.filename || "", mime: p.mimeType || "application/octet-stream", cid: cid.replace(/^<|>$/g, "") });
    }
    (p.parts || []).forEach(walk);
  };
  walk(payload);
  return out;
}
// The headers a rebuilt draft carries over beside the ones it writes itself
// (swg-tasks cov1 G3): every header of the draft except those in `written`
// (lower case), the MIME ones (the message is built anew) and the ones
// Gmail stamps on every save (Message-ID, Date, Received and its like).
const HEADER_NOT_KEPT_RE = /^(mime-version|content-[a-z-]+|message-id|date|received|x-received|return-path|delivered-to|x-gm-[a-z-]+|x-google-[a-z-]+)$/i;
export function mailOtherHeaders(payload, written) {
  const skip = new Set(written.map((k) => String(k).toLowerCase()));
  return ((payload && payload.headers) || [])
    .filter((h) => h && h.name && h.value && !skip.has(h.name.toLowerCase()) && !HEADER_NOT_KEPT_RE.test(h.name) && /^[\x21-\x39\x3b-\x7e]+$/.test(h.name))
    .map((h) => [h.name, String(h.value).replace(/\r?\n[ \t]*/g, " ").replace(/[\r\n]+/g, " ")]);
}
const hasHtmlPart = (p) => !!p && (p.mimeType === "text/html" || (p.parts || []).some(hasHtmlPart));
// internalDate (ms since the epoch, as a string): when Gmail last saved the draft
const savedAt = (m) => { const n = Number(m && m.internalDate); return n > 0 ? new Date(n).toISOString() : ""; };

// The draft's own fields beyond from/to/subject (D4 c, 2026-11-04).
const draftFields = (m) => ({
  cc: mimeAddressDecode(mailHeader(m, "Cc")), bcc: mimeAddressDecode(mailHeader(m, "Bcc")), reply_to: mimeAddressDecode(mailHeader(m, "Reply-To")),
  date: mailHeader(m, "Date"), in_reply_to: mailHeader(m, "In-Reply-To"),
  attachments: mailAttachments(m.payload),
});

// ── The quoted message (swg-tasks rev10 B3) ────────────────────────────────

// A foreign message's html, made fit to stand inside a draft: nothing
// active survives. <script>, <style>, <iframe>, <object>, <form> go with
// their content (an unclosed one takes the rest with it; an unclosed <form>,
// <head> or <title> only its tag), <embed> goes; every on*= attribute goes; an attribute whose
// value is a javascript: (or vbscript:) url goes, however it is spelt
// (entities, blanks, case), and a style that holds one; comments, the
// doctype and processing instructions go. The document shell is unwrapped —
// <head> and <title> with their content, the <html>, <body>, <meta>, <link>
// and <base> tags — because the result is put inside a <blockquote>. Every
// other tag is written again from its parsed attributes (so what was
// checked is what a browser reads); text is kept as it is, a "<" that opens
// no tag becomes &lt;. cid: images stay as they are. The result is cut at
// `max` characters (200 KB by default), between tags or inside text, with a
// visible "[…]" after the cut.
export const QUOTE_HTML_MAX = 200 * 1024;
const QUOTE_DROP_CONTENT = new Set(["script", "style", "iframe", "object", "form", "head", "title"]);
const QUOTE_DROP_TAG = new Set(["embed", "html", "body", "meta", "link", "base"]);
const QUOTE_DROP_REST = new Set(["script", "style", "iframe", "object"]); // unclosed: the rest of the html is theirs
const attrValueNorm = (v) => String(v)
  .replace(/&#x([0-9a-f]+);?/gi, (m, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ""; } })
  .replace(/&#(\d+);?/g, (m, d) => { try { return String.fromCodePoint(+d); } catch { return ""; } })
  .replace(/&(colon|tab|newline|amp|lpar);?/gi, (m, k) => ({ colon: ":", tab: "", newline: "", amp: "&", lpar: "(" })[k.toLowerCase()])
  .replace(/[\u0000- \u007f-\u009f​-‍﻿]+/g, "").toLowerCase();
function quoteAttrOk(name, value) {
  if (/^on/.test(name)) return false;
  if (value == null) return true;
  const v = attrValueNorm(value);
  if (/^(javascript|vbscript):/.test(v)) return false;
  if (name === "style" && /(javascript|vbscript):|expression\(/.test(v)) return false;
  return true;
}
export function cleanQuotedHtml(html, max = QUOTE_HTML_MAX) {
  const src = String(html == null ? "" : html);
  const n = src.length;
  let out = "", i = 0, cut = false;
  const text = (t) => {
    if (out.length + t.length <= max) { out += t; return; }
    out += t.slice(0, Math.max(0, max - out.length)).replace(/&[#\w]{0,12}$/, "");
    cut = true;
  };
  const tag = (t) => { if (out.length + t.length <= max) out += t; else cut = true; };
  const open = /<(\/?)([a-zA-Z][^\s/>]*)/y;
  const noEnd = new Set();
  while (i < n && !cut) {
    const lt = src.indexOf("<", i);
    if (lt === -1) { text(src.slice(i)); break; }
    if (lt > i) { text(src.slice(i, lt)); if (cut) break; }
    i = lt;
    if (src.startsWith("<!--", i)) { const e = src.indexOf("-->", i + 4); i = e === -1 ? n : e + 3; continue; }
    if (src[i + 1] === "!" || src[i + 1] === "?") { const e = src.indexOf(">", i); i = e === -1 ? n : e + 1; continue; }
    open.lastIndex = i;
    const m = open.exec(src);
    if (!m) { text("&lt;"); i++; continue; }
    const closing = m[1] === "/", name = m[2].toLowerCase();
    // the attributes, as a browser reads them: quoted values may hold ">"
    let j = i + m[0].length, selfClose = false, whole = true;
    const attrs = [];
    for (;;) {
      while (j < n && /[\s/]/.test(src[j])) { selfClose = src[j] === "/"; j++; }
      if (j >= n) { whole = false; break; }
      if (src[j] === ">") { j++; break; }
      selfClose = false;
      const a0 = j;
      j++;
      while (j < n && !/[\s/>=]/.test(src[j])) j++;
      const an = src.slice(a0, j).toLowerCase();
      let k = j;
      while (k < n && /\s/.test(src[k])) k++;
      if (src[k] !== "=") { attrs.push([an, null]); continue; }
      k++;
      while (k < n && /\s/.test(src[k])) k++;
      if (k >= n) { whole = false; break; }
      const q = src[k];
      if (q === '"' || q === "'") {
        const e = src.indexOf(q, k + 1);
        if (e === -1) { whole = false; break; }
        attrs.push([an, src.slice(k + 1, e), q]);
        j = e + 1;
      } else {
        let e = k;
        while (e < n && !/[\s>]/.test(src[e])) e++;
        attrs.push([an, src.slice(k, e), '"']);
        j = e;
      }
    }
    if (!whole) { i = n; break; } // a tag that never ends: the rest is its
    i = j;
    if (QUOTE_DROP_CONTENT.has(name)) {
      if (closing || noEnd.has(name)) continue;
      const end = new RegExp("</" + name + "\\b[^>]*>", "gi");
      end.lastIndex = i;
      const e = end.exec(src);
      if (e) i = e.index + e[0].length; else if (QUOTE_DROP_REST.has(name)) i = n; else noEnd.add(name); // (no end tag ahead: none for the next one either)
      continue;
    }
    if (QUOTE_DROP_TAG.has(name)) continue;
    if (closing) { tag(`</${name}>`); continue; }
    let t = "<" + name;
    for (const [an, av, q] of attrs) {
      if (!/^[^\s"'<>=`]+$/.test(an) || !quoteAttrOk(an, av)) continue;
      t += av == null ? ` ${an}` : q === "'" ? ` ${an}='${av}'` : ` ${an}="${av.replace(/"/g, "&quot;")}"`;
    }
    tag(t + (selfClose ? " />" : ">"));
  }
  return cut ? out + "<br>[…]" : out;
}
const escHtml = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// The quote the way Gmail's own reply writes it — the wrapper Gmail folds
// behind its three dots: the attribution line, then the quoted message's
// html in a blockquote. attribution is plain text ("On <date>, <who>
// wrote:"), innerHtml is html that is already clean.
export function gmailQuoteHtml(attribution, innerHtml) {
  return '<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">' + escHtml(attribution) + "<br></div>"
    + '<blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex">'
    + innerHtml + "</blockquote></div>";
}
// The quote a draft's html part already holds: everything from its first
// <div class="… gmail_quote …"> to the end of the part ("" when there is
// none) — Gmail's own wrapper and this module's are the same element.
const GMAIL_QUOTE_DIV_RE = /<div\b[^>]*\bclass\s*=\s*(?:"(?:[^"]*\s)?gmail_quote(?:\s[^"]*)?"|'(?:[^']*\s)?gmail_quote(?:\s[^']*)?')[^>]*>/i;
export function htmlQuoteBlock(html) {
  const h = String(html == null ? "" : html);
  const m = GMAIL_QUOTE_DIV_RE.exec(h);
  return m ? h.slice(m.index) : "";
}
// A plain-text body cut into what was written and the quote below it: the
// tail is the run of "> " lines the text ends with, with its attribution
// line ("On … wrote:", one or two lines, a blank line between allowed).
// → { head, tail } — tail "" when the text ends in no quote.
const FORWARD_LINE = "---------- Forwarded message ---------";
const FORWARD_LINE_RE = /^-{5,} Forwarded message -{5,}$/;
export function textQuoteTail(text) {
  const lines = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");
  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === "") end--;
  let k = end;
  while (k > 0 && /^>/.test(lines[k - 1])) k--;
  if (k === end) {
    // swg-tasks cov1 G3: a forward's block — from its "Forwarded message" line to the end
    let f = -1;
    for (let i = 0; i < end; i++) if (FORWARD_LINE_RE.test(lines[i])) { f = i; break; }
    if (f >= 0) return { head: lines.slice(0, f).join("\n").replace(/\s+$/, ""), tail: lines.slice(f, end).join("\n") };
    return { head: lines.slice(0, end).join("\n"), tail: "" };
  }
  let a = k;
  while (a > 0 && k - a < 2 && lines[a - 1].trim() === "") a--;
  if (a > 0 && /wrote:\s*$/.test(lines[a - 1])) {
    a--;
    if (!/^On\s/.test(lines[a]) && a > 0 && /^On\s/.test(lines[a - 1])) a--;
    k = a;
  }
  return { head: lines.slice(0, k).join("\n").replace(/\s+$/, ""), tail: lines.slice(k, end).join("\n") };
}
// What a rebuilt draft keeps of its quote (update, and the worker's attach):
// when the draft's html part holds a div.gmail_quote, the new html is the
// new text's html plus that block unchanged, and the text ends with the
// "> " tail the draft had. A new text that brings that tail itself (the
// body as get returned it, edited and handed back — whole, or cut short by
// get's 4000 characters) has it taken off first, so the quote stands once
// in each part; a "> " ending of its own that is not the draft's quote is
// the writer's text and stays. → { text, html } for gmailRawMime (html
// undefined when the draft holds no quote: the html is derived from the
// text, as it always was).
export function keepDraftQuote(payload, bodyText, ownHtml) {
  const block = htmlQuoteBlock(mailPartText(payload, "text/html"));
  if (!block) return { text: bodyText, html: ownHtml || undefined };
  const kept = textQuoteTail(mailPartText(payload, "text/plain")).tail;
  const mine = textQuoteTail(bodyText);
  const norm = (t) => t.split("\n").map((l) => l.replace(/\s+$/, "")).join("\n");
  const brings = !!mine.tail && !!kept && norm(kept).startsWith(norm(mine.tail));
  const written = brings ? mine.head : String(bodyText).replace(/\s+$/, "");
  return { text: kept ? `${written}\n\n${kept}` : bodyText, html: `${ownHtml || htmlOfText(written)}\n${block}` };
}
// A body given as html (swg-tasks cov1 G3): nothing active in it
// (cleanQuotedHtml, no cut), and the text part derived from it when no text
// came along. → { text, html } (html undefined when none was given).
export function bodyOfHtml(bodyText, html) {
  if (typeof html !== "string" || !html.trim()) return { text: bodyText, html: undefined };
  const clean = cleanQuotedHtml(html, Infinity);
  return { text: String(bodyText == null ? "" : bodyText).trim() ? bodyText : mailHtmlToText(clean), html: clean };
}

// ── REST adapter ───────────────────────────────────────────────────────────

// Builds an `api(path, opts)` for one account from a token getter. Reads the
// response as text and parses only if non-empty: DELETE drafts/{id} answers
// 204 with an empty body, and a blind resp.json() throws on that success.
export function gmailRestApi(getToken, { fetch: fetchImpl = globalThis.fetch, base = "https://gmail.googleapis.com/gmail/v1/users/me/" } = {}) {
  return async function api(path, opts = {}) {
    const token = await getToken();
    const resp = await fetchImpl(base + path, {
      ...opts,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    if (!resp.ok) throw new Error(`gmail ${path.split("?")[0]} ${resp.status}: ${String(await resp.text()).slice(0, 150)}`);
    const txt = await resp.text();
    return txt ? JSON.parse(txt) : {};
  };
}

// ── Draft ops ──────────────────────────────────────────────────────────────

// `api(path, opts)` — an authenticated Gmail REST call for ONE account, path
// relative to users/me/, returning parsed JSON ({} for an empty body).
export function createDraftOps(api) {
  // An id as one segment of a path (swg-tasks cov1 G-fix 6): "." and ".." are
  // no ids - a path with such a segment would be another address - and
  // neither is an empty one.
  const enc = (id) => {
    const v = String(id == null ? "" : id);
    if (!v || v === "." || v === "..") throw new Error(`gmail-drafts: ${JSON.stringify(v)} is not an id`);
    return encodeURIComponent(v);
  };

  // The bytes of a message's attachments, as files for gmailRawMime — what
  // an update or an attach keeps on the rebuilt draft (D4 d).
  async function attachmentFiles(m) {
    const files = [];
    for (const a of mailAttachments(m.payload)) {
      const got = await api(`messages/${enc(m.id)}/attachments/${enc(a.id)}`);
      files.push({ name: a.name, mime: a.mime, bytes: b64urlToBytes(got.data || "") });
    }
    return files;
  }
  // The same for its inline parts (swg-tasks cov1 G3) — what gmailRawMime
  // takes as opts.inline.
  async function inlineFiles(m) {
    const files = [];
    for (const p of mailInlineParts(m.payload)) {
      const data = p.id ? (await api(`messages/${enc(m.id)}/attachments/${enc(p.id)}`)).data : p.data;
      files.push({ name: p.name, mime: p.mime, cid: p.cid, bytes: b64urlToBytes(data || "") });
    }
    return files;
  }

  // The quoted message below the body, the way Gmail's own reply does it
  // (D4 b; swg-tasks rev10 B3): as text, "On <date>, <name> wrote:" and
  // "> " lines; as html, Gmail's wrapper around the message's own html part,
  // cleaned (cleanQuotedHtml) — or around the html of its text when it has
  // none. → { text, html }, or null when the message has no body.
  async function quoteOf(msg) {
    let full;
    try {
      full = await api(`messages/${enc(msg.id)}?format=full`);
    } catch {
      return null;
    }
    const text = mailBodyText(full.payload).trim();
    const own = mailPartText(full.payload, "text/html");
    if (!text && !own.trim()) return null;
    const date = mailHeader(full, "Date") || mailHeader(msg, "Date");
    const who = mimeAddressDecode(mailHeader(full, "From") || mailHeader(msg, "From"));
    const attribution = `On ${date ? date + ", " : ""}${who} wrote:`;
    const inner = (own.trim() && cleanQuotedHtml(own).trim()) || htmlOfText(text);
    return {
      text: `${attribution}\n` + (text || mailHtmlToText(inner)).split("\n").map((l) => "> " + l).join("\n"),
      html: gmailQuoteHtml(attribution, inner),
    };
  }

  // Reply DRAFT on a thread. To targets the last message from the OTHER side
  // — naively replying to the thread's last message addresses the draft to
  // yourself whenever you spoke last. Threading headers chain to the thread's
  // latest message, and From adopts the send-as identity already used on the
  // thread, so alias-run threads keep their alias. opts: cc, bcc (D4 a);
  // quote (default true): the quoted message below the body (D4 b) — the
  // caller's cap applies to bodyText alone.
  // A thread with no incoming message (only your own): the draft follows up
  // on your last message and goes to the people IT went to — its To, and its
  // Cc unless opts.cc names one — not to you (own_thread: true in the answer).
  // swg-tasks rev10 B3: the message quoted is the thread's LAST one (your
  // own, when you wrote last) — the one the draft answers by In-Reply-To —
  // in Gmail's format (quoteOf). References is that message's own chain,
  // then its Message-ID. A draft that sits on the thread is no message of
  // it: it is neither answered nor quoted, and nobody is addressed from it.
  async function reply(threadId, bodyText, opts = {}) {
    const t = await api(`threads/${enc(threadId)}?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject&metadataHeaders=Message-ID&metadataHeaders=Date&metadataHeaders=References`);
    const all = t.messages || [];
    if (!all.length) throw new Error("empty thread");
    const real = all.filter((m) => !(m.labelIds || []).includes("DRAFT"));
    const msgs = real.length ? real : all;
    const sent = (m) => (m.labelIds || []).includes("SENT");
    const incoming = [...msgs].reverse().find((m) => !sent(m));
    const counter = incoming || msgs[msgs.length - 1];
    const lastSent = [...msgs].reverse().find(sent);
    const last = msgs[msgs.length - 1];
    const own = !incoming && !!mailHeader(counter, "To");
    const to = own ? mailHeader(counter, "To") : mailHeader(counter, "Reply-To") || mailHeader(counter, "From");
    const cc = typeof opts.cc === "string" && opts.cc ? opts.cc : own ? mailHeader(counter, "Cc") : "";
    let subject = mimeHeaderDecode(mailHeader(last, "Subject") || mailHeader(counter, "Subject") || "");
    if (!/^re:/i.test(subject)) subject = `Re: ${subject}`;
    const msgId = mailHeader(last, "Message-ID");
    const refs = [];
    for (const id of `${mailHeader(last, "References")} ${msgId}`.split(/\s+/)) if (id && !refs.includes(id)) refs.push(id);
    const from = lastSent ? mailHeader(lastSent, "From") : "";
    const quote = opts.quote === false ? null : await quoteOf(last);
    // swg-tasks cov1 G3: opts.attachments ([{name, mime, bytes}]) ride in the
    // same call; opts.html is the body as html (the text is derived from it
    // when bodyText is empty)
    const mine = bodyOfHtml(bodyText, opts.html);
    bodyText = mine.text;
    const raw = gmailRawMime([
      ["From", from], ["To", to], ["Cc", cc], ["Bcc", opts.bcc || ""], ["Subject", subject],
      ["In-Reply-To", msgId], ["References", refs.join(" ")],
    ], quote ? `${String(bodyText).replace(/\s+$/, "")}\n\n${quote.text}` : bodyText,
    { ...(quote ? { html: `${mine.html || htmlOfText(bodyText)}\n${quote.html}` } : mine.html ? { html: mine.html } : {}),
      ...(Array.isArray(opts.attachments) && opts.attachments.length ? { attachments: opts.attachments } : {}) });
    // threadId is required or the draft is orphaned off-thread.
    const d = await api("drafts", { method: "POST", body: JSON.stringify({ message: { threadId, raw } }) });
    return { draftId: d.id, to, subject, ...(from ? { from } : {}), ...(cc ? { cc } : {}), ...(opts.bcc ? { bcc: opts.bcc } : {}), quoted: !!quote, ...(own ? { own_thread: true } : {}) };
  }

  // opts.attachments, opts.html: as on reply (swg-tasks cov1 G3).
  async function compose(to, subject, bodyText, opts = {}) {
    const own = bodyOfHtml(bodyText, opts.html);
    const raw = gmailRawMime([["To", to], ["Cc", opts.cc || ""], ["Bcc", opts.bcc || ""], ["Subject", subject]], own.text,
      { ...(own.html ? { html: own.html } : {}), ...(Array.isArray(opts.attachments) && opts.attachments.length ? { attachments: opts.attachments } : {}) });
    const d = await api("drafts", { method: "POST", body: JSON.stringify({ message: { raw } }) });
    return { draftId: d.id, to, subject, ...(opts.cc ? { cc: opts.cc } : {}), ...(opts.bcc ? { bcc: opts.bcc } : {}) };
  }

  // Forward DRAFT (swg-tasks cov1 G3): src = {messageId} or {threadId} (the
  // thread's last message that is no draft). The original stands below the
  // body the way Gmail's own forward writes it — the "Forwarded message"
  // lines (From, Date, Subject, To, Cc), then the message: its text in the
  // text part, its own html (cleaned) in Gmail's gmail_quote wrapper in the
  // html part — and its attachments and inline pictures are carried over.
  // The draft stays on the original's thread, as Gmail's forward does, and
  // From adopts the thread's send-as alias when the thread shows one.
  // opts: cc, bcc, html, attachments (more files beside the original's).
  async function forward(src, to, bodyText, opts = {}) {
    let m, from = "";
    if (src && src.messageId) {
      m = await api(`messages/${enc(src.messageId)}?format=full`);
      if ((m.labelIds || []).includes("SENT")) from = mailHeader(m, "From");
    } else {
      const t = await api(`threads/${enc(src && src.threadId)}?format=full`);
      const real = (t.messages || []).filter((x) => !(x.labelIds || []).includes("DRAFT"));
      m = real[real.length - 1];
      const lastSent = [...real].reverse().find((x) => (x.labelIds || []).includes("SENT"));
      if (lastSent) from = mailHeader(lastSent, "From");
    }
    if (!m || !m.id) throw new Error("empty thread");
    const subj0 = mimeHeaderDecode(mailHeader(m, "Subject"));
    const subject = /^(fwd?|wg):/i.test(subj0) ? subj0 : `Fwd: ${subj0}`;
    const cc0 = mimeAddressDecode(mailHeader(m, "Cc"));
    const head = [FORWARD_LINE, `From: ${mimeAddressDecode(mailHeader(m, "From"))}`, `Date: ${mailHeader(m, "Date")}`, `Subject: ${subj0}`,
      `To: ${mimeAddressDecode(mailHeader(m, "To"))}`, ...(cc0 ? [`Cc: ${cc0}`] : [])];
    const text = mailBodyText(m.payload).replace(/\s+$/, "");
    const ownPart = mailPartText(m.payload, "text/html");
    const inner = (ownPart.trim() && cleanQuotedHtml(ownPart).trim()) || htmlOfText(text);
    const fwdText = `${head.join("\n")}\n\n${text}`;
    const fwdHtml = '<div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">' + head.map(escHtml).join("<br>") + "<br></div><br><br>" + inner + "</div>";
    const own = bodyOfHtml(bodyText, opts.html);
    const written = String(own.text == null ? "" : own.text).replace(/\s+$/, "");
    const msgId = mailHeader(m, "Message-ID");
    const refs = [];
    for (const id of `${mailHeader(m, "References")} ${msgId}`.split(/\s+/)) if (id && !refs.includes(id)) refs.push(id);
    const carried = await attachmentFiles(m);
    const more = Array.isArray(opts.attachments) ? opts.attachments : [];
    const files = [...carried.filter((k) => !more.some((f) => f.name === k.name)), ...more];
    const inline = await inlineFiles(m);
    const raw = gmailRawMime([
      ["From", from], ["To", to], ["Cc", opts.cc || ""], ["Bcc", opts.bcc || ""], ["Subject", subject],
      ["In-Reply-To", msgId], ["References", refs.join(" ")],
    ], written ? `${written}\n\n${fwdText}` : fwdText,
    { html: (written ? `${own.html || htmlOfText(written)}\n` : "") + fwdHtml, ...(files.length ? { attachments: files } : {}), ...(inline.length ? { inline } : {}) });
    const d = await api("drafts", { method: "POST", body: JSON.stringify({ message: { ...(m.threadId ? { threadId: m.threadId } : {}), raw } }) });
    return { draftId: d.id, to, subject, ...(from ? { from } : {}), ...(opts.cc ? { cc: opts.cc } : {}), ...(opts.bcc ? { bcc: opts.bcc } : {}),
      forwarded: m.id, threadId: m.threadId || null, attachments: files.map((f) => f.name), inline_count: inline.length };
  }

  // Bare ids from the list call, hydrated (capped) with the draft's headers
  // and attachments; a failed hydrate still emits the bare id. Each row also
  // says who it is from (the alias), when it was last saved, how many files
  // it carries and how its body starts (swg-tasks rev8 B5).
  async function list() {
    const l = await api("drafts?maxResults=15");
    const out = [];
    for (const d of (l.drafts || []).slice(0, 10)) {
      try {
        const full = await api(`drafts/${enc(d.id)}?format=full`);
        const m = full.message || {};
        const f = draftFields(m);
        const first = (mailBodyText(m.payload).split("\n").find((x) => x.trim()) || "").trim();
        out.push({ draft_id: d.id, thread_id: m.threadId || null, from: mimeAddressDecode(mailHeader(m, "From")), to: mimeAddressDecode(mailHeader(m, "To")),
          subject: mimeHeaderDecode(mailHeader(m, "Subject")), ...f, saved: savedAt(m),
          attachment_count: f.attachments.length, first_line: first.length > 120 ? first.slice(0, 119) + "…" : first });
      } catch {
        out.push({ draft_id: d.id });
      }
    }
    return { drafts: out, total: (l.drafts || []).length };
  }

  // One draft, with everything about it (swg-tasks rev8 B5): both ids (the
  // Gmail message id and the RFC 822 Message-ID), the threading headers,
  // when it was last saved, its labels and size, whether it has an html
  // part, whether that part holds a quote (has_quote: a div.gmail_quote —
  // swg-tasks rev10 B3), its attachments and the count of inline parts. The body is cut at
  // 4000 characters and says so (body_truncated, body_chars = the real
  // length); opts.full returns all of it.
  async function get(draftId, opts = {}) {
    const d = await api(`drafts/${enc(draftId)}?format=full`);
    const m = d.message || {};
    const body = mailBodyText(m.payload);
    const whole = opts.full === true;
    const f = draftFields(m);
    return { draft_id: d.id, thread_id: m.threadId || null, message_id: m.id || null, from: mimeAddressDecode(mailHeader(m, "From")),
      to: mimeAddressDecode(mailHeader(m, "To")), subject: mimeHeaderDecode(mailHeader(m, "Subject")),
      cc: f.cc, bcc: f.bcc, reply_to: f.reply_to, date: f.date, saved: savedAt(m),
      rfc_message_id: mailHeader(m, "Message-ID"), in_reply_to: f.in_reply_to, references: mailHeader(m, "References"),
      labels: m.labelIds || [], size: m.sizeEstimate || 0, has_html: hasHtmlPart(m.payload),
      has_quote: !!htmlQuoteBlock(mailPartText(m.payload, "text/html")),
      attachments: f.attachments, inline_count: mailInlineCount(m.payload),
      body: whole ? body : body.slice(0, 4000), body_chars: body.length, body_truncated: !whole && body.length > 4000,
      ...(whole ? { full: true } : {}) };
  }

  // Replace a draft's body (and optionally To/Subject, opts.cc/opts.bcc)
  // while keeping its thread, headers — Cc, Bcc, Reply-To included — and the
  // attachments it carries (D4 d); a naive PUT without threadId silently
  // detaches the draft from its conversation.
  // swg-tasks rev10 B3: a quote the draft holds stays (keepDraftQuote) — the
  // new text replaces what was written above it, not the quoted message.
  // swg-tasks cov1 G3: the inline parts stay too (inlineFiles), and so does
  // every header the update does not write itself (mailOtherHeaders); opts.html
  // is the new body as html.
  const WRITTEN = ["From", "To", "Cc", "Bcc", "Reply-To", "Subject", "In-Reply-To", "References"];
  async function update(draftId, bodyText, to, subject, opts = {}) {
    const cur = await api(`drafts/${enc(draftId)}?format=full`);
    const m = cur.message || {};
    const own = bodyOfHtml(bodyText, opts.html);
    const kept = keepDraftQuote(m.payload, own.text, own.html);
    const inline = await inlineFiles(m);
    const raw = gmailRawMime([
      ["From", mailHeader(m, "From")],
      ["To", to || mailHeader(m, "To")],
      ["Cc", typeof opts.cc === "string" ? opts.cc : mailHeader(m, "Cc")],
      ["Bcc", typeof opts.bcc === "string" ? opts.bcc : mailHeader(m, "Bcc")],
      ["Reply-To", mailHeader(m, "Reply-To")],
      ["Subject", subject || mailHeader(m, "Subject")],
      ["In-Reply-To", mailHeader(m, "In-Reply-To")],
      ["References", mailHeader(m, "References")],
      ...mailOtherHeaders(m.payload, WRITTEN),
    ], kept.text, { attachments: await attachmentFiles(m), ...(inline.length ? { inline } : {}), ...(kept.html ? { html: kept.html } : {}) });
    const d = await api(`drafts/${enc(draftId)}`, {
      method: "PUT",
      body: JSON.stringify({ message: { ...(m.threadId ? { threadId: m.threadId } : {}), raw } }),
    });
    return { draftId: d.id || draftId, threadId: (d.message || {}).threadId || m.threadId || null };
  }

  // Files onto a draft (swg-tasks cov1 G3; the worker's attach lived in the
  // worker before): the draft is rebuilt with its headers, its thread, its
  // text and its html part as they are, its inline parts and the files it
  // already carries; a file whose name it already carries is replaced.
  // files = [{name, mime, bytes}].
  async function attach(draftId, files) {
    const cur = await api(`drafts/${enc(draftId)}?format=full`);
    const m = cur.message || {};
    const html = mailPartText(m.payload, "text/html");
    const kept = await attachmentFiles(m);
    const inline = await inlineFiles(m);
    const raw = gmailRawMime([
      ...WRITTEN.map((k) => [k, mailHeader(m, k)]),
      ...mailOtherHeaders(m.payload, WRITTEN),
    ], mailBodyText(m.payload), { attachments: [...kept.filter((k) => !files.some((f) => f.name === k.name)), ...files], ...(inline.length ? { inline } : {}), ...(html ? { html } : {}) });
    const d = await api(`drafts/${enc(draftId)}`, {
      method: "PUT",
      body: JSON.stringify({ id: draftId, message: { ...(m.threadId ? { threadId: m.threadId } : {}), raw } }),
    });
    return { draftId: d.id || draftId, threadId: (d.message || {}).threadId || m.threadId || null, attached: files.map((f) => f.name) };
  }

  async function remove(draftId) {
    await api(`drafts/${enc(draftId)}`, { method: "DELETE" });
  }

  return { reply, compose, forward, list, get, update, attach, delete: remove, attachmentFiles, inlineFiles };
}
