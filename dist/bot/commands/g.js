"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.autocomplete = exports.data = void 0;
exports.execute = execute;
/**
 * `/g <key>`: the short way to post a gif (same as `/gif play` and `!key`). The key box
 * autocompletes from the server's gif keys, so new keys show up without re-registering.
 */
const discord_js_1 = require("discord.js");
const media_js_1 = require("../../services/media.js");
const gif_js_1 = require("./gif.js");
exports.data = new discord_js_1.SlashCommandBuilder()
    .setName('g')
    .setDescription('Post a gif: start typing its name')
    .addStringOption(opt => opt.setName('key').setDescription('The gif key (e.g. goal, yams)').setRequired(true).setAutocomplete(true))
    .addIntegerOption(opt => opt.setName('number').setDescription('A specific one: its number in /gif list').setMinValue(1));
async function execute(interaction) {
    if (!interaction.guildId) {
        await interaction.reply({ content: 'This command can only be used in a server.', flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    await (0, gif_js_1.playGif)(interaction, interaction.guildId, (0, media_js_1.normalizeGifKey)(interaction.options.getString('key', true)));
}
exports.autocomplete = gif_js_1.autocomplete;
//# sourceMappingURL=g.js.map