import { ChatInputCommandInteraction, type AutocompleteInteraction } from 'discord.js';
export declare const data: import("discord.js").SlashCommandSubcommandsOnlyBuilder;
/** Suggest registered keys as people type (for `add`, they can still type a new one). */
export declare function autocomplete(interaction: AutocompleteInteraction): Promise<void>;
export declare function execute(interaction: ChatInputCommandInteraction): Promise<void>;
/** Post a gif for `key`; shared by `/gif play name:<key>` and the per-key `/<key>` commands. */
export declare function playGif(interaction: ChatInputCommandInteraction, guildId: string, key: string): Promise<void>;
//# sourceMappingURL=gif.d.ts.map