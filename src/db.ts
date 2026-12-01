import { MongoClient, type Collection } from "mongodb";

import { LEADERBOARD_STATS, type TutorialState } from "./constants.js";

// Bloxity Legion hosting injects MONGODB_URI per game+channel -- an isolated database with
// scoped credentials. A local `npm start` normally has no Mongo reachable, so a missing or
// unreachable URI must degrade to "no persistence" rather than crash the room.

// The persisted client state: exactly the client's store.js `save` (what `saveProgress` carries,
// see sanitize.ts). A signed-in player's progress lives only here.
export interface PlayerDoc {
  _id: string; // Bloxity user id -- see WorldRoom.ts (guests are never saved)
  username?: string; // display name as of the last save
  coins?: number; // the one currency (never premium currency)
  items?: string[]; // owned shop item ids (client ECONOMY.shop + the bundles' items)
  equipped?: string | null; // the equipped item (an owned one), null = none
  upgrades?: Record<string, number>; // upgrade id -> level
  chestAt?: number; // epoch ms of the last free chest claim (0 = never)
  quests?: { day: string; progress: Record<string, number | number[]>; claimed: Record<string, true> };
  stats?: { platforms: number[] } & Record<string, number | number[]>; // walked, jumps, coinsEarned, played, wins, bestWagon, reached, ...
  starterPack?: boolean;
  conductorBundle?: boolean;
  index?: string[]; // anomaly ids found (client run/anomalies.js)
  cleared?: number[]; // wagon numbers (1-based) cleared at least once
  tutorial?: TutorialState; // the new-player guide: "" offer it, "done" finished, "skipped"
  // Leaderboard mirrors (leaderboard.ts): top-level so they can be indexed and ranked.
  // Only ever go up ($max), so a stale save can't lower a rank.
  coinsEarned?: number;
  wins?: number;
  bestWagon?: number;
  found?: number;
  lastSeen?: number; // epoch ms of the last activity
  version: number;
  updatedAt: Date;
}

// The doc field each leaderboard stat ranks.
export const BOARD_FIELD = { coins: "coinsEarned", wins: "wins", wagon: "bestWagon", found: "found" } as const satisfies Record<(typeof LEADERBOARD_STATS)[number], keyof PlayerDoc>;

let client: MongoClient | null = null;
let players: Collection<PlayerDoc> | null = null;

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.warn("[db] MONGODB_URI not set -- player progress will not persist");
    return;
  }
  try {
    client = new MongoClient(uri);
    await client.connect();
    // No dbName passed to .db() -- the injected URI already points at this game+channel's database.
    players = client.db().collection<PlayerDoc>("players");
    console.log("[db] connected to MongoDB");
    // The leaderboards sort and count by these (leaderboard.ts).
    for (const stat of LEADERBOARD_STATS) {
      players.createIndex({ [BOARD_FIELD[stat]]: -1 }).catch((err) => console.warn(`[db] index on ${stat} failed`, err));
    }
  } catch (err) {
    console.warn("[db] connect failed -- player progress will not persist:", err);
    client = null;
    players = null;
  }
}

// Null whenever Mongo is unset/unreachable -- every caller must treat that as "skip persistence".
export function getPlayers(): Collection<PlayerDoc> | null {
  return players;
}

// Test-only seam: exercise the save/load logic against an in-memory fake collection.
export function __setPlayersForTest(fake: Collection<PlayerDoc> | null): void {
  players = fake;
}
