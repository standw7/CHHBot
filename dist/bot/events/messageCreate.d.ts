import { Message } from 'discord.js';
import type { Client } from 'discord.js';
export declare function registerMessageHandler(client: Client): void;
/** Every built-in prefix command name, for "did you mean" suggestions. */
export declare const PREFIX_COMMANDS: readonly ["tusky", "help", "next", "watch", "replay", "stats", "gif", "feed", "sim", "gameday", "rewards", "follow", "unfollow", "following", "followers", "toi", "meter", "hsc", "player", "standings", "schedule", "hof", "remind", "reminders", "ask", "role", "emoji"];
/**
 * Run one prefix command. `args[0]` is the command name, like the split message content.
 * Slash commands call this too (via a Message-shaped adapter), so both share one code path.
 */
export declare function dispatchPrefixCommand(message: Message, command: string, args: string[]): Promise<void>;
//# sourceMappingURL=messageCreate.d.ts.map