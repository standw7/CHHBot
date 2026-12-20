import { type Attachment, type ChatInputCommandInteraction, type User } from 'discord.js';
export interface BridgeOptions {
    /** Only the person who ran it sees the replies (personal stuff: follows, reminders, toggles). */
    ephemeral?: boolean;
    /** Users picked in a slash option; the prefix handlers read them from `message.mentions`. */
    users?: User[];
    /** Files from a slash attachment option; the prefix handlers read them from `message.attachments`. */
    attachments?: Attachment[];
}
/**
 * Run a prefix command for a slash interaction, so `/standings league` and `!standings league`
 * share one handler. The handler gets a Message-shaped object: its `reply()` and
 * `channel.send()` both answer the interaction (first call fills the deferred reply, later
 * ones are follow-ups), so the "Tusky used /x" header sits on whatever it posts.
 */
export declare function runPrefixCommand(interaction: ChatInputCommandInteraction, args: string[], opts?: BridgeOptions): Promise<void>;
//# sourceMappingURL=prefixBridge.d.ts.map