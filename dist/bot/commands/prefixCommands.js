"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.prefixSlashCommands = void 0;
/**
 * Slash versions of the prefix-only commands. Each one turns its options back into the `!`
 * arguments and runs the prefix handler through `runPrefixCommand`, so there's one code path.
 * Typing `/` in Discord lists these with descriptions; the people/player options autocomplete.
 */
const discord_js_1 = require("discord.js");
const queries_js_1 = require("../../db/queries.js");
const palRoles_js_1 = require("../../services/palRoles.js");
const emojiAdd_js_1 = require("../../services/emojiAdd.js");
const prefixBridge_js_1 = require("./prefixBridge.js");
const words = (s) => (s ?? '').trim().split(/\s+/).filter(Boolean);
const ADMIN = discord_js_1.PermissionFlagsBits.ManageGuild;
// --- Autocomplete helpers ---
/** Discord drops autocomplete answers after 3s; a cold roster fetch shouldn't make it error. */
function withTimeout(p, ms = 2000) {
    return Promise.race([p, new Promise(resolve => setTimeout(() => resolve(null), ms))]);
}
async function respond(interaction, names) {
    const q = interaction.options.getFocused().toLowerCase().trim();
    const ranked = names
        .filter(n => !q || n.toLowerCase().includes(q))
        .sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)));
    await interaction.respond([...new Set(ranked)].slice(0, 25).map(n => ({ name: n, value: n })));
}
async function rosterAutocomplete(interaction) {
    const { loadFollowablePlayers } = await import('../../services/follows.js');
    const teamCode = (0, queries_js_1.getGuildConfig)(interaction.guildId ?? '')?.primary_team ?? 'UTA';
    const players = (await withTimeout(loadFollowablePlayers(teamCode).catch(() => null))) ?? [];
    await respond(interaction, players.map(p => `${p.firstName} ${p.lastName}`));
}
// --- Commands ---
const help = {
    data: new discord_js_1.SlashCommandBuilder().setName('help').setDescription('Show every Tusky command'),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, ['help']),
};
const schedule = {
    data: new discord_js_1.SlashCommandBuilder().setName('schedule').setDescription('Upcoming games')
        .addIntegerOption(o => o.setName('games').setDescription('How many games (default 7)').setMinValue(1).setMaxValue(15)),
    execute: i => {
        const n = i.options.getInteger('games');
        return (0, prefixBridge_js_1.runPrefixCommand)(i, ['schedule', ...(n ? [String(n)] : [])]);
    },
};
const player = {
    data: new discord_js_1.SlashCommandBuilder().setName('player').setDescription('Player stats, bio, and last 5 games')
        .addStringOption(o => o.setName('name').setDescription('Any NHL player (e.g. Keller)').setRequired(true).setAutocomplete(true)),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, ['player', ...words(i.options.getString('name', true))]),
    autocomplete: rosterAutocomplete,
};
const standings = {
    data: new discord_js_1.SlashCommandBuilder().setName('standings').setDescription('NHL standings')
        .addStringOption(o => o.setName('view').setDescription('Defaults to your conference playoff picture')
        .addChoices({ name: 'Our conference', value: 'conference' }, { name: 'League (top 16)', value: 'league' }, { name: 'Western Conference', value: 'west' }, { name: 'Eastern Conference', value: 'east' })),
    execute: i => {
        const view = i.options.getString('view');
        return (0, prefixBridge_js_1.runPrefixCommand)(i, ['standings', ...(view && view !== 'conference' ? [view] : [])]);
    },
};
const PERSONAL_ROLES = new Set(['gameday', 'rewards']);
const role = {
    data: new discord_js_1.SlashCommandBuilder().setName('role').setDescription('Toggle a role on yourself (run it again to take it off)')
        .addStringOption(o => o.setName('role').setDescription('Pal roles: one at a time').setRequired(true)
        .addChoices({ name: 'Gameday pings', value: 'gameday' }, { name: 'Rewards check-in reminders', value: 'rewards' }, ...palRoles_js_1.PAL_ROLES.map(p => ({ name: `${p.name} (name color)`, value: p.key })))),
    execute: i => {
        const key = i.options.getString('role', true);
        return (0, prefixBridge_js_1.runPrefixCommand)(i, ['role', key], { ephemeral: PERSONAL_ROLES.has(key) });
    },
};
const follow = {
    data: new discord_js_1.SlashCommandBuilder().setName('follow').setDescription('Get DMs about a player or a member')
        .addSubcommand(s => s.setName('player').setDescription('DM me when a Utah player scores, assists, or is first star')
        .addStringOption(o => o.setName('name').setDescription('Name or number').setRequired(true).setAutocomplete(true)))
        .addSubcommand(s => s.setName('member').setDescription('DM me when their post makes the Hall of Fame')
        .addUserOption(o => o.setName('member').setDescription('Who to follow').setRequired(true)))
        .addSubcommand(s => s.setName('block').setDescription('Stop people from following you (removes current followers)'))
        .addSubcommand(s => s.setName('allow').setDescription('Let people follow you again')),
    execute: i => {
        switch (i.options.getSubcommand()) {
            case 'member': {
                const user = i.options.getUser('member', true);
                return (0, prefixBridge_js_1.runPrefixCommand)(i, ['follow', `<@${user.id}>`], { ephemeral: true, users: [user] });
            }
            case 'block': return (0, prefixBridge_js_1.runPrefixCommand)(i, ['follow', 'off'], { ephemeral: true });
            case 'allow': return (0, prefixBridge_js_1.runPrefixCommand)(i, ['follow', 'on'], { ephemeral: true });
            default: return (0, prefixBridge_js_1.runPrefixCommand)(i, ['follow', ...words(i.options.getString('name', true))], { ephemeral: true });
        }
    },
    autocomplete: rosterAutocomplete,
};
const unfollow = {
    data: new discord_js_1.SlashCommandBuilder().setName('unfollow').setDescription('Stop following a player or member')
        .addSubcommand(s => s.setName('player').setDescription('Stop DMs about a player')
        .addStringOption(o => o.setName('name').setDescription('A player you follow').setRequired(true).setAutocomplete(true)))
        .addSubcommand(s => s.setName('member').setDescription('Stop Hall of Fame DMs about a member')
        .addUserOption(o => o.setName('member').setDescription('Who to unfollow').setRequired(true))),
    execute: i => {
        if (i.options.getSubcommand() === 'member') {
            const user = i.options.getUser('member', true);
            return (0, prefixBridge_js_1.runPrefixCommand)(i, ['unfollow', `<@${user.id}>`], { ephemeral: true, users: [user] });
        }
        return (0, prefixBridge_js_1.runPrefixCommand)(i, ['unfollow', ...words(i.options.getString('name', true))], { ephemeral: true });
    },
    // Only the players this person already follows
    autocomplete: async (i) => {
        const { listFollows } = await import('../../db/queries.js');
        await respond(i, listFollows(i.user.id).map(f => f.playerName));
    },
};
const following = {
    data: new discord_js_1.SlashCommandBuilder().setName('following').setDescription('Who you follow'),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, ['following'], { ephemeral: true }),
};
const followers = {
    data: new discord_js_1.SlashCommandBuilder().setName('followers').setDescription('Who follows you'),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, ['followers'], { ephemeral: true }),
};
const remind = {
    data: new discord_js_1.SlashCommandBuilder().setName('remind').setDescription('Set or cancel a reminder')
        .addSubcommand(s => s.setName('me').setDescription('Set a reminder')
        .addStringOption(o => o.setName('when').setDescription('e.g. 30m, 2h, tomorrow 3pm, Mar 18 8pm').setRequired(true))
        .addStringOption(o => o.setName('message').setDescription('What to remind you about').setRequired(true))
        .addBooleanOption(o => o.setName('dm').setDescription('Send it as a DM instead of in this channel')))
        .addSubcommand(s => s.setName('cancel').setDescription('Cancel a reminder')
        .addIntegerOption(o => o.setName('id').setDescription('The id shown by /reminders').setRequired(true).setMinValue(1)))
        .addSubcommand(s => s.setName('help').setDescription('Time formats and examples')),
    execute: i => {
        switch (i.options.getSubcommand()) {
            case 'cancel': return (0, prefixBridge_js_1.runPrefixCommand)(i, ['remind', 'cancel', String(i.options.getInteger('id', true))], { ephemeral: true });
            case 'help': return (0, prefixBridge_js_1.runPrefixCommand)(i, ['remind', 'help'], { ephemeral: true });
            default: return (0, prefixBridge_js_1.runPrefixCommand)(i, [
                'remind',
                ...words(i.options.getString('when', true)),
                ...words(i.options.getString('message', true)),
                ...(i.options.getBoolean('dm') ? ['--dm'] : []),
            ], { ephemeral: true });
        }
    },
};
const reminders = {
    data: new discord_js_1.SlashCommandBuilder().setName('reminders').setDescription('List your reminders'),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, ['reminders'], { ephemeral: true }),
};
// Hidden from members without Create Expressions (one bit: Discord requires all bits set); the handler checks too
const emoji = {
    data: new discord_js_1.SlashCommandBuilder().setName('emoji').setDescription('Add a server emoji')
        .setDefaultMemberPermissions(emojiAdd_js_1.EMOJI_ADD_PERMISSION)
        .addSubcommand(s => s.setName('add').setDescription('Add an image (or copy an emoji) as a new server emoji')
        .addStringOption(o => o.setName('key').setDescription('The new emoji\'s name, e.g. :bluefire:').setRequired(true).setMaxLength(100))
        .addAttachmentOption(o => o.setName('image').setDescription('PNG, JPEG, GIF, WebP or AVIF up to 10 MB, shrunk to fit (or pick a custom emoji as the key)'))),
    execute: i => {
        const image = i.options.getAttachment('image');
        return (0, prefixBridge_js_1.runPrefixCommand)(i, ['emoji', 'add', i.options.getString('key', true).trim()], { attachments: image ? [image] : [] });
    },
};
// --- Admin (hidden from members without Manage Server; the handlers check too) ---
/** Admin commands keep their `!` sub-syntax in one free-text option. */
function adminPassthrough(name, description, argsHelp) {
    return {
        data: new discord_js_1.SlashCommandBuilder().setName(name).setDescription(description)
            .setDefaultMemberPermissions(ADMIN)
            .addStringOption(o => o.setName('args').setDescription(argsHelp)),
        execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, [name, ...words(i.options.getString('args'))]),
    };
}
const gameArg = (name, description) => ({
    data: new discord_js_1.SlashCommandBuilder().setName(name).setDescription(description)
        .setDefaultMemberPermissions(ADMIN)
        .addStringOption(o => o.setName('game').setDescription('A game id; defaults to the last completed game')),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, [name, i.options.getString('game')?.trim() || 'last']),
});
const sim = {
    data: new discord_js_1.SlashCommandBuilder().setName('sim').setDescription('Run a test game simulation (admin)')
        .setDefaultMemberPermissions(ADMIN)
        .addBooleanOption(o => o.setName('reset').setDescription('Reset simulation data instead of running')),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, ['sim', ...(i.options.getBoolean('reset') ? ['reset'] : [])]),
};
const hsc = {
    data: new discord_js_1.SlashCommandBuilder().setName('hsc').setDescription('Post the latest HSC impact card (admin)')
        .setDefaultMemberPermissions(ADMIN),
    execute: i => (0, prefixBridge_js_1.runPrefixCommand)(i, ['hsc']),
};
exports.prefixSlashCommands = [
    help, schedule, player, standings, role,
    follow, unfollow, following, followers, remind, reminders, emoji,
    sim, hsc,
    gameArg('toi', 'Post the time-on-ice chart and lines (admin)'),
    gameArg('meter', 'Post the deserve-to-win meter (admin)'),
    adminPassthrough('feed', 'Manage news feeds (admin)', 'add <url> [label] | remove <label> | list | status | check [label] | reset <label>'),
    adminPassthrough('hof', 'Hall of Fame settings (admin)', 'threshold <n> | update | scan <YYYY-MM-DD> [go]'),
    adminPassthrough('ask', 'Manage Ask Tusky canned answers (admin)', 'add <trigger> => <response> | list | remove <id> | misses'),
];
//# sourceMappingURL=prefixCommands.js.map