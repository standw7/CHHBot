import { contentTokens, normalizeText, stripVocative, tokens } from './text.js';

// Tier 1: free, instant canned answers. Voice: a hockey player in the room. Confident, quick,
// chirps back at trash talk, but never mean. Short; exclamation marks are fine in moderation.
// Responses may use {youtube}, {substack} and {crew_role} (filled per guild at reply time).

export interface StarterPreset {
  triggers: string[]; // normalized phrases (see normalizeText)
  exactOnly?: string[]; // subset of triggers that only fire when they ARE the whole message
  responses: string[];
}

const HELP_TEXT =
  'I answer questions about the Utah Mammoth, the NHL, and the Clean Hits Hockey podcast. ' +
  'Live lookups: next game, standings, last game, player stats, newest Clean Hits episode.\n' +
  'Commands worth knowing: `!next`, `!schedule`, `!standings`, `!player <name>`, `!stats <category>`, `!watch`, `!replay`. Everything else: `!help`.';

export const STARTER_PRESETS: StarterPreset[] = [
  {
    triggers: ['hi', 'hey', 'hello', 'yo', 'sup', 'howdy', 'hiya', 'gm', 'good morning', 'good afternoon', 'good evening'],
    exactOnly: ['hi', 'hey', 'hello', 'yo', 'sup', 'howdy', 'hiya', 'gm'],
    responses: [
      'Yo. Lace em up and ask me something about the Mammoth.',
      'Hey bud. Hockey questions only, that\'s my whole shift.',
      'On the ice and ready. Whatcha need?',
    ],
  },
  {
    triggers: ['tusky', 'you there', 'are you there', 'you alive', 'are you alive', 'wake up'],
    exactOnly: ['tusky'],
    responses: ['You rang? I was in the film room.', 'Here. Fresh tape on the twig, let\'s go.', 'Awake. Pregame nap ran a little long.'],
  },
  {
    triggers: ['thanks', 'thank you', 'thx', 'ty', 'tysm', 'thanks for the help', 'appreciate it', 'appreciate you', 'cheers'],
    exactOnly: ['ty', 'thx', 'tysm', 'cheers'],
    responses: ['No problem, bud.', 'Anytime. Giving it 110, like always.', 'That\'s what I\'m here for. That and goal cards.'],
  },
  {
    triggers: ['good bot', 'good tusky', 'nice job', 'well done', 'smart bot', 'best bot', 'good job'],
    responses: ['Appreciate ya, bud.', 'That\'s going on the locker room whiteboard.', 'Thanks. Tell the refs, they never give me the call.'],
  },
  {
    triggers: ['bad bot', 'bad tusky', 'dumb bot', 'stupid bot', 'you suck', 'worst bot', 'useless bot'],
    responses: [
      'Big talk from someone who skates on their ankles.',
      'Bold chirp from someone who still can\'t lift the puck.',
      'Lotta chirping from the press box. Lace up and come say that on the ice.',
    ],
  },
  {
    triggers: ['who are you', 'what are you', 'who is tusky', 'whos tusky', 'what is tusky', 'whats tusky', 'introduce yourself'],
    responses: [
      'I\'m Tusky, this server\'s bot and a woolly mammoth with soft hands. I post goal cards, track games, and answer Mammoth, hockey, and Clean Hits questions. `!help` has the rest.',
    ],
  },
  {
    triggers: ['help', 'what can you do', 'what do you do', 'how do i use you', 'what can i ask you', 'what can i ask', 'commands', 'what are your commands'],
    exactOnly: ['help', 'commands'],
    responses: [HELP_TEXT],
  },
  {
    triggers: ['go mammoth', 'lets go mammoth', 'tusks up', 'go utah', 'lets go utah', 'mammoth time'],
    responses: ['TUSKS UP! 🦣', 'Tusks up! Let\'s get the boys rolling.', 'Go Mammoth! Bang the glass, make some noise.'],
  },
  {
    triggers: ['are we making the playoffs', 'will we make the playoffs', 'are we going to make the playoffs', 'are we gonna make the playoffs', 'are we a playoff team', 'playoffs'],
    exactOnly: ['playoffs'],
    responses: [
      'One game at a time, bud. `!standings` has the picture.',
      'Gotta take it one shift at a time. `!standings` shows where we\'re at.',
    ],
  },
  {
    triggers: ['whos the best player', 'who is the best player', 'whos our best player', 'who is our best player', 'best player', 'whos the best player on the team'],
    exactOnly: ['best player'],
    responses: ['Can\'t single anyone out, it\'s a team game. `!stats points` has the receipts though.', 'Every guy in that room matters. But `!stats points` doesn\'t lie.'],
  },
  {
    triggers: ['refs', 'the refs', 'refs suck', 'these refs', 'fire the refs', 'refs are blind', 'ref show', 'terrible call', 'bad call', 'what a call'],
    exactOnly: ['refs'],
    responses: [
      'Zebras are blind again. Somebody get them new glasses.',
      'Hey ref, you\'re missing a great game.',
      'Not getting fined over this one. But yeah. Brutal.',
    ],
  },
  {
    triggers: ['love you', 'i love you', 'ily', 'love you tusky', 'marry me'],
    exactOnly: ['ily'],
    responses: ['Appreciate ya, bud.', 'Love ya too. Almost as much as a clean zone entry.', 'Right back at ya. Now keep it together in the third.'],
  },
  {
    triggers: ['ping'],
    exactOnly: ['ping'],
    responses: ['Pong. Tape to tape.', 'Pong. Still out here grinding.'],
  },
  {
    triggers: [
      'where can i listen', 'where can i listen to clean hits', 'where do i listen', 'how do i listen to clean hits',
      'where is the podcast', 'wheres the podcast', 'where can i watch clean hits', 'clean hits', 'clean hits hockey',
      'the podcast', 'podcast link', 'podcast', 'where is clean hits', 'wheres clean hits', 'clean hits link', 'clean hits youtube',
    ],
    exactOnly: ['podcast'],
    responses: [
      'Clean Hits Hockey is on YouTube: {youtube}\nThe Substack is at {substack}',
      'YouTube: {youtube}\nSubstack: {substack}',
    ],
  },
  {
    triggers: [
      'who hosts clean hits', 'who hosts the podcast', 'who runs clean hits', 'who does clean hits', 'clean hits hosts',
      'who are the hosts', 'who hosts the pod', 'who is on clean hits', 'whos on clean hits', 'who makes clean hits',
    ],
    responses: ['That would be {crew_role}.', '{crew_role}. Chirp them, not me.'],
  },
  {
    triggers: ['what is clean hits', 'whats clean hits', 'what is clean hits hockey', 'whats clean hits hockey', 'what is the podcast'],
    responses: [
      'Clean Hits Hockey is a Utah Mammoth podcast from Coyotes diehards who followed the team to Utah. Prospects, the draft, game breakdowns, trades. {youtube}',
    ],
  },
  {
    triggers: ['how are you', 'how are you doing', 'hows it going', 'whats up', 'wassup', 'how you doing', 'hows your day'],
    exactOnly: ['wassup'],
    responses: ['Feeling good, legs are fresh. Just waiting on puck drop.', 'Can\'t complain. Well, I can. Ask me about the refs.', 'Grinding. Watching the standings like a hawk.'],
  },
  {
    triggers: ['good night', 'goodnight', 'gn', 'night'],
    exactOnly: ['gn', 'night'],
    responses: ['Night, bud. Standings will still be there tomorrow.', 'Night. Get your recovery in.'],
  },
  {
    triggers: ['are you a bot', 'are you real', 'are you ai', 'are you an ai', 'are you human', 'are you chatgpt', 'are you sentient'],
    responses: ['Bot, yeah. A mammoth-shaped one with soft hands.', 'Bot. Hockey-specific. No feelings, real strong opinions about icing.'],
  },
  {
    triggers: ['where can i watch', 'where can i watch the game', 'how do i watch the game', 'what channel is the game on', 'what channel', 'where is the game on', 'is the game on tv'],
    responses: ['`!watch` has the broadcast info.', 'Try `!watch`. It knows the channels.'],
  },
  {
    triggers: ['how old are you', 'when were you born', 'whats your age'],
    responses: ['Old enough to remember the Utah Hockey Club days. Grizzled vet.'],
  },
  {
    triggers: ['whats your favorite team', 'what is your favorite team', 'favorite team', 'who do you root for'],
    responses: ['The Utah Mammoth. Bleed the colors, baby.', 'Utah. It\'s in my contract and in my heart.'],
  },
  {
    triggers: ['who made you', 'who built you', 'who created you', 'who coded you', 'who owns you'],
    responses: ['Someone in this server with a laptop and too much free time. I don\'t rat on teammates.'],
  },
  {
    triggers: ['sorry', 'my bad', 'sorry tusky'],
    responses: ['All good, bud. Shake it off.', 'Forgiven. Don\'t let it happen again.'],
  },
  {
    triggers: ['boo', 'booo', 'boooo'],
    exactOnly: ['boo', 'booo', 'boooo'],
    responses: ['Boo all you want, I\'m still on the ice.', 'Hear that? That\'s the sound of me living rent free.'],
  },
  {
    triggers: ['remind me', 'set a reminder', 'how do i set a reminder', 'reminder'],
    exactOnly: ['reminder'],
    responses: ['`!remind <time> <message>`. Add `--dm` if you want it private.'],
  },
  {
    triggers: ['what is a mammoth', 'whats a mammoth', 'why mammoth', 'why are we called the mammoth'],
    responses: ['Big, hairy, extinct, and now in the Central Division. Ask me something about the team.'],
  },
  {
    triggers: ['tell me a joke', 'say something funny', 'joke', 'be funny'],
    exactOnly: ['joke'],
    responses: ['Why did the hockey player bring string to the game? To tie the score.', 'Comedy\'s not my role. I\'m a grinder. Ask me about the standings.'],
  },
];

