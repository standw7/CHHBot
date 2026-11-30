import { Client, Message } from 'discord.js';
import { getGuildConfig } from '../../db/queries.js';
import { buildFollowupContent, fxTwitterFallback, rewriteSocialLink } from '../../services/hofLinks.js';
import pino from 'pino';

const logger = pino({ name: 'link-fixer' });

// Patterns and their replacements for better Discord embeds
// Only matches original domains (not already-fixed ones)
const LINK_REPLACEMENTS: { pattern: RegExp; replace: string | ((url: string) => string); label: string }[] = [
  {
    pattern: /https?:\/\/(www\.)?(x\.com|twitter\.com)\/([\w/]+\/status\/\d+\S*)/gi,
    replace: 'https://fxtwitter.com/$3',
    label: 'Twitter/X',
  },
  {
    pattern: /https?:\/\/(www\.)?instagram\.com\/(p|reel|reels|tv)\/([\w-]+\S*)/gi,
    // Reels and photo posts need different fix domains; see SOCIAL_LINK_PATTERNS in hofLinks.ts
    replace: rewriteSocialLink,
    label: 'Instagram',
  },
  // vxtiktok.com no longer serves video embeds; tnktok (fxTikTok) verified 2026-11-17
  {
    pattern: /https?:\/\/vm\.tiktok\.com\/(\S+)/gi,
    replace: 'https://vm.tnktok.com/$1',
    label: 'TikTok',
  },
  {
    pattern: /https?:\/\/(www\.)?tiktok\.com\/(\S+)/gi,
    replace: 'https://tnktok.com/$2',
    label: 'TikTok',
  },
];

const EMBED_CHECK_DELAY_MS = 10_000;

/**
 * If Discord produced no embed for an fxtwitter link, swap that link to vxtwitter in the reply.
 */
function scheduleEmbedFallback(reply: Message, urls: string[]): void {
  if (!urls.some((u) => fxTwitterFallback(u))) return;
  setTimeout(async () => {
    try {
      const fresh = await reply.fetch(true);
      const embedded = new Set(fresh.embeds.map((e) => e.url).filter(Boolean));
      let content = fresh.content;
      let changed = false;
      for (const url of urls) {
        const alt = fxTwitterFallback(url);
        if (!alt) continue;
        const base = url.split('?')[0];
        if ([...embedded].some((e) => e!.split('?')[0] === base)) continue;
        content = content.replace(url, alt);
        changed = true;
      }
      if (changed) {
        await fresh.edit({ content, allowedMentions: { parse: [], repliedUser: false } });
        logger.info({ messageId: fresh.id }, 'fxtwitter gave no embed; switched to vxtwitter');
      }
    } catch (error) {
      logger.warn({ error }, 'Embed fallback check failed');
    }
  }, EMBED_CHECK_DELAY_MS);
}

export function registerLinkFixer(client: Client): void {
  client.on('messageCreate', async (message: Message) => {
    if (message.author.bot) return;
    if (!message.guild) return;

    const config = getGuildConfig(message.guild.id);
    if (!config || !config.link_fix_enabled) return;

    const fixedLinks: { url: string; label: string }[] = [];

    for (const { pattern, replace, label } of LINK_REPLACEMENTS) {
      // Reset regex state since it's global
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(message.content)) !== null) {
        const fixed = typeof replace === 'function'
          ? replace(match[0])
          : match[0].replace(new RegExp(pattern.source, 'i'), replace);
        fixedLinks.push({ url: fixed, label });
      }
    }

    if (fixedLinks.length === 0) return;

    try {
      // Suppress the original embeds
      if (message.embeds.length > 0 || true) {
        try {
          await message.suppressEmbeds(true);
        } catch {
          // May lack permission, that's fine
        }
      }

      // Every fix domain's embed now shows the post text (Instagram's caption included),
      // so just the links.
      const reply = await message.reply({
        content: buildFollowupContent(null, fixedLinks.map(({ url }) => ({ url }))),
        allowedMentions: { parse: [], repliedUser: false },
      });
      scheduleEmbedFallback(reply, fixedLinks.map(({ url }) => url));
    } catch (error) {
      logger.error({ error }, 'Failed to post fixed links');
    }
  });
}
