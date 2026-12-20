"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runPrefixCommand = runPrefixCommand;
const discord_js_1 = require("discord.js");
const pino_1 = __importDefault(require("pino"));
const messageCreate_js_1 = require("../events/messageCreate.js");
const logger = (0, pino_1.default)({ name: 'prefix-bridge' });
/**
 * Run a prefix command for a slash interaction, so `/standings league` and `!standings league`
 * share one handler. The handler gets a Message-shaped object: its `reply()` and
 * `channel.send()` both answer the interaction (first call fills the deferred reply, later
 * ones are follow-ups), so the "Tusky used /x" header sits on whatever it posts.
 */
async function runPrefixCommand(interaction, args, opts = {}) {
    if (!interaction.inCachedGuild()) {
        await interaction.reply({ content: 'This command can only be used in a server.', flags: discord_js_1.MessageFlags.Ephemeral });
        return;
    }
    const ephemeral = opts.ephemeral ?? false;
    await interaction.deferReply(ephemeral ? { flags: discord_js_1.MessageFlags.Ephemeral } : {});
    const realChannel = interaction.channel;
    let answered = false;
    const send = async (payload) => {
        const body = typeof payload === 'string' ? { content: payload } : payload;
        try {
            if (!answered) {
                answered = true;
                return await interaction.editReply(body);
            }
            return await interaction.followUp({
                ...body,
                ...(ephemeral ? { flags: discord_js_1.MessageFlags.Ephemeral } : {}),
            });
        }
        catch (error) {
            // The interaction token expires after 15 minutes (long `hof scan`s); keep posting publicly
            if (!ephemeral && realChannel?.isSendable())
                return realChannel.send(body);
            throw error;
        }
    };
    const channel = new Proxy((realChannel ?? { id: interaction.channelId }), {
        get(target, prop) {
            if (prop === 'send')
                return send;
            if (prop === 'isSendable')
                return () => true;
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    const command = args[0];
    const message = {
        id: interaction.id,
        content: `!${args.join(' ')}`,
        author: interaction.user,
        member: interaction.member,
        guild: interaction.guild,
        guildId: interaction.guildId,
        channel,
        channelId: interaction.channelId,
        client: interaction.client,
        mentions: { users: new discord_js_1.Collection((opts.users ?? []).map(u => [u.id, u])) },
        attachments: new discord_js_1.Collection((opts.attachments ?? []).map(a => [a.id, a])),
        reference: null,
        reply: send,
        fetchReference: () => Promise.reject(new Error('Slash commands have no referenced message')),
    };
    try {
        await (0, messageCreate_js_1.dispatchPrefixCommand)(message, command, args);
        if (!answered)
            await interaction.deleteReply().catch(() => { });
    }
    catch (error) {
        logger.error({ error, command }, 'Slash→prefix command error');
        await send(`Something went wrong with \`/${command}\`. Check bot logs.`).catch(() => { });
    }
}
//# sourceMappingURL=prefixBridge.js.map