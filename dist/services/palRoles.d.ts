/**
 * Pal roles: three fun, mutually exclusive color roles members toggle with `!role <key>`.
 * Holding one removes the others; asking for the one you hold removes it (no pal role).
 * Tusky creates any missing ones directly under the Moderator role (or under its own top role
 * when there's no Moderator), Positivity highest, so the pal color beats the other member
 * colors but not the mods'. Existing pal roles are never moved, so admins can rearrange them.
 */
import type { Guild, Role } from 'discord.js';
export interface PalRole {
    key: string;
    name: string;
    color: number;
    emoji: string;
    aliases: readonly string[];
}
/** Highest first: that's also the order they're stacked in the role list. */
export declare const PAL_ROLES: readonly PalRole[];
/** `positivity`, `pos`, `Positivity Pal`, `green`, `violet`… → the pal role, or null. */
export declare function resolvePalRole(input: string): PalRole | null;
export interface PalToggle {
    add: PalRole | null;
    remove: PalRole[];
}
/** Holding the target turns it off; anything else switches to the target. Either way, one at most. */
export declare function planPalToggle(heldKeys: readonly string[], target: PalRole): PalToggle;
/**
 * The guild's pal roles by key, creating any that are missing (and stacking new ones under the
 * Moderator role). Throws if Tusky can't manage roles.
 */
export declare function ensurePalRoles(guild: Guild): Promise<Map<string, Role>>;
//# sourceMappingURL=palRoles.d.ts.map