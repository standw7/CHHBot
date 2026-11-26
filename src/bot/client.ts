import {
  Client,
  Collection,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type SlashCommandBuilder,
} from 'discord.js';
import type { AppConfig } from '../config/environment.js';
import pino from 'pino';

import * as nextCmd from './commands/next.js';
import * as watchCmd from './commands/watch.js';
import * as replayCmd from './commands/replay.js';
import * as gifCmd from './commands/gif.js';
import * as gCmd from './commands/g.js';
import * as configCmd from './commands/config.js';
import * as statsCmd from './commands/stats.js';
import { prefixSlashCommands } from './commands/prefixCommands.js';

const logger = pino({ name: 'discord-client' });

interface Command {
  data: Pick<SlashCommandBuilder, 'name' | 'toJSON'>;
  execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
  autocomplete?: (interaction: AutocompleteInteraction) => Promise<void>;
}

const commands: Command[] = [
  nextCmd as Command,
  watchCmd as Command,
  replayCmd as Command,
  gifCmd as unknown as Command,
  gCmd as unknown as Command,
  configCmd as unknown as Command,
  statsCmd as Command,
  // Slash versions of the `!` commands (same handlers)
  ...(prefixSlashCommands as Command[]),
];

export function createClient(): Client {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.MessageContent,
    ],
    partials: [
      Partials.Message,
      Partials.Reaction,
      // messageReactionRemove carries no member payload; without this partial, removals by
      // uncached users are dropped (Tomato Town keeps its 🍅 count live on removals)
      Partials.User,
    ],
  });

  const commandCollection = new Collection<string, Command>();
  for (const cmd of commands) {
    commandCollection.set(cmd.data.name, cmd);
  }

  client.on('interactionCreate', async interaction => {
    if (interaction.isAutocomplete()) {
      const command = commandCollection.get(interaction.commandName);
      try {
        await command?.autocomplete?.(interaction);
      } catch (error) {
        // Usually the 3s window passing; Discord just shows no suggestions
        logger.debug({ error, command: interaction.commandName }, 'Autocomplete failed');
      }
      return;
    }
    if (!interaction.isChatInputCommand()) return;

    const command = commandCollection.get(interaction.commandName);
    if (!command) return;

    try {
      await command.execute(interaction);
    } catch (error) {
      logger.error({ error, command: interaction.commandName }, 'Command execution error');
      const reply = { content: 'Something went wrong executing that command.', ephemeral: true };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(reply);
      } else {
        await interaction.reply(reply);
      }
    }
  });

  return client;
}

export async function registerCommands(config: AppConfig): Promise<void> {
  const rest = new REST({ version: '10' }).setToken(config.discordToken);
  const commandData = commands.map(c => c.data.toJSON());

  try {
    if (config.discordGuildId) {
      // Guild commands update instantly (good for development)
      await rest.put(
        Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId),
        { body: commandData },
      );
      logger.info({ guildId: config.discordGuildId }, 'Registered guild slash commands');
    } else {
      // Global commands can take up to an hour to propagate
      await rest.put(
        Routes.applicationCommands(config.discordClientId),
        { body: commandData },
      );
      logger.info('Registered global slash commands');
    }
  } catch (error) {
    logger.error({ error }, 'Failed to register slash commands');
    throw error;
  }
}
