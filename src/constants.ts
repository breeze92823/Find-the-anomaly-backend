// Keep in step with the client's src/config.js by hand (a contract change goes in both projects).
// Room size (players per lobby room). Bloxity Legion reads it as `roomSize` at deploy (deploy.yml).
export const ROOM_MAX_CLIENTS = 20;

// Longest accepted strings.
export const NAME_MAX = 64;
// Profile picture URL (Bloxity `pfp`), kept on the roster.
export const PFP_MAX_LEN = 512;

// A whole save is small (ids, counters, a few arrays); Colyseus drops the connection above this.
export const MAX_PAYLOAD_BYTES = 64 * 1024;

// How long a dropped connection (WiFi blip, backgrounded tab) may reconnect with the same session.
export const RECONNECT_SECONDS = 20;

// Upper bounds for saved values, so a forged payload cannot store a bogus number. Generous
// ceilings, not game rules: they must cover the client's ECONOMY / TRAIN tables in config.js.
export const COINS_MAX = 1e12; // coins, stats.coinsEarned
export const COUNTER_MAX = 1e9; // any other stat / quest counter, upgrade level
export const WAGONS_MAX = 64; // client TRAIN.wagons.length is 10: bestWagon / reached
export const PLATFORMS_MAX = 16; // client LOBBY.platforms is 5: stats.platforms, quests.progress.visit
export const ID_LIST_MAX = 256; // items, anomaly index, cleared wagons
export const KEYS_MAX = 64; // keys of one map (upgrades, stats, quests)

// Catalog / anomaly / quest ids from the client (shop items, anomalies.js ids, ECONOMY.quests):
// short slugs, so nothing odd is stored.
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
// quests.day: the UTC calendar day the quest progress belongs to (client store.js `today()`).
export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Leaderboards (leaderboard.ts; the lobby's four boards in client lobby/build.js). Each stat is a
// top-level number on the saved doc (mirrored from the save on every write, see WorldRoom.ts):
//   coins = stats.coinsEarned, wins = stats.wins, wagon = stats.bestWagon, found = anomalies in the Index.
export const LEADERBOARD_STATS = ["coins", "wins", "wagon", "found"] as const;
export type LeaderboardStat = (typeof LEADERBOARD_STATS)[number];
export const LEADERBOARD_SIZE = 5; // rows per board: the wall screen shows five
export const LEADERBOARD_EVERY_MS = 60 * 1000;

// The client's per-browser fallback id for players who are not signed in to Bloxity.
// Guests are never persisted.
export const GUEST_ID_PREFIX = "guest-";

// --- Parties (party.ts): the lobby's platform bays -----------------------------------------
// Keep in step with the client's LOBBY / PARTY tables in config.js.
export const BAY_COUNT = 5; // client LOBBY.platforms
export const PARTY_MAX = 4; // client PARTY.sizes max
export const DIFFICULTIES = ["tutorial", "normal", "hard", "nightmare"] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
// Solo-only rides (client DIFFICULTY[id].solo): the tutorial is a practice ride for one player
// from the first car, so its party is always size 1 (no Friends Only, no checkpoint start).
export const SOLO_DIFFICULTIES: readonly Difficulty[] = ["tutorial"];
// The new-player guide (client store.js `tutorial`): "" = not decided yet (offer the tutorial),
// "done" = finished it, "skipped" = chose to skip it.
export const TUTORIAL_STATES = ["", "done", "skipped"] as const;
export type TutorialState = (typeof TUTORIAL_STATES)[number];
export const DECIDE_MS = 30 * 1000; // the leader's Create Party window auto-cancels after this
export const DEPART_MS = 15 * 1000; // an open party waits this long for others to step in
export const SOLO_DEPART_MS = 5 * 1000; // a 1-player party leaves sooner
export const FULL_DEPART_MS = 4 * 1000; // a party that fills up leaves (at most) this soon
export const PARTY_TICK_MS = 250;
export const FRIENDS_MAX = 500; // friend ids a leader may send for a Friends Only party

// --- Presence: what the others draw (lobby avatars, teammates in the wagon) --------------------
export const AVATAR_MAX_LEN = 8 * 1024; // Bloxity equipped-avatar JSON, relayed as is, never parsed
export const POSE_LIMIT = 2000; // |x|, |y|, |z| in metres (the lobby is ~70 m, the wagon at x=260)
export const SPEED_MAX = 60;
export const WAGON_INDEX_MAX = 250; // endless runs keep counting wagons

// Rewarded ad at the Free Chest (client config.js AD_REWARD): the server checks Boxity's reward token,
// then tells the client to grant the bonus. "early" opens the chest before its cooldown, "double" pays it twice.
export const AD = { placement: "free-chest", cooldownMs: 30_000, maxPerSession: 12, kinds: ["early", "double"] as const };