/** Shown when someone mentions Tusky with nothing else. */
export const EMPTY_PING_REPLIES = ['You rang? Ask me something about the Mammoth, I\'m ready.', 'Yeah? I\'m on the ice.', 'Present. Fire away.'];

/** Off-topic questions (and everything the LLM tier can't take when it's disabled). */
export const DEFLECTIONS = [
  'I\'m a hockey mammoth, bud. Ask me about hockey.',
  'That\'s outside my rink. Mammoth, NHL, or Clean Hits. Pick one.',
  'I only know hockey. Eat, sleep, skate, repeat.',
  'Not my department. My department is hockey.',
  'I\'m gonna chip that one off the glass. Ask me about the Mammoth.',
  'Can\'t help there. Strictly a hockey bot, bud.',
  'Dump and change. Try me on schedules, standings, or stats.',
];

export const CAPPED_USER_REPLIES = [
  'I\'m gassed for you today, bud. Presets and `!` commands still work.',
  'That\'s my ice time with you for today. Back at it tomorrow.',
];

export const CAPPED_GUILD_REPLIES = [
  'I\'m gassed. Done thinking for today, back at it tomorrow.',
  'The whole server double-shifted me today. Back tomorrow.',
];

export const ERROR_REPLIES = [
  'Broke my twig on that one. Try again in a minute.',
  'Took a puck to the head. Give me a minute and try again.',
];

