"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runSimulation = runSimulation;
exports.resetSimulation = resetSimulation;
const pino_1 = __importDefault(require("pino"));
const database_js_1 = require("../db/database.js");
const queries_js_1 = require("../db/queries.js");
const goalCard_js_1 = require("./goalCard.js");
const discord_js_1 = require("discord.js");
const goalCard_js_2 = require("./goalCard.js");
const finalCard_js_1 = require("./finalCard.js");
const serverEmoji_js_1 = require("./serverEmoji.js");
const milestones_js_1 = require("./milestones.js");
const logger = (0, pino_1.default)({ name: 'simulator' });
// Fake game data for simulation
const FAKE_GAME_ID = 9999999;
const fakeHomeTeam = {
    id: 59,
    abbrev: 'UTA',
    commonName: { default: 'Utah Mammoth' },
    logo: 'https://assets.nhle.com/logos/nhl/svg/UTA_light.svg',
    score: 0,
    sog: 0,
};
const fakeAwayTeam = {
    id: 53,
    abbrev: 'ARI',
    commonName: { default: 'Arizona Coyotes' },
    logo: 'https://assets.nhle.com/logos/nhl/svg/ARI_light.svg',
    score: 0,
    sog: 0,
};
// Stable player IDs so the same scorer/assister maps to the same playerId across
// multiple sim goals (needed for milestone detection, which counts goals by playerId).
const SIM_PLAYER_IDS = {
    'Clayton Keller': 8478873,
    'Barrett Hayton': 8481557,
    'Mikhail Sergachev': 8479410,
};
function simPlayerId(first, last) {
    return SIM_PLAYER_IDS[`${first} ${last}`] ?? Math.floor(Math.random() * 9000000) + 1000000;
}
const simGoals = [
    {
        eventId: 1001,
        scorerName: 'Clayton Keller',
        scorerFirst: 'Clayton',
        scorerLast: 'Keller',
        scorerNumber: 9,
        goalsToDate: 22,
        shotType: 'wrist',
        strength: 'ev',
        situationCode: '1551',
        assists: [
            { first: 'Barrett', last: 'Hayton', number: 29, assistsToDate: 18 },
            { first: 'Mikhail', last: 'Sergachev', number: 98, assistsToDate: 25 },
        ],
        period: 1, periodType: 'REG', timeInPeriod: '08:32', timeRemaining: '11:28',
        isHome: true, homeScore: 1, awayScore: 0, homeSog: 8, awaySog: 5,
    },
    {
        eventId: 1002,
        scorerName: 'Dylan Guenther',
        scorerFirst: 'Dylan',
        scorerLast: 'Guenther',
        scorerNumber: 11,
        goalsToDate: 15,
        shotType: 'snap',
        strength: 'pp',
        situationCode: '1451',
        assists: [
            { first: 'Clayton', last: 'Keller', number: 9, assistsToDate: 35 },
        ],
        period: 2, periodType: 'REG', timeInPeriod: '03:15', timeRemaining: '16:45',
        isHome: true, homeScore: 2, awayScore: 1, homeSog: 18, awaySog: 14,
    },
    {
        eventId: 1003,
        scorerName: "Liam O'Brien",
        scorerFirst: 'Liam',
        scorerLast: "O'Brien",
        scorerNumber: 38,
        goalsToDate: 4,
        shotType: 'wrist',
        strength: 'ev',
        situationCode: '1551',
        assists: [],
        period: 3, periodType: 'REG', timeInPeriod: '14:22', timeRemaining: '05:38',
        isHome: true, homeScore: 3, awayScore: 1, homeSog: 28, awaySog: 22,
    },
    {
        // Keller's 2nd of the night, sets up the hat trick check below
        eventId: 1004,
        scorerName: 'Clayton Keller',
        scorerFirst: 'Clayton',
        scorerLast: 'Keller',
        scorerNumber: 9,
        goalsToDate: 23,
        shotType: 'snap',
        strength: 'ev',
        situationCode: '1551',
        assists: [
            { first: 'Barrett', last: 'Hayton', number: 29, assistsToDate: 19 },
        ],
        period: 3, periodType: 'REG', timeInPeriod: '15:40', timeRemaining: '04:20',
        isHome: true, homeScore: 4, awayScore: 1, homeSog: 30, awaySog: 24,
    },
    {
        // Empty net goal - away team pulls goalie, home team scores. Keller's 3rd of the
        // night -> exercises the hat_trick milestone banner (manual check via !sim).
        eventId: 1005,
        scorerName: 'Clayton Keller',
        scorerFirst: 'Clayton',
        scorerLast: 'Keller',
        scorerNumber: 9,
        goalsToDate: 24,
        shotType: 'wrist',
        strength: 'ev',
        situationCode: '0651', // away goalie pulled, 6 away skaters, 5 home skaters, home goalie in
        assists: [
            { first: 'Mikhail', last: 'Sergachev', number: 98, assistsToDate: 26 },
        ],
        period: 3, periodType: 'REG', timeInPeriod: '19:05', timeRemaining: '00:55',
        isHome: true, homeScore: 5, awayScore: 1, homeSog: 32, awaySog: 25,
    },
];
function buildLandingGoal(goal) {
    const assists = goal.assists.map(a => ({
        playerId: simPlayerId(a.first, a.last),
        firstName: { default: a.first },
        lastName: { default: a.last },
        name: { default: `${a.first[0]}. ${a.last}` },
        assistsToDate: a.assistsToDate,
        sweaterNumber: a.number,
    }));
    return {
        eventId: goal.eventId,
        strength: goal.strength,
        situationCode: goal.situationCode,
        playerId: simPlayerId(goal.scorerFirst, goal.scorerLast),
        firstName: { default: goal.scorerFirst },
        lastName: { default: goal.scorerLast },
        name: { default: `${goal.scorerFirst[0]}. ${goal.scorerLast}` },
        teamAbbrev: { default: goal.isHome ? fakeHomeTeam.abbrev : fakeAwayTeam.abbrev },
        goalsToDate: goal.goalsToDate,
        awayScore: goal.awayScore,
        homeScore: goal.homeScore,
        timeInPeriod: goal.timeInPeriod,
        shotType: goal.shotType,
        goalModifier: 'none',
        assists,
        sweaterNumber: goal.scorerNumber,
        isHome: goal.isHome,
    };
}
function buildPlay(goal) {
    return {
        eventId: goal.eventId,
        typeCode: 505,
        typeDescKey: 'goal',
        periodDescriptor: { number: goal.period, periodType: goal.periodType },
        timeInPeriod: goal.timeInPeriod,
        timeRemaining: goal.timeRemaining,
        details: {
            scoringPlayerId: simPlayerId(goal.scorerFirst, goal.scorerLast),
            scoringPlayerTotal: goal.goalsToDate,
            eventOwnerTeamId: goal.isHome ? fakeHomeTeam.id : fakeAwayTeam.id,
            shotType: goal.shotType,
            awayScore: goal.awayScore,
            homeScore: goal.homeScore,
        },
    };
}
async function runSimulation(client, guildId) {
    const config = (0, queries_js_1.getGuildConfig)(guildId);
    if (!config?.gameday_channel_id) {
        logger.error({ guildId }, 'No gameday channel configured for simulation');
        return;
    }
    const channel = await client.channels.fetch(config.gameday_channel_id);
    if (!channel || !channel.isTextBased()) {
        logger.error({ channelId: config.gameday_channel_id }, 'Gameday channel not found');
        return;
    }
    const textChannel = channel;
    const guild = client.guilds.cache.get(guildId);
    const spoilerMode = (config.spoiler_mode ?? 'off');
    const delayMs = (config.spoiler_delay_seconds ?? 30) * 1000;
    logger.info({ guildId }, 'Simulation started');
    // Post game start notification with role ping
    if (!(0, queries_js_1.hasGameStartBeenPosted)(guildId, FAKE_GAME_ID)) {
        (0, queries_js_1.markGameStartPosted)(guildId, FAKE_GAME_ID);
        let pingContent = '';
        if (config.gameday_role_id && guild) {
            const role = guild.roles.cache.get(config.gameday_role_id);
            if (role) {
                pingContent = `<@&${config.gameday_role_id}> `;
            }
        }
        const homeEmoji = (0, goalCard_js_1.getTeamEmoji)(fakeHomeTeam.abbrev, guild);
        const awayEmoji = (0, goalCard_js_1.getTeamEmoji)(fakeAwayTeam.abbrev, guild);
        // Fake standings for simulation
        const fakeHomeRecord = { gp: 52, w: 28, l: 18, ot: 6, pts: 62, streak: 'W2' };
        const fakeAwayRecord = { gp: 51, w: 22, l: 24, ot: 5, pts: 49, streak: 'L1' };
        let description = `${awayEmoji} **${fakeAwayTeam.abbrev}** @ **${fakeHomeTeam.abbrev}** ${homeEmoji}\n\n`;
        description += `**${fakeAwayTeam.abbrev}**: GP:${fakeAwayRecord.gp} W:${fakeAwayRecord.w} L:${fakeAwayRecord.l} OT:${fakeAwayRecord.ot} PTS:${fakeAwayRecord.pts} S:${fakeAwayRecord.streak}\n`;
        description += `**${fakeHomeTeam.abbrev}**: GP:${fakeHomeRecord.gp} W:${fakeHomeRecord.w} L:${fakeHomeRecord.l} OT:${fakeHomeRecord.ot} PTS:${fakeHomeRecord.pts} S:${fakeHomeRecord.streak}`;
        const startEmbed = new discord_js_1.EmbedBuilder()
            .setTitle('Game is starting!')
            .setDescription(description)
            .setColor(0x006847);
        await textChannel.send({
            content: (0, serverEmoji_js_1.gameStartContent)(pingContent, guild),
            embeds: [startEmbed],
        });
    }
    // Post goals with delays between them
    // Skip period 1 notification since "Game is starting!" already covers that
    let lastPeriod = 1;
    for (let i = 0; i < simGoals.length; i++) {
        const goal = simGoals[i];
        // Wait between goals (10 seconds between each for testing)
        if (i > 0) {
            await new Promise(resolve => setTimeout(resolve, 10_000));
        }
        // Check if period changed - post period start notification (no ping, no delay)
        if (goal.period > lastPeriod) {
            const periodName = goal.periodType === 'OT' ? 'Overtime' : `Period ${goal.period}`;
            const periodEmbed = new discord_js_1.EmbedBuilder()
                .setTitle((0, serverEmoji_js_1.periodStartTitle)(periodName, guild))
                .setColor(0x006847);
            await textChannel.send({ embeds: [periodEmbed] });
            lastPeriod = goal.period;
        }
        // Check dedup
        if ((0, queries_js_1.hasGoalBeenPosted)(guildId, FAKE_GAME_ID, goal.eventId)) {
            logger.info({ eventId: goal.eventId }, 'Simulated goal already posted, skipping');
            continue;
        }
        (0, queries_js_1.markGoalPosted)(guildId, FAKE_GAME_ID, goal.eventId);
        logger.info({ eventId: goal.eventId, delay: delayMs }, 'Simulated goal detected, posting after delay');
        await textChannel.send(`**[SIMULATION]** Goal detected! Posting in ${delayMs / 1000}s...`);
        const homeTeam = { ...fakeHomeTeam, score: goal.homeScore, sog: goal.homeSog };
        const awayTeam = { ...fakeAwayTeam, score: goal.awayScore, sog: goal.awaySog };
        const scoringTeamAbbrev = goal.isHome ? homeTeam.abbrev : awayTeam.abbrev;
        const isPrimaryTeam = scoringTeamAbbrev === config.primary_team;
        // Milestone detection, same as the real gameTracker flow: goalsSoFar is every
        // sim goal up to and including this one, tagged with periodType for SO exclusion.
        const goalsSoFar = simGoals.slice(0, i + 1).map(g => ({ ...buildLandingGoal(g), periodType: g.periodType }));
        const milestones = (0, milestones_js_1.detectMilestones)({
            goal: goalsSoFar[goalsSoFar.length - 1],
            goalsSoFar,
            periodType: goal.periodType,
            gameType: 2,
            isPrimaryTeam,
        });
        const cardData = {
            landingGoal: buildLandingGoal(goal),
            play: buildPlay(goal),
            homeTeam,
            awayTeam,
            scoringTeamAbbrev,
            scoringTeamLogo: goal.isHome ? homeTeam.logo : awayTeam.logo,
            guild,
            primaryTeam: config.primary_team,
            milestones,
        };
        // Apply spoiler delay
        await new Promise(resolve => setTimeout(resolve, delayMs));
        const { content, embed } = (0, goalCard_js_2.buildGoalCard)(cardData, spoilerMode);
        await textChannel.send({ content: content ?? undefined, embeds: [embed] });
        logger.info({ eventId: goal.eventId }, 'Simulated goal card posted');
    }
    // Wait then post final
    await new Promise(resolve => setTimeout(resolve, 5_000));
    if (!(0, queries_js_1.hasFinalBeenPosted)(guildId, FAKE_GAME_ID)) {
        (0, queries_js_1.markFinalPosted)(guildId, FAKE_GAME_ID);
        await textChannel.send(`**[SIMULATION]** Game is FINAL! Posting summary in ${delayMs / 1000}s...`);
        await new Promise(resolve => setTimeout(resolve, delayMs));
        const fakeBoxscore = {
            id: FAKE_GAME_ID,
            gameState: 'FINAL',
            homeTeam: { id: 59, abbrev: 'UTA', logo: fakeHomeTeam.logo, score: 5, sog: 34 },
            awayTeam: { id: 53, abbrev: 'ARI', logo: fakeAwayTeam.logo, score: 1, sog: 25 },
        };
        const { content, embed } = (0, finalCard_js_1.buildFinalCard)(fakeBoxscore, spoilerMode, guild, 'UTA');
        await textChannel.send({ content: content ?? undefined, embeds: [embed] });
        logger.info({ guildId }, 'Simulated final summary posted');
        const { buildThreeStarsCard } = await import('./postGame.js');
        const fakeStars = [
            { star: 1, name: { default: 'C. Keller' }, teamAbbrev: 'UTA', position: 'C', goals: 2, assists: 1 },
            { star: 2, name: { default: 'L. Cooley' }, teamAbbrev: 'UTA', position: 'C', goals: 1, assists: 1 },
            { star: 3, name: { default: 'K. Vejmelka' }, teamAbbrev: 'UTA', position: 'G', savePctg: 0.96, goalsAgainstAverage: 1.0 },
        ];
        await textChannel.send({ embeds: [buildThreeStarsCard(fakeStars, 'ARI', 'UTA', guild)] });
        // Posts that don't belong to this fake game, so their look (emojis) can be checked too
        const { buildPreGameCard } = await import('./dailyCard.js');
        const { buildShootoutCard } = await import('./shootoutCard.js');
        const fakeGame = {
            id: FAKE_GAME_ID, season: 20262027, gameType: 2, gameDate: '2027-01-01',
            venue: { default: 'Delta Center' }, startTimeUTC: new Date().toISOString(), gameState: 'FUT',
            homeTeam: fakeHomeTeam, awayTeam: fakeAwayTeam,
        };
        const attempt = (eventId, teamAbbrev, shooter, result) => ({ eventId, teamAbbrev, shooter, result });
        const shootout = {
            away: fakeAwayTeam, home: fakeHomeTeam, complete: true,
            attempts: [
                attempt(1, 'ARI', 'Doan', 'save'), attempt(2, 'UTA', 'Keller', 'goal'),
                attempt(3, 'ARI', 'Roenick', 'save'), attempt(4, 'UTA', 'Guenther', 'goal'),
            ],
        };
        await textChannel.send({
            content: `**[SIMULATION]** Other posts: game day card, shootout win, check-in reminder (no ping)\n${(0, serverEmoji_js_1.serverEmoji)(guild, 'mammoth', '🦣')} Daily reminder: don't forget to check in today to earn your points!`,
            embeds: [buildPreGameCard(fakeGame, [], 'UTA', null, guild), buildShootoutCard(shootout, spoilerMode, 'UTA', guild)],
        });
    }
    await textChannel.send('**[SIMULATION] Complete!** All game-day features tested.');
}
function resetSimulation(guildId) {
    // Remove the fake game's posted goals, finals, and game starts from DB so simulation can run again
    const db = (0, database_js_1.getDb)();
    db.prepare('DELETE FROM posted_goals WHERE guild_id = ? AND game_id = ?').run(guildId, FAKE_GAME_ID);
    db.prepare('DELETE FROM posted_finals WHERE guild_id = ? AND game_id = ?').run(guildId, FAKE_GAME_ID);
    db.prepare('DELETE FROM posted_game_starts WHERE guild_id = ? AND game_id = ?').run(guildId, FAKE_GAME_ID);
}
//# sourceMappingURL=simulator.js.map