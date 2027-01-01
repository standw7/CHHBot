// Pure helpers for Hall of Fame / Tomato Town posts: link extraction + rewrite,
// message summaries, and follow-up message formatting. No discord.js runtime use,
// so everything here is unit tested directly.

// Social link patterns: match all variants (original + embed-fix domains), normalize to embed-fix URL
export const SOCIAL_LINK_PATTERNS: { re: RegExp; toEmbedUrl: (match: RegExpExecArray) => string }[] = [
  {
    // Twitter/X (all variants) — group 3 = user/status/id path
    re: /https?:\/\/(www\.)?(x\.com|twitter\.com|fxtwitter\.com|vxtwitter\.com|xcancel\.com|fixupx\.com|twittpr\.com)\/([\w/]+\/status\/\d+\S*)/gi,
    toEmbedUrl: (m) => `https://fxtwitter.com/${m[3]}`,
  },
  {
    // Instagram (all variants) — group 3 = p|reel|reels|tv, group 4 = post id.
    // 2027-01-01: vxinstagram 404s on posts and eeinstagram says "Post not found" for reels;
    // fxinstagram serves both (photos + caption, reels as video) and honors ?img_index.
    re: /https?:\/\/(www\.)?(instagram\.com|fxinstagram\.com|ddinstagram\.com|vxinstagram\.com|eeinstagram\.com|uuinstagram\.com|kkinstagram\.com)\/(p|reel|reels|tv)\/([\w-]+\S*)/gi,
    toEmbedUrl: (m) => `https://fxinstagram.com/${m[3].toLowerCase() === 'p' ? 'p' : 'reel'}/${m[4]}`,
  },
  {
    // TikTok (all variants) — group 3 = path after domain
    re: /https?:\/\/(www\.|vm\.)?(tiktok\.com|vxtiktok\.com|tiktxk\.com|tnktok\.com)\/(\S+)/gi,
    toEmbedUrl: (m) => `https://${m[1] === 'vm.' ? 'vm.' : ''}tnktok.com/${m[3]}`,
  },
];

/**
 * fxtwitter sometimes serves a media-less "player" card that Discord renders as nothing (seen
 * 2026-11-30 on posts whose video is borrowed from another account's tweet). vxtwitter embeds
 * those, so a fixed link that got no embed is retried there. Returns null for non-fxtwitter URLs.
 */
export function fxTwitterFallback(url: string): string | null {
  const m = /^https:\/\/fxtwitter\.com\/(\S+)$/i.exec(url);
  return m ? `https://vxtwitter.com/${m[1]}` : null;
}

/**
 * Backup for an Instagram photo post that fxinstagram didn't embed: kkinstagram redirects to the
 * image itself (no caption). Reels return null: kkinstagram times out on them (2027-01-01).
 */
export function instagramFallback(url: string): string | null {
  const m = /^https:\/\/fxinstagram\.com\/(p\/\S+)$/i.exec(url);
  return m ? `https://kkinstagram.com/${m[1]}` : null;
}

/**
 * The backup link to swap in, given the embeds Discord made for the message, or null if the link
 * embedded fine or has no backup. Instagram embeds must carry media, since a broken fix domain can
 * still serve a text-only "Post not found" card.
 */
export function embedFallback(url: string, embeds: { url: string | null; hasMedia: boolean }[]): string | null {
  const base = url.split('?')[0];
  const own = embeds.filter((e) => e.url?.split('?')[0] === base);
  const twitter = fxTwitterFallback(url);
  if (twitter) return own.length > 0 ? null : twitter;
  return own.some((e) => e.hasMedia) ? null : instagramFallback(url);
}

export const MAX_POST_LINKS = 5;
const DISCORD_MESSAGE_LIMIT = 2000;

/** Rewrite a single URL to its embed-fix domain if it's a social link; otherwise return it unchanged. */
export function rewriteSocialLink(url: string): string {
  for (const { re, toEmbedUrl } of SOCIAL_LINK_PATTERNS) {
    const single = new RegExp(re.source, 'i');
    const m = single.exec(url);
    if (m && m.index === 0) return toEmbedUrl(m);
  }
  return url;
}

/** Strip trailing punctuation/markdown that the URL regex swallowed (keeps balanced parens). */
function trimUrl(raw: string): string {
  let url = raw;
  for (;;) {
    const last = url[url.length - 1];
    if (last === ')') {
      const opens = (url.match(/\(/g) ?? []).length;
      const closes = (url.match(/\)/g) ?? []).length;
      if (closes > opens) { url = url.slice(0, -1); continue; }
      break;
    }
    if (last && '.,;:!?\'"]}>|*_~'.includes(last)) { url = url.slice(0, -1); continue; }
    break;
  }
  return url;
}

/**
 * Every http(s) link in the given texts, social ones rewritten to their embed-fix domain,
 * deduped, in order. Skips Discord message links (they don't unfurl usefully) and links the
 * author wrapped in <…> to suppress their embed. Capped at `max`.
 */