export function pickRandom<T>(items: readonly T[], rng: () => number = Math.random): T {
  return items[Math.min(items.length - 1, Math.floor(rng() * items.length))];
}

/** Starter set flattened to DB rows (one row per trigger × response). */
export function starterPresetRows(): { trigger: string; response: string; exactOnly: boolean }[] {
  const rows: { trigger: string; response: string; exactOnly: boolean }[] = [];
  for (const p of STARTER_PRESETS) {
    for (const raw of p.triggers) {
      const trigger = normalizeText(raw);
      const exactOnly = (p.exactOnly ?? []).includes(raw);
      for (const response of p.responses) rows.push({ trigger, response, exactOnly });
    }
  }
  return rows;
}

// --- Matching ---

export interface PresetGroup {
  trigger: string;
  exactOnly: boolean;
  responses: { id?: number; response: string }[];
}

/** Groups DB rows by (trigger, exact_only) so each trigger picks among its responses. */
export function groupPresets(rows: { id?: number; trigger: string; response: string; exact_only: number | boolean }[]): PresetGroup[] {
  const map = new Map<string, PresetGroup>();
  for (const r of rows) {
    const exactOnly = !!r.exact_only;
    const key = `${exactOnly ? 1 : 0}|${r.trigger}`;
    let g = map.get(key);
    if (!g) {
      g = { trigger: r.trigger, exactOnly, responses: [] };
      map.set(key, g);
    }
    g.responses.push({ id: r.id, response: r.response });
  }
  return [...map.values()];
}

