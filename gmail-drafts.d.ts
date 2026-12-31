export type GmailApi = (path: string, opts?: RequestInit) => Promise<any>;

/** inline: the part is shown inside the body (a Content-ID or an inline disposition); listed only with mailAttachments(payload, {inline: true}). */
export interface MailAttachment { id: string; name: string; mime: string; size: number; inline?: true }
export interface AttachmentFile { name: string; mime: string; bytes: Uint8Array }
/** A picture the html shows by cid: — it rides in a multipart/related around the alternative. */
export interface InlineFile extends AttachmentFile { cid: string }
/** An inline part of a message: id = its attachment id (null when the part holds its bytes as data, base64url). */
export interface InlinePart { id: string | null; data: string | null; name: string; mime: string; cid: string }
export interface DraftFields { cc: string; bcc: string; reply_to: string; date: string; in_reply_to: string; attachments: MailAttachment[] }
/** attachments: files on the draft in the same call. html: the body as html (cleaned of anything active; the text part is derived from it when the text is empty). */
export interface ReplyOpts { cc?: string; bcc?: string; quote?: boolean; attachments?: AttachmentFile[]; html?: string }
export interface ComposeOpts { cc?: string; bcc?: string; attachments?: AttachmentFile[]; html?: string }
export interface UpdateOpts { cc?: string; bcc?: string; html?: string }
export interface ForwardOpts { cc?: string; bcc?: string; attachments?: AttachmentFile[]; html?: string }
/** One of the two: a message, or a thread (its last message that is no draft). */
export interface ForwardSource { messageId?: string; threadId?: string }
/** forwarded: the Gmail id of the message that was forwarded; attachments: the names of the files on the draft (the original's, then the added ones); inline_count: the original's inline pictures carried over. */
export interface ForwardResult { draftId: string; to: string; subject: string; from?: string; cc?: string; bcc?: string; forwarded: string; threadId: string | null; attachments: string[]; inline_count: number }
export interface AttachResult { draftId: string; threadId: string | null; attached: string[] }

/** own_thread: the thread held no incoming message, so To (and Cc) are those of your own last message. quoted: the thread's last message stands below the body, in Gmail's quote format. */
export interface ReplyResult { draftId: string; to: string; subject: string; from?: string; cc?: string; bcc?: string; quoted: boolean; own_thread?: boolean }
export interface ComposeResult { draftId: string; to: string; subject: string; cc?: string; bcc?: string }
/** saved: ISO time Gmail last saved the draft ("" when unknown); first_line: the body's first non-empty line, 120 characters at most. */
export interface DraftListItem extends Partial<DraftFields> { draft_id: string; thread_id?: string | null; from?: string; to?: string; subject?: string; saved?: string; attachment_count?: number; first_line?: string }
export interface DraftListResult { drafts: DraftListItem[]; total: number }
export interface GetOpts { /** the whole body instead of the first 4000 characters */ full?: boolean }
/** message_id: the Gmail message id; rfc_message_id: the RFC 822 Message-ID header; size: Gmail's sizeEstimate of the raw message; body_chars: the body's real length. */
export interface DraftGetResult extends DraftFields {
  draft_id: string; thread_id: string | null; message_id: string | null; from: string; to: string; subject: string;
  saved: string; rfc_message_id: string; references: string; labels: string[]; size: number; has_html: boolean;
  /** the html part holds a quote (a div.gmail_quote) — an update keeps it */
  has_quote: boolean; inline_count: number;
  body: string; body_chars: number; body_truncated: boolean; full?: true;
}
export interface UpdateResult { draftId: string; threadId: string | null }

export interface DraftOps {
  reply(threadId: string, bodyText: string, opts?: ReplyOpts): Promise<ReplyResult>;
  compose(to: string, subject: string, bodyText: string, opts?: ComposeOpts): Promise<ComposeResult>;
  list(): Promise<DraftListResult>;
  get(draftId: string, opts?: GetOpts): Promise<DraftGetResult>;
  /** A forward DRAFT: the original below the body in Gmail's own way, its attachments and inline pictures carried over, on the original's thread. */
  forward(src: ForwardSource, to: string, bodyText: string, opts?: ForwardOpts): Promise<ForwardResult>;
  /** Keeps the thread, the quote, the attachments, the inline parts and every header it does not write itself. */
  update(draftId: string, bodyText: string, to?: string, subject?: string, opts?: UpdateOpts): Promise<UpdateResult>;
  /** Files onto a draft: its body, inline parts, files and headers stay; a file of the same name is replaced. */
  attach(draftId: string, files: AttachmentFile[]): Promise<AttachResult>;
  delete(draftId: string): Promise<void>;
  /** The bytes of a message's attachments, as files for gmailRawMime. */
  attachmentFiles(message: any): Promise<AttachmentFile[]>;
  /** The bytes of a message's inline parts, as opts.inline for gmailRawMime. */
  inlineFiles(message: any): Promise<InlineFile[]>;
}

