import {
  Collection,
  type Attachment,
  MessageFlags,
  type ChatInputCommandInteraction,
  type InteractionEditReplyOptions,
  type InteractionReplyOptions,
  type Message,
  type MessageCreateOptions,
  type User,
} from 'discord.js';
import pino from 'pino';
import { dispatchPrefixCommand } from '../events/messageCreate.js';

const logger = pino({ name: 'prefix-bridge' });

export interface BridgeOptions {
  /** Only the person who ran it sees the replies (personal stuff: follows, reminders, toggles). */
  ephemeral?: boolean;
  /** Users picked in a slash option; the prefix handlers read them from `message.mentions`. */
  users?: User[];
  /** Files from a slash attachment option; the prefix handlers read them from `message.attachments`. */
  attachments?: Attachment[];
}

type Payload = string | MessageCreateOptions;

/**
 * Run a prefix command for a slash interaction, so `/standings league` and `!standings league`
 * share one handler. The handler gets a Message-shaped object: its `reply()` and
 * `channel.send()` both answer the interaction (first call fills the deferred reply, later
 * ones are follow-ups), so the "Tusky used /x" header sits on whatever it posts.
 */
export async function runPrefixCommand(
  interaction: ChatInputCommandInteraction,
  args: string[],
  opts: BridgeOptions = {},
): Promise<void> {
  if (!interaction.inCachedGuild()) {
    await interaction.reply({ content: 'This command can only be used in a server.', flags: MessageFlags.Ephemeral });
    return;
  }
  const ephemeral = opts.ephemeral ?? false;
  await interaction.deferReply(ephemeral ? { flags: MessageFlags.Ephemeral } : {});

  const realChannel = interaction.channel;
  let answered = false;

  const send = async (payload: Payload): Promise<Message> => {
    const body = typeof payload === 'string' ? { content: payload } : payload;
    try {
      if (!answered) {
        answered = true;
        return await interaction.editReply(body as InteractionEditReplyOptions);
      }
      return await interaction.followUp({
        ...(body as InteractionReplyOptions),
        ...(ephemeral ? { flags: MessageFlags.Ephemeral } : {}),
      } as InteractionReplyOptions);
    } catch (error) {
      // The interaction token expires after 15 minutes (long `hof scan`s); keep posting publicly
      if (!ephemeral && realChannel?.isSendable()) return realChannel.send(body);
      throw error;
    }
  };

  const channel = new Proxy((realChannel ?? { id: interaction.channelId }) as object, {
    get(target, prop) {
      if (prop === 'send') return send;
      if (prop === 'isSendable') return () => true;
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
    mentions: { users: new Collection((opts.users ?? []).map(u => [u.id, u])) },
    attachments: new Collection((opts.attachments ?? []).map(a => [a.id, a])),
    reference: null,
    reply: send,
    fetchReference: () => Promise.reject(new Error('Slash commands have no referenced message')),
  } as unknown as Message<true>;

  try {
    await dispatchPrefixCommand(message, command, args);
    if (!answered) await interaction.deleteReply().catch(() => {});
  } catch (error) {
    logger.error({ error, command }, 'Slash→prefix command error');
    await send(`Something went wrong with \`/${command}\`. Check bot logs.`).catch(() => {});
  }
}