/**
 * A phrase trigger only fires on a "clean hit": its words make up at least this share of
 * the message's non-filler words ("thanks so much" yes; "thanks, but when is the game" no).
 */
export const MIN_TRIGGER_COVERAGE = 0.7;

function containsPhrase(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

function hits(group: PresetGroup, variant: string): boolean {
  const msg = tokens(variant);
  const msgContent = contentTokens(msg);
  const trig = tokens(group.trigger);
  if (trig.length === 0) return false;

  // Exact: the whole message is the trigger (optionally padded with filler words)
  if (variant === group.trigger || msgContent.join(' ') === group.trigger) return true;
  if (group.exactOnly) return false;

  if (!containsPhrase(msg, trig)) return false;
  const trigContent = contentTokens(trig).length || trig.length;
  return trigContent / Math.max(1, msgContent.length) >= MIN_TRIGGER_COVERAGE;
}

/** Best preset for a normalized message: longest matching trigger wins. */
export function matchPreset(normalized: string, groups: PresetGroup[]): PresetGroup | null {
  const variants = [...new Set([normalized, stripVocative(normalized)])].filter(Boolean);
  let best: PresetGroup | null = null;
  for (const g of groups) {
    if (!variants.some(v => hits(g, v))) continue;
    if (
      !best ||
      tokens(g.trigger).length > tokens(best.trigger).length ||
      (tokens(g.trigger).length === tokens(best.trigger).length && g.trigger.length > best.trigger.length)
    ) {
      best = g;
    }
  }
  return best;
}

/** Replaces {name} placeholders that have a value; unknown ones are left as-is. */
export function fillTemplate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in vars ? vars[name] : whole));
}

// --- !ask add parsing ---

export type AddPresetParse =
  | { ok: true; trigger: string; response: string; exactOnly: boolean }
  | { ok: false; error: string };

/**
 * Parses `<trigger> => <response>` (the part after `!ask add`). Prefix the trigger with
 * `exact:` to make it fire only when it is the whole message; one-word triggers of up to
 * three letters ("hi", "gm") are exact-only automatically.
 */
export function parseAddPreset(raw: string): AddPresetParse {
  const idx = raw.indexOf('=>');
  if (idx === -1) return { ok: false, error: 'Usage: `!ask add <trigger> => <response>` (prefix the trigger with `exact:` for whole-message only)' };
  let triggerRaw = raw.slice(0, idx).trim();
  const response = raw.slice(idx + 2).trim();
  let exactOnly = false;
  if (/^exact:/i.test(triggerRaw)) {
    exactOnly = true;
    triggerRaw = triggerRaw.slice(6).trim();
  }
  const trigger = normalizeText(triggerRaw);
  if (!trigger) return { ok: false, error: 'The trigger is empty after removing punctuation.' };
  if (trigger.length > 100) return { ok: false, error: 'Keep the trigger under 100 characters.' };
  if (!response) return { ok: false, error: 'The response is empty.' };
  if (response.length > 1500) return { ok: false, error: 'Keep the response under 1500 characters.' };
  if (!trigger.includes(' ') && trigger.length <= 3) exactOnly = true;
  return { ok: true, trigger, response, exactOnly };
}
