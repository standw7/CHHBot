"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PAL_ROLES = void 0;
exports.resolvePalRole = resolvePalRole;
exports.planPalToggle = planPalToggle;
exports.ensurePalRoles = ensurePalRoles;
/** Highest first: that's also the order they're stacked in the role list. */
exports.PAL_ROLES = [
    { key: 'positivity', name: 'Positivity Pal', color: 0x4caf50, emoji: '🟢', aliases: ['pos', 'positive', 'green'] },
    { key: 'pragmatism', name: 'Pragmatism Pal', color: 0x787ba1, emoji: '🔵', aliases: ['prag', 'pragmatic', 'indigo', 'grayindigo', 'greyindigo', 'blue', 'grayblue', 'greyblue'] },
    { key: 'negativity', name: 'Negativity Pal', color: 0xb4975a, emoji: '🟡', aliases: ['neg', 'negative', 'gold', 'vegas', 'vegasgold'] }, // Golden Knights gold
];
const ANCHOR_ROLE_NAME = 'moderator';
/** `positivity`, `pos`, `Positivity Pal`, `green`, `gold`… → the pal role, or null. */
function resolvePalRole(input) {
    const q = input.toLowerCase().replace(/[^a-z]/g, '').replace(/pal$/, '');
    if (!q)
        return null;
    return exports.PAL_ROLES.find(p => p.key === q || p.aliases.includes(q) || (q.length >= 3 && p.key.startsWith(q))) ?? null;
}
/** Holding the target turns it off; anything else switches to the target. Either way, one at most. */
function planPalToggle(heldKeys, target) {
    const held = exports.PAL_ROLES.filter(p => heldKeys.includes(p.key));
    if (held.some(p => p.key === target.key))
        return { add: null, remove: held };
    return { add: target, remove: held };
}
const findRole = (guild, name) => guild.roles.cache.find(r => r.name.toLowerCase() === name.toLowerCase());
/**
 * The guild's pal roles by key, creating any that are missing (and stacking new ones under the
 * Moderator role). Throws if Tusky can't manage roles.
 */
async function ensurePalRoles(guild) {
    const roles = new Map();
    let created = false;
    for (const pal of exports.PAL_ROLES) {
        let role = findRole(guild, pal.name);
        if (!role) {
            role = await guild.roles.create({ name: pal.name, colors: { primaryColor: pal.color }, mentionable: false, reason: `Pal role for !role ${pal.key}` });
            created = true;
        }
        roles.set(pal.key, role);
    }
    if (created)
        await stackPalRoles(guild, roles);
    return roles;
}
/** Moves the pal roles, in order, to sit right under the anchor role. */
async function stackPalRoles(guild, roles) {
    const me = await guild.members.fetchMe();
    const top = me.roles.highest;
    const moderator = findRole(guild, ANCHOR_ROLE_NAME);
    let above = moderator && moderator.position < top.position ? moderator : top;
    for (const pal of exports.PAL_ROLES) {
        const role = roles.get(pal.key);
        await guild.roles.fetch(); // positions shift after every move
        const target = role.position < above.position ? above.position - 1 : above.position;
        const moved = await role.setPosition(target, { reason: 'Stack pal roles under Moderator' });
        roles.set(pal.key, moved);
        above = moved;
    }
}
//# sourceMappingURL=palRoles.js.map