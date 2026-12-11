import {
  ChatInputCommandInteraction,
  SlashCommandBuilder,
  type AutocompleteInteraction,
} from 'discord.js';
import { listGifKeys, listGifUrlsForKey } from '../../db/queries.js';
import { memberGifAccess, logGifAction, CONTRIBUTOR_DENIED } from '../../services/gifLog.js';
import type { GifCommand } from '../../db/models.js';
import { chunkLines } from '../../services/chunkLines.js';
import { normalizeGifKey, entryForListNumber, addGifEntry, removeGifEntry, removeGifEntryByNumber, buildMediaMessage, uploadLimitBytes, MediaError, ADD_REPLIES } from '../../services/media.js';

export const data = new SlashCommandBuilder()
  .setName('gif')
  .setDescription('Media commands for goal gifs, player memes, etc.')
  .addSubcommand(sub =>
    sub
      .setName('play')
      .setDescription('Play a random gif/media for a key')
      .addStringOption(opt => opt.setName('name').setDescription('The gif key (e.g. goal, yams)').setRequired(true).setAutocomplete(true))
      .addIntegerOption(opt => opt.setName('number').setDescription('Play a specific one: its number in /gif list').setMinValue(1))
  )
  .addSubcommand(sub =>
    sub
      .setName('add')
      .setDescription('Add media to a key: a link, or attach a file (admins & gif contributors)')
      .addStringOption(opt => opt.setName('key').setDescription('The gif key').setRequired(true).setAutocomplete(true))
      .addStringOption(opt => opt.setName('url').setDescription('The media URL (Tenor/Klipy stay links; files are saved)'))
      .addAttachmentOption(opt => opt.setName('file').setDescription('Or attach an image, gif, video or audio clip (max 10 MB)'))
  )
  .addSubcommand(sub =>
    sub
      .setName('remove')
      .setDescription('Remove media from a key by its list number or URL (admins & gif contributors)')
      .addStringOption(opt => opt.setName('key').setDescription('The gif key').setRequired(true).setAutocomplete(true))
      .addIntegerOption(opt => opt.setName('number').setDescription('The number shown by /gif list').setMinValue(1))
      .addStringOption(opt => opt.setName('url').setDescription('Or the media URL to remove'))
  )
  .addSubcommand(sub =>
    sub.setName('list').setDescription('List all URLs for a key')
      .addStringOption(opt => opt.setName('key').setDescription('The gif key').setRequired(true).setAutocomplete(true))
  )
  .addSubcommand(sub =>
    sub.setName('keys').setDescription('List all registered gif keys')
  );

/** Suggest registered keys as people type (for `add`, they can still type a new one). */
export async function autocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const q = interaction.options.getFocused().toLowerCase().trim();
  const keys = listGifKeys(interaction.guildId ?? '');
  const starts = keys.filter(k => k.startsWith(q));
  const contains = keys.filter(k => !k.startsWith(q) && k.includes(q));
  await interaction.respond([...starts, ...contains].slice(0, 25).map(k => ({ name: k, value: k })));
}

// Cooldown tracking: Map<`${userId}-${key}`, timestamp>
const cooldowns = new Map<string, number>();
const COOLDOWN_MS = 5000;

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const guildId = interaction.guildId;
  if (!guildId) {
    await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
    return;
  }

  const subcommand = interaction.options.getSubcommand();

  switch (subcommand) {
    case 'play':
      await handlePlay(interaction, guildId);
      break;
    case 'add':
      await handleAdd(interaction, guildId);
      break;
    case 'remove':
      await handleRemove(interaction, guildId);
      break;
    case 'list':
      await handleList(interaction, guildId);
      break;
    case 'keys':
      await handleKeys(interaction, guildId);
      break;
  }
}

async function handlePlay(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  await playGif(interaction, guildId, normalizeGifKey(interaction.options.getString('name', true)));
}