export function extractPostLinks(texts: (string | null | undefined)[], max = MAX_POST_LINKS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    const re = /https?:\/\/[^\s<>]+/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (text[m.index - 1] === '<' && text[m.index + m[0].length] === '>') continue; // <suppressed>
      const url = trimUrl(m[0]);
      if (!/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(url)) continue;
      if (/^https?:\/\/((www|ptb|canary)\.)?discord(app)?\.com\/channels\//i.test(url)) continue;
      const fixed = rewriteSocialLink(url);
      if (seen.has(fixed)) continue;
      seen.add(fixed);
      out.push(fixed);
      if (out.length >= max) return out;
    }
  }
  return out;
}

// ---- Message summaries (main card description + reply context) ----

export interface SummaryEmbed {
  title?: string | null;
  description?: string | null;
  authorName?: string | null;
}

export interface SummaryAttachment {
  contentType?: string | null;
}

export interface MessageSummaryInput {
  content?: string | null;
  snapshotContent?: string | null;
  embeds?: SummaryEmbed[];
  attachments?: SummaryAttachment[];
  stickerNames?: string[];
}

export const NO_TEXT_FALLBACK = '*No text content*';

export function truncateText(s: string, max: number): string {
  return s.length > max ? s.slice(0, max) + '... (truncated)' : s;
}

/** Describe attachments when there's no text, e.g. "🖼 Image attached". Null if none. */
export function describeAttachments(attachments: SummaryAttachment[]): string | null {
  if (attachments.length === 0) return null;
  const hasVideo = attachments.some(a => a.contentType?.startsWith('video/'));
  const hasImage = attachments.some(a => a.contentType?.startsWith('image/'));
  if (hasVideo && hasImage) return '📎 Media attached';
  if (hasVideo) return '🎬 Video attached';
  if (hasImage) return '🖼 Image attached';
  return '📎 Attachment';
}

function summarizeEmbed(e: SummaryEmbed): string | null {
  const title = e.title?.trim();
  const desc = e.description?.trim();
  if (title && desc) return `**${title}**\n${desc}`;
  if (desc) return desc;
  if (title) return `**${title}**`;
  const author = e.authorName?.trim();
  return author || null;
}

/**
 * Best text representation of a message: its content → forwarded snapshot content →
 * first useful embed (title/description/author) → attachment description → sticker name →
 * fallback. Truncated to `max`.
 */
export function summarizeMessage(input: MessageSummaryInput, max: number): string {
  const pick = (): string => {
    const content = input.content?.trim();
    if (content) return content;
    const snap = input.snapshotContent?.trim();
    if (snap) return snap;
    for (const e of input.embeds ?? []) {
      const s = summarizeEmbed(e);
      if (s) return s;
    }
    const att = describeAttachments(input.attachments ?? []);
    if (att) return att;
    const sticker = input.stickerNames?.find(n => n.trim());
    if (sticker) return `🏷 Sticker: ${sticker.trim()}`;
    return NO_TEXT_FALLBACK;
  };
  return truncateText(pick(), max);
}

// ---- Follow-up message content ----

export interface FollowupLink {
  url: string;
  caption?: string | null; // pre-formatted caption block (Instagram only)
}

/**
 * Build a follow-up message body: optional `-#` label line, then each link followed by its
 * caption block. Kept under Discord's 2000-char limit by dropping captions from the end,
 * then links. Returns '' when there's nothing to say.
 */
export function buildFollowupContent(label: string | null, links: FollowupLink[]): string {
  const render = (items: FollowupLink[], withCaptions: boolean[]): string => {
    const parts: string[] = [];
    if (label) parts.push(label);
    items.forEach((l, i) => {
      parts.push(l.url);
      if (withCaptions[i] && l.caption) parts.push(l.caption);
    });
    return parts.join('\n');
  };

  let items = [...links];
  const withCaptions = items.map(l => !!l.caption);
  let text = render(items, withCaptions);
  for (let i = withCaptions.length - 1; text.length > DISCORD_MESSAGE_LIMIT && i >= 0; i--) {
    if (!withCaptions[i]) continue;
    withCaptions[i] = false;
    text = render(items, withCaptions);
  }
  while (text.length > DISCORD_MESSAGE_LIMIT && items.length > 0) {
    items = items.slice(0, -1);
    withCaptions.pop();
    text = render(items, withCaptions);
  }
  if (items.length === 0 && !label) return '';
  return text;
}

/** Sum of all tomato-emoji reactions (🍅 or custom emoji named like "tomato"). */
export function isTomatoEmoji(name: string | null | undefined): boolean {
  return name === '🍅' || (!!name && name.toLowerCase().includes('tomato'));
}

export function sumTomatoCount(reactions: { emojiName: string | null | undefined; count: number | null | undefined }[]): number {
  return reactions.reduce((n, r) => n + (isTomatoEmoji(r.emojiName) ? (r.count ?? 0) : 0), 0);
}

/** "🍅 **N**" header for Tomato Town posts, and its inverse. */
export function tomatoHeader(count: number): string {
  return `🍅 **${count}**`;
}

export function parseTomatoHeader(content: string | null | undefined): number | null {
  const m = /🍅 \*\*(\d+)\*\*/.exec(content ?? '');
  return m ? parseInt(m[1], 10) : null;
}
