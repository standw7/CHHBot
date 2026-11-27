"use strict";
// Ask Tusky data migrations, kept apart from database.ts so they can be tested against any
// SQLite driver with the better-sqlite3 prepare/run/exec shape (tests use node:sqlite).
Object.defineProperty(exports, "__esModule", { value: true });
exports.ASK_NICKNAMES_SCHEMA = exports.ASK_PRESET_TEXT_FIXES = void 0;
exports.fixSeededAskPresets = fixSeededAskPresets;
/**
 * Rewrites of seeded starter preset responses, applied in order: first the ones that called
 * Tusky a walrus (Tusky is a woolly mammoth, the team mascot), then the Nov 2026 switch from a
 * dry voice to a chirpy hockey-player one. Old text → new text, frozen here: these are the exact
 * strings seeded into ask_presets, so rows an admin added or edited are never touched.
 */
exports.ASK_PRESET_TEXT_FIXES = [
    ['Fair. I am a walrus with a Wi-Fi connection.', 'Fair. I am a woolly mammoth with a Wi-Fi connection.'],
    ['I am a bot. A walrus-shaped one.', 'I am a bot. A mammoth-shaped one.'],
    // Nov 2026: hockey-player voice (chirps back at insults). Runs after the walrus fixes, so
    // a row still holding the walrus text moves through both in one pass.
    ["Hello. Ask me something about the Mammoth.", "Yo. Lace em up and ask me something about the Mammoth."],
    ["Hi. I answer hockey questions. That is the whole bit.", "Hey bud. Hockey questions only, that's my whole shift."],
    ["Present. What do you need?", "On the ice and ready. Whatcha need?"],
    ["You rang?", "You rang? I was in the film room."],
    ["Here.", "Here. Fresh tape on the twig, let's go."],
    ["Awake. Mostly.", "Awake. Pregame nap ran a little long."],
    ["Sure.", "No problem, bud."],
    ["Any time. Within reason.", "Anytime. Giving it 110, like always."],
    ["That is what I am here for. That and goal cards.", "That's what I'm here for. That and goal cards."],
    ["I know.", "Appreciate ya, bud."],
    ["Noted. I will put it in my file.", "That's going on the locker room whiteboard."],
    ["Thank you. Please tell the refs.", "Thanks. Tell the refs, they never give me the call."],
    ["Feedback received. Filed under later.", "Big talk from someone who skates on their ankles."],
    ["Fair. I am a woolly mammoth with a Wi-Fi connection.", "Bold chirp from someone who still can't lift the puck."],
    ["I will raise it with management. Management is also me.", "Lotta chirping from the press box. Lace up and come say that on the ice."],
    ["I am Tusky, this server's bot. I post goal cards, track games, and answer Mammoth, hockey, and Clean Hits questions. `!help` has the rest.", "I'm Tusky, this server's bot and a woolly mammoth with soft hands. I post goal cards, track games, and answer Mammoth, hockey, and Clean Hits questions. `!help` has the rest."],
    ["Tusks up.", "TUSKS UP! 🦣"],
    ["Tusks up. Hydrate.", "Tusks up! Let's get the boys rolling."],
    ["Go Mammoth. Calmly, but with conviction.", "Go Mammoth! Bang the glass, make some noise."],
    ["I do not predict. I report. `!standings` is the report.", "One game at a time, bud. `!standings` has the picture."],
    ["Too early for me to promise anything. `!standings` shows the current damage.", "Gotta take it one shift at a time. `!standings` shows where we're at."],
    ["Depends who you ask. `!stats points` has the receipts.", "Can't single anyone out, it's a team game. `!stats points` has the receipts though."],
    ["I do not do rankings. I do `!stats points`.", "Every guy in that room matters. But `!stats points` doesn't lie."],
    ["I have filed a complaint. It went where they all go.", "Zebras are blind again. Somebody get them new glasses."],
    ["The refs have been notified. They did not respond.", "Hey ref, you're missing a great game."],
    ["Agreed. Officially, I have no comment.", "Not getting fined over this one. But yeah. Brutal."],
    ["That is nice. I love a clean zone entry.", "Love ya too. Almost as much as a clean zone entry."],
    ["Appreciated. Keep it together during the third period.", "Right back at ya. Now keep it together in the third."],
    ["Pong.", "Pong. Tape to tape."],
    ["Pong. Still here.", "Pong. Still out here grinding."],
    ["{crew_role}. Direct complaints accordingly.", "{crew_role}. Chirp them, not me."],
    ["Fine. Waiting for puck drop.", "Feeling good, legs are fresh. Just waiting on puck drop."],
    ["Operational.", "Can't complain. Well, I can. Ask me about the refs."],
    ["Same as always. Watching the standings.", "Grinding. Watching the standings like a hawk."],
    ["Good night. The standings will still be there tomorrow.", "Night, bud. Standings will still be there tomorrow."],
    ["Night.", "Night. Get your recovery in."],
    ["I am a bot. A mammoth-shaped one.", "Bot, yeah. A mammoth-shaped one with soft hands."],
    ["Bot. Hockey-specific. No feelings, strong opinions about icing.", "Bot. Hockey-specific. No feelings, real strong opinions about icing."],
    ["Old enough to remember the Utah Hockey Club name.", "Old enough to remember the Utah Hockey Club days. Grizzled vet."],
    ["The Utah Mammoth. I was built for this.", "The Utah Mammoth. Bleed the colors, baby."],
    ["Utah. It is in my contract.", "Utah. It's in my contract and in my heart."],
    ["Someone in this server with a laptop and too much free time. I do not name names.", "Someone in this server with a laptop and too much free time. I don't rat on teammates."],
    ["It is fine.", "All good, bud. Shake it off."],
    ["Forgiven. Probably.", "Forgiven. Don't let it happen again."],
    ["Noted.", "Boo all you want, I'm still on the ice."],
    ["Boo received.", "Hear that? That's the sound of me living rent free."],
    ["The power play.", "Why did the hockey player bring string to the game? To tie the score."],
    ["I am not that kind of bot. Ask me about the standings instead.", "Comedy's not my role. I'm a grinder. Ask me about the standings."],
];
/** Rewrites seeded preset responses that match an old string exactly. Idempotent; returns rows changed. */
function fixSeededAskPresets(db) {
    const update = db.prepare('UPDATE ask_presets SET response = ? WHERE response = ?');
    let changed = 0;
    for (const [oldText, newText] of exports.ASK_PRESET_TEXT_FIXES)
        changed += Number(update.run(newText, oldText).changes);
    return changed;
}
/** Player nicknames per guild (nickname_key = normalized nickname), seeded once like ask_presets. */
exports.ASK_NICKNAMES_SCHEMA = `
  CREATE TABLE IF NOT EXISTS ask_nicknames (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT NOT NULL,
    nickname TEXT NOT NULL,
    nickname_key TEXT NOT NULL,
    player TEXT NOT NULL,
    created_by TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(guild_id, nickname_key)
  );

  CREATE TABLE IF NOT EXISTS ask_nicknames_seeded (
    guild_id TEXT PRIMARY KEY,
    seeded_at TEXT NOT NULL
  );
`;
//# sourceMappingURL=askMigrations.js.map