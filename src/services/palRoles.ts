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
export const PAL_ROLES: readonly PalRole[] = [
  { key: 'positivity', name: 'Positivity Pal', color: 0x4caf50, emoji: '🟢', aliases: ['pos', 'positive', 'green'] },
  { key: 'pragmatism', name: 'Pragmatism Pal', color: 0x787ba1, emoji: '🔵', aliases: ['prag', 'pragmatic', 'indigo', 'grayindigo', 'greyindigo', 'blue', 'grayblue', 'greyblue'] },
  { key: 'negativity', name: 'Negativity Pal', color: 0xb4975a, emoji: '🟡', aliases: ['neg', 'negative', 'gold', 'vegas', 'vegasgold'] }, // Golden Knights gold
];

const ANCHOR_ROLE_NAME = 'moderator';

/** `positivity`, `pos`, `Positivity Pal`, `green`, `gold`… → the pal role, or null. */
export function resolvePalRole(input: string): PalRole | null {
  const q = input.toLowerCase().replace(/[^a-z]/g, '').replace(/pal$/, '');
  if (!q) return null;
  return PAL_ROLES.find(p => p.key === q || p.aliases.includes(q) || (q.length >= 3 && p.key.startsWith(q))) ?? null;
}

export interface PalToggle {
  add: PalRole | null;
  remove: PalRole[];
}

/** Holding the target turns it off; anything else switches to the target. Either way, one at most. */
export function planPalToggle(heldKeys: readonly string[], target: PalRole): PalToggle {
  const held = PAL_ROLES.filter(p => heldKeys.includes(p.key));
  if (held.some(p => p.key === target.key)) return { add: null, remove: held };
  return { add: target, remove: held };
}

const findRole = (guild: Guild, name: string): Role | undefined =>
  guild.roles.cache.find(r => r.name.toLowerCase() === name.toLowerCase());

/**
 * The guild's pal roles by key, creating any that are missing (and stacking new ones under the
 * Moderator role). Throws if Tusky can't manage roles.
 */
export async function ensurePalRoles(guild: Guild): Promise<Map<string, Role>> {
  const roles = new Map<string, Role>();
  let created = false;
  for (const pal of PAL_ROLES) {
    let role = findRole(guild, pal.name);
    if (!role) {
      role = await guild.roles.create({ name: pal.name, colors: { primaryColor: pal.color }, mentionable: false, reason: `Pal role for !role ${pal.key}` });
      created = true;
    }
    roles.set(pal.key, role);
  }
  if (created) await stackPalRoles(guild, roles);
  return roles;
}

/** Moves the pal roles, in order, to sit right under the anchor role. */
async function stackPalRoles(guild: Guild, roles: Map<string, Role>): Promise<void> {
  const me = await guild.members.fetchMe();
  const top = me.roles.highest;
  const moderator = findRole(guild, ANCHOR_ROLE_NAME);
  let above: Role = moderator && moderator.position < top.position ? moderator : top;
  for (const pal of PAL_ROLES) {
    const role = roles.get(pal.key)!;
    await guild.roles.fetch(); // positions shift after every move
    const target = role.position < above.position ? above.position - 1 : above.position;
    const moved = await role.setPosition(target, { reason: 'Stack pal roles under Moderator' });
    roles.set(pal.key, moved);
    above = moved;
  }
}
