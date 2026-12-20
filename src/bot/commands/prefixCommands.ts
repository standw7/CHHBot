/**
 * Slash versions of the prefix-only commands. Each one turns its options back into the `!`
 * arguments and runs the prefix handler through `runPrefixCommand`, so there's one code path.
 * Typing `/` in Discord lists these with descriptions; the people/player options autocomplete.
 */
import {
  PermissionFlagsBits,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
} from 'discord.js';
import { getGuildConfig } from '../../db/queries.js';
import { PAL_ROLES } from '../../services/palRoles.js';
import { EMOJI_ADD_PERMISSION } from '../../services/emojiAdd.js';
import { runPrefixCommand } from './prefixBridge.js';

export interface SlashCommand {
  data: { name: string; toJSON(): unknown };
  execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
  autocomplete?: (interaction: AutocompleteInteraction) => Promise<void>;
}

const words = (s: string | null | undefined) => (s ?? '').trim().split(/\s+/).filter(Boolean);
const ADMIN = PermissionFlagsBits.ManageGuild;

// --- Autocomplete helpers ---

/** Discord drops autocomplete answers after 3s; a cold roster fetch shouldn't make it error. */
function withTimeout<T>(p: Promise<T>, ms = 2000): Promise<T | null> {
  return Promise.race([p, new Promise<null>(resolve => setTimeout(() => resolve(null), ms))]);
}

async function respond(interaction: AutocompleteInteraction, names: string[]): Promise<void> {
  const q = interaction.options.getFocused().toLowerCase().trim();
  const ranked = names
    .filter(n => !q || n.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.toLowerCase().startsWith(q)) - Number(!b.toLowerCase().startsWith(q)));
  await interaction.respond([...new Set(ranked)].slice(0, 25).map(n => ({ name: n, value: n })));
}

async function rosterAutocomplete(interaction: AutocompleteInteraction): Promise<void> {
  const { loadFollowablePlayers } = await import('../../services/follows.js');
  const teamCode = getGuildConfig(interaction.guildId ?? '')?.primary_team ?? 'UTA';
  const players = (await withTimeout(loadFollowablePlayers(teamCode).catch(() => null))) ?? [];
  await respond(interaction, players.map(p => `${p.firstName} ${p.lastName}`));
}

// --- Commands ---

const help: SlashCommand = {
  data: new SlashCommandBuilder().setName('help').setDescription('Show every Tusky command'),
  execute: i => runPrefixCommand(i, ['help']),
};

const schedule: SlashCommand = {
  data: new SlashCommandBuilder().setName('schedule').setDescription('Upcoming games')
    .addIntegerOption(o => o.setName('games').setDescription('How many games (default 7)').setMinValue(1).setMaxValue(15)),
  execute: i => {
    const n = i.options.getInteger('games');
    return runPrefixCommand(i, ['schedule', ...(n ? [String(n)] : [])]);
  },
};

const player: SlashCommand = {
  data: new SlashCommandBuilder().setName('player').setDescription('Player stats, bio, and last 5 games')
    .addStringOption(o => o.setName('name').setDescription('Any NHL player (e.g. Keller)').setRequired(true).setAutocomplete(true)),
  execute: i => runPrefixCommand(i, ['player', ...words(i.options.getString('name', true))]),
  autocomplete: rosterAutocomplete,
};

const standings: SlashCommand = {
  data: new SlashCommandBuilder().setName('standings').setDescription('NHL standings')
    .addStringOption(o => o.setName('view').setDescription('Defaults to your conference playoff picture')
      .addChoices(
        { name: 'Our conference', value: 'conference' },
        { name: 'League (top 16)', value: 'league' },
        { name: 'Western Conference', value: 'west' },
        { name: 'Eastern Conference', value: 'east' },
      )),
  execute: i => {
    const view = i.options.getString('view');
    return runPrefixCommand(i, ['standings', ...(view && view !== 'conference' ? [view] : [])]);
  },
};

