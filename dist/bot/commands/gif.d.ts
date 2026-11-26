import { ChatInputCommandInteraction, type AutocompleteInteraction } from 'discord.js';
export declare const data: import("discord.js").SlashCommandSubcommandsOnlyBuilder;
/** Suggest registered keys as people type (for `add`, they can still type a new one). */
export declare function autocomplete(interaction: AutocompleteInteraction): Promise<void>;
export declare function execute(interaction: ChatInputCommandInteraction): Promise<void>;
//# sourceMappingURL=gif.d.ts.map