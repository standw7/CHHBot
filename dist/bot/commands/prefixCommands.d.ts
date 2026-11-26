/**
 * Slash versions of the prefix-only commands. Each one turns its options back into the `!`
 * arguments and runs the prefix handler through `runPrefixCommand`, so there's one code path.
 * Typing `/` in Discord lists these with descriptions; the people/player options autocomplete.
 */
import { type AutocompleteInteraction, type ChatInputCommandInteraction } from 'discord.js';
export interface SlashCommand {
    data: {
        name: string;
        toJSON(): unknown;
    };
    execute: (interaction: ChatInputCommandInteraction) => Promise<void>;
    autocomplete?: (interaction: AutocompleteInteraction) => Promise<void>;
}
export declare const prefixSlashCommands: SlashCommand[];
//# sourceMappingURL=prefixCommands.d.ts.map