const PERSONAL_ROLES = new Set(['gameday', 'rewards']);

const role: SlashCommand = {
  data: new SlashCommandBuilder().setName('role').setDescription('Toggle a role on yourself (run it again to take it off)')
    .addStringOption(o => o.setName('role').setDescription('Pal roles: one at a time').setRequired(true)
      .addChoices(
        { name: 'Gameday pings', value: 'gameday' },
        { name: 'Rewards check-in reminders', value: 'rewards' },
        ...PAL_ROLES.map(p => ({ name: `${p.name} (name color)`, value: p.key })),
      )),
  execute: i => {
    const key = i.options.getString('role', true);
    return runPrefixCommand(i, ['role', key], { ephemeral: PERSONAL_ROLES.has(key) });
  },
};

const follow: SlashCommand = {
  data: new SlashCommandBuilder().setName('follow').setDescription('Get DMs about a player or a member')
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
        return runPrefixCommand(i, ['follow', `<@${user.id}>`], { ephemeral: true, users: [user] });
      }
      case 'block': return runPrefixCommand(i, ['follow', 'off'], { ephemeral: true });
      case 'allow': return runPrefixCommand(i, ['follow', 'on'], { ephemeral: true });
      default: return runPrefixCommand(i, ['follow', ...words(i.options.getString('name', true))], { ephemeral: true });
    }
  },
  autocomplete: rosterAutocomplete,
};

const unfollow: SlashCommand = {
  data: new SlashCommandBuilder().setName('unfollow').setDescription('Stop following a player or member')
    .addSubcommand(s => s.setName('player').setDescription('Stop DMs about a player')
      .addStringOption(o => o.setName('name').setDescription('A player you follow').setRequired(true).setAutocomplete(true)))
    .addSubcommand(s => s.setName('member').setDescription('Stop Hall of Fame DMs about a member')
      .addUserOption(o => o.setName('member').setDescription('Who to unfollow').setRequired(true))),
  execute: i => {
    if (i.options.getSubcommand() === 'member') {
      const user = i.options.getUser('member', true);
      return runPrefixCommand(i, ['unfollow', `<@${user.id}>`], { ephemeral: true, users: [user] });
    }
    return runPrefixCommand(i, ['unfollow', ...words(i.options.getString('name', true))], { ephemeral: true });
  },
  // Only the players this person already follows
  autocomplete: async i => {
    const { listFollows } = await import('../../db/queries.js');
    await respond(i, listFollows(i.user.id).map(f => f.playerName));
  },
};

const following: SlashCommand = {
  data: new SlashCommandBuilder().setName('following').setDescription('Who you follow'),
  execute: i => runPrefixCommand(i, ['following'], { ephemeral: true }),
};

const followers: SlashCommand = {
  data: new SlashCommandBuilder().setName('followers').setDescription('Who follows you'),
  execute: i => runPrefixCommand(i, ['followers'], { ephemeral: true }),
};

const remind: SlashCommand = {
  data: new SlashCommandBuilder().setName('remind').setDescription('Set or cancel a reminder')
    .addSubcommand(s => s.setName('me').setDescription('Set a reminder')
      .addStringOption(o => o.setName('when').setDescription('e.g. 30m, 2h, tomorrow 3pm, Mar 18 8pm').setRequired(true))
      .addStringOption(o => o.setName('message').setDescription('What to remind you about').setRequired(true))
      .addBooleanOption(o => o.setName('dm').setDescription('Send it as a DM instead of in this channel')))
    .addSubcommand(s => s.setName('cancel').setDescription('Cancel a reminder')
      .addIntegerOption(o => o.setName('id').setDescription('The id shown by /reminders').setRequired(true).setMinValue(1)))
    .addSubcommand(s => s.setName('help').setDescription('Time formats and examples')),
  execute: i => {
    switch (i.options.getSubcommand()) {
      case 'cancel': return runPrefixCommand(i, ['remind', 'cancel', String(i.options.getInteger('id', true))], { ephemeral: true });
      case 'help': return runPrefixCommand(i, ['remind', 'help'], { ephemeral: true });
      default: return runPrefixCommand(i, [
        'remind',
        ...words(i.options.getString('when', true)),
        ...words(i.options.getString('message', true)),
        ...(i.options.getBoolean('dm') ? ['--dm'] : []),
      ], { ephemeral: true });
    }
  },
};

const reminders: SlashCommand = {
  data: new SlashCommandBuilder().setName('reminders').setDescription('List your reminders'),
  execute: i => runPrefixCommand(i, ['reminders'], { ephemeral: true }),
};

// Hidden from members without Create Expressions (one bit: Discord requires all bits set); the handler checks too
const emoji: SlashCommand = {
  data: new SlashCommandBuilder().setName('emoji').setDescription('Add a server emoji')
    .setDefaultMemberPermissions(EMOJI_ADD_PERMISSION)
    .addSubcommand(s => s.setName('add').setDescription('Add an image (or copy an emoji) as a new server emoji')
      .addStringOption(o => o.setName('key').setDescription('The new emoji\'s name, e.g. :bluefire:').setRequired(true).setMaxLength(100))
      .addAttachmentOption(o => o.setName('image').setDescription('PNG, JPEG, GIF, WebP or AVIF up to 10 MB, shrunk to fit (or pick a custom emoji as the key)'))),
  execute: i => {
    const image = i.options.getAttachment('image');
    return runPrefixCommand(i, ['emoji', 'add', i.options.getString('key', true).trim()], { attachments: image ? [image] : [] });
  },
};

// --- Admin (hidden from members without Manage Server; the handlers check too) ---

/** Admin commands keep their `!` sub-syntax in one free-text option. */
function adminPassthrough(name: string, description: string, argsHelp: string): SlashCommand {
  return {
    data: new SlashCommandBuilder().setName(name).setDescription(description)
      .setDefaultMemberPermissions(ADMIN)
      .addStringOption(o => o.setName('args').setDescription(argsHelp)),
    execute: i => runPrefixCommand(i, [name, ...words(i.options.getString('args'))]),
  };
}

const gameArg = (name: string, description: string): SlashCommand => ({
  data: new SlashCommandBuilder().setName(name).setDescription(description)
    .setDefaultMemberPermissions(ADMIN)
    .addStringOption(o => o.setName('game').setDescription('A game id; defaults to the last completed game')),
  execute: i => runPrefixCommand(i, [name, i.options.getString('game')?.trim() || 'last']),
});

const sim: SlashCommand = {
  data: new SlashCommandBuilder().setName('sim').setDescription('Run a test game simulation (admin)')
    .setDefaultMemberPermissions(ADMIN)
    .addBooleanOption(o => o.setName('reset').setDescription('Reset simulation data instead of running')),
  execute: i => runPrefixCommand(i, ['sim', ...(i.options.getBoolean('reset') ? ['reset'] : [])]),
};

const hsc: SlashCommand = {
  data: new SlashCommandBuilder().setName('hsc').setDescription('Post the latest HSC impact card (admin)')
    .setDefaultMemberPermissions(ADMIN),
  execute: i => runPrefixCommand(i, ['hsc']),
};

export const prefixSlashCommands: SlashCommand[] = [
  help, schedule, player, standings, role,
  follow, unfollow, following, followers, remind, reminders, emoji,
  sim, hsc,
  gameArg('toi', 'Post the time-on-ice chart and lines (admin)'),
  gameArg('meter', 'Post the deserve-to-win meter (admin)'),
  adminPassthrough('feed', 'Manage news feeds (admin)', 'add <url> [label] | remove <label> | list | status | check [label] | reset <label>'),
  adminPassthrough('hof', 'Hall of Fame settings (admin)', 'threshold <n> | update | scan <YYYY-MM-DD> [go]'),
  adminPassthrough('ask', 'Manage Ask Tusky canned answers (admin)', 'add <trigger> => <response> | list | remove <id> | misses'),
];