/** Post a gif for `key`; shared by `/gif play name:<key>` and the per-key `/<key>` commands. */
export async function playGif(interaction: ChatInputCommandInteraction, guildId: string, key: string): Promise<void> {
  const userId = interaction.user.id;

  // Check cooldown
  const cooldownKey = `${userId}-${key}`;
  const lastUsed = cooldowns.get(cooldownKey);
  if (lastUsed && Date.now() - lastUsed < COOLDOWN_MS) {
    const remaining = Math.ceil((COOLDOWN_MS - (Date.now() - lastUsed)) / 1000);
    await interaction.reply({ content: `Cooldown: wait ${remaining}s before using this again.`, ephemeral: true });
    return;
  }

  const entries = listGifUrlsForKey(guildId, key); // same order as /gif list
  if (entries.length === 0) {
    await interaction.reply({ content: `No media found for "${key}".`, ephemeral: true });
    return;
  }

  const number = interaction.options.getInteger('number');
  const entry = number ? entryForListNumber(entries, number) : entries[Math.floor(Math.random() * entries.length)];
  if (!entry) {
    await interaction.reply({ content: `**${key}** only has ${entries.length} item${entries.length === 1 ? '' : 's'}. Pick 1–${entries.length}.`, ephemeral: true });
    return;
  }
  cooldowns.set(cooldownKey, Date.now());
  try {
    await interaction.reply(buildMediaMessage(entry));
  } catch {
    await interaction.reply(entry.url); // e.g. upload rejected after a boost lapsed
  }
}

async function handleAdd(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  if (!memberGifAccess(interaction.member, interaction.memberPermissions, guildId)) {
    await interaction.reply({ content: CONTRIBUTOR_DENIED, ephemeral: true });
    return;
  }

  const key = normalizeGifKey(interaction.options.getString('key', true));
  const url = interaction.options.getString('url') ?? interaction.options.getAttachment('file')?.url;
  if (!url) {
    await interaction.reply({ content: 'Give a `url` or attach a `file`.', ephemeral: true });
    return;
  }

  // Downloading can take longer than Discord's 3s reply window
  await interaction.deferReply({ ephemeral: true });
  try {
    const limit = uploadLimitBytes(interaction.guild?.premiumTier ?? 0);
    const onAdded = (entry: GifCommand) => logGifAction(interaction.client, guildId, interaction.user.id, { kind: 'add', entry });
    const result = await addGifEntry(interaction.client.rest, guildId, key, url, interaction.user.id, limit, onAdded);
    await interaction.editReply(ADD_REPLIES[result](key));
  } catch (err) {
    await interaction.editReply(err instanceof MediaError ? err.message : 'Something went wrong saving that file.');
  }
}

async function handleRemove(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  if (!memberGifAccess(interaction.member, interaction.memberPermissions, guildId)) {
    await interaction.reply({ content: CONTRIBUTOR_DENIED, ephemeral: true });
    return;
  }

  const key = normalizeGifKey(interaction.options.getString('key', true));
  const onRemoved = (entries: GifCommand[]) => logGifAction(interaction.client, guildId, interaction.user.id, { kind: 'remove', entries });
  const number = interaction.options.getInteger('number');
  if (number) {
    const entry = await removeGifEntryByNumber(guildId, key, number, onRemoved);
    await interaction.reply({
      content: entry ? `Removed #${number} from **${key}** (<${entry.url}>).` : `**${key}** has no #${number}. Check \`/gif list\`.`,
      ephemeral: true,
    });
    return;
  }

  const url = interaction.options.getString('url');
  if (!url) {
    await interaction.reply({ content: 'Give a `number` from `/gif list` or a `url`.', ephemeral: true });
    return;
  }
  const removed = await removeGifEntry(guildId, key, url, onRemoved);
  if (removed.length > 0) {
    await interaction.reply({ content: `Removed media from **${key}**.`, ephemeral: true });
  } else {
    await interaction.reply({ content: `URL not found for key **${key}**.`, ephemeral: true });
  }
}

async function handleList(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  const key = normalizeGifKey(interaction.options.getString('key', true));
  const entries = listGifUrlsForKey(guildId, key);
  if (entries.length === 0) {
    await interaction.reply({ content: `No media registered for **${key}**.`, ephemeral: true });
    return;
  }

  const lines = entries.map((e, i) => `${i + 1}. ${e.file_path ? '📁 ' : ''}${e.url}`);
  const [first, ...rest] = chunkLines([`**${key}** (${entries.length} items, 📁 = saved copy):`, ...lines]);
  await interaction.reply({ content: first, ephemeral: true });
  for (const chunk of rest) await interaction.followUp({ content: chunk, ephemeral: true });
}

async function handleKeys(interaction: ChatInputCommandInteraction, guildId: string): Promise<void> {
  const keys = listGifKeys(guildId);
  if (keys.length === 0) {
    await interaction.reply({ content: 'No gif keys registered yet. Use `/gif add` to add some.', ephemeral: true });
    return;
  }

  await interaction.reply({ content: `**Registered keys:** ${keys.join(', ')}`, ephemeral: true });
}