export function createDraftOps(api: GmailApi): DraftOps;
export function gmailRestApi(
  getToken: () => Promise<string> | string,
  opts?: { fetch?: typeof fetch; base?: string },
): GmailApi;
/** multipart/alternative (text/plain format=flowed quoted-printable + html); with inline parts, inside multipart/related; with attachments, inside multipart/mixed. opts.html: the html part as given, instead of the html derived from bodyText. */
export function gmailRawMime(headers: Array<[string, string]>, bodyText: string, opts?: { attachments?: AttachmentFile[]; inline?: InlineFile[]; html?: string }): string;
/** A file's type by its name (pdf, png, jpeg, gif, webp, heic, md, txt, csv, json, html, ics, eml, docx, xlsx, pptx, zip, m4a, webm, mp3, wav, mp4); application/octet-stream otherwise. */
export function mimeOfName(name: string): string;
/** The inline parts of a message, for a rebuilt draft. */
export function mailInlineParts(payload: any): InlinePart[];
/** The headers a rebuilt draft carries over: all but `written`, the MIME ones and the ones Gmail stamps (Message-ID, Date, Received …). */
export function mailOtherHeaders(payload: any, written: string[]): Array<[string, string]>;
/** A body given as html: cleaned, and the text derived from it when bodyText is empty. */
export function bodyOfHtml(bodyText: string, html?: string): { text: string; html: string | undefined };
/** The cut of cleanQuotedHtml: 200 KB of html. */
export const QUOTE_HTML_MAX: number;
/** A foreign message's html with nothing active left: script, style, iframe, object, embed, form (with content), on*= attributes and javascript: urls out; the document shell unwrapped; cid: images kept; cut at max characters with a visible "[…]". */
export function cleanQuotedHtml(html: string, max?: number): string;
/** Gmail's own quote wrapper (div.gmail_quote > div.gmail_attr + blockquote.gmail_quote) around html that is already clean; attribution is plain text. */
export function gmailQuoteHtml(attribution: string, innerHtml: string): string;
/** The quote an html part holds: from its first div.gmail_quote to the end, "" when none. */
export function htmlQuoteBlock(html: string): string;
/** A plain-text body cut into what was written and the "> " quote it ends with (with its "On … wrote:" line), or a forward's block from its "Forwarded message" line; tail "" when there is none. */
export function textQuoteTail(text: string): { head: string; tail: string };
/** What a rebuilt draft keeps of its quote: text and html for gmailRawMime (html undefined when the draft holds no div.gmail_quote). */
export function keepDraftQuote(payload: any, bodyText: string, ownHtml?: string): { text: string; html: string | undefined };
/** RFC 2047: a non-ASCII header value as folded UTF-8 "B" encoded-words; ASCII unchanged; already-encoded input is not encoded twice. */
export function mimeHeaderEncode(value: string): string;
/** RFC 2047 encoded-words back to text. */
export function mimeHeaderDecode(value: string): string;
/** An address header (To, Cc, Bcc, From, Reply-To) for the wire: a non-ASCII display name as encoded-words, the <addr> never; an all-ASCII header unchanged. */
export function mimeAddressEncode(value: string): string;
/** An address header for display: encoded display names back to text, quoted again when they need it. */
export function mimeAddressDecode(value: string): string;
export function quotedPrintable(text: string): string;
export function flowedText(text: string): string;
export function htmlOfText(text: string): string;
export function mailHeader(msg: any, name: string): string;
export function mailPartText(payload: any, want: string): string;
export function mailHtmlToText(html: string): string;
export function mailBodyText(payload: any): string;
export function mailAttachments(payload: any, opts?: { inline?: boolean }): MailAttachment[];
/** Parts with a Content-ID or an inline disposition that are files (a logo, a pasted picture). */
export function mailInlineCount(payload: any): number;
