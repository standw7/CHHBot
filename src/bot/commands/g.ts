/**
 * `/g <key>`: the short way to post a gif (same as `/gif play` and `!key`). The key box
 * autocompletes from the server's gif keys, so new keys show up without re-registering.
 */
import { MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { normalizeGifKey } from '../../services/media.js';
import { autocomplete as gifKeyAutocomplete, playGif } from './gif.js';

export const data = new SlashCommandBuilder()
  .setName('g')
  .setDescription('Post a gif: start typing its name')
  .addStringOption(opt => opt.setName('key').setDescription('The gif key (e.g. goal, yams)').setRequired(true).setAutocomplete(true))
  .addIntegerOption(opt => opt.setName('number').setDescription('A specific one: its number in /gif list').setMinValue(1));

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  if (!interaction.guildId) {
    await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
    return;
  }
  await playGif(interaction, interaction.guildId, normalizeGifKey(interaction.options.getString('key', true)));
}

export const autocomplete = gifKeyAutocomplete;
