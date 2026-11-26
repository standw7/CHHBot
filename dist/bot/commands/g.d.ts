/**
 * `/g <key>`: the short way to post a gif (same as `/gif play` and `!key`). The key box
 * autocompletes from the server's gif keys, so new keys show up without re-registering.
 */
import { type ChatInputCommandInteraction } from 'discord.js';
import { autocomplete as gifKeyAutocomplete } from './gif.js';
export declare const data: import("discord.js").SlashCommandOptionsOnlyBuilder;
export declare function execute(interaction: ChatInputCommandInteraction): Promise<void>;
export declare const autocomplete: typeof gifKeyAutocomplete;
//# sourceMappingURL=g.d.ts.map