import { COINS_MAX, COUNTER_MAX, DAY_PATTERN, ID_LIST_MAX, ID_PATTERN, KEYS_MAX, PLATFORMS_MAX, TUTORIAL_STATES, WAGONS_MAX, type TutorialState } from "./constants.js";
import type { PlayerDoc } from "./db.js";

export function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export function clampNum(v: number, max: number): number {
  return Math.min(max, Math.max(0, v));
}
export function clampInt(v: number, max: number, min = 0): number {
  return Math.min(max, Math.max(min, Math.floor(v)));
}
function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
const isId = (v: unknown): v is string => typeof v === "string" && ID_PATTERN.test(v);

// Slug ids, no duplicates, bounded count (shop items, anomaly index).
export function sanitizeIds(raw: unknown, max = ID_LIST_MAX): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter(isId))].slice(0, max);
}

// Whole numbers in 1..max, no duplicates, sorted (cleared wagons, visited platforms).
export function sanitizeNumbers(raw: unknown, max: number): number[] {
  if (!Array.isArray(raw)) return [];
  const ok = raw.filter((n): n is number => Number.isInteger(n) && n >= 1 && n <= max);
  return [...new Set(ok)].sort((a, b) => a - b).slice(0, ID_LIST_MAX);
}

// { id: n } with slug ids and whole non-negative numbers (upgrade levels).
function sanitizeCounts(raw: unknown, max: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isObject(raw)) return out;
  for (const [id, n] of Object.entries(raw)) {
    if (Object.keys(out).length >= KEYS_MAX) break;
    if (isId(id) && finite(n)) out[id] = clampInt(n, max);
  }
  return out;
}

// The quests block: today's progress counters (`visit` is a list of platform numbers) and which
// were claimed. Anything else is dropped.
function sanitizeQuests(raw: unknown): PlayerDoc["quests"] | undefined {
  if (!isObject(raw) || typeof raw.day !== "string" || !DAY_PATTERN.test(raw.day)) return undefined;
  const progress: Record<string, number | number[]> = {};
  if (isObject(raw.progress)) {
    for (const [id, v] of Object.entries(raw.progress)) {
      if (Object.keys(progress).length >= KEYS_MAX) break;
      if (!isId(id)) continue;
      if (Array.isArray(v)) progress[id] = sanitizeNumbers(v, PLATFORMS_MAX);
      else if (finite(v)) progress[id] = clampNum(v, COUNTER_MAX);
    }
  }
  const claimed: Record<string, true> = {};
  if (isObject(raw.claimed)) {
    for (const [id, v] of Object.entries(raw.claimed)) {
      if (Object.keys(claimed).length >= KEYS_MAX) break;
      if (isId(id) && v === true) claimed[id] = true;
    }
  }
  return { day: raw.day, progress, claimed };
}

// Stats: numeric counters (walked, jumps, coinsEarned, wins, bestWagon, reached...) plus the
// visited-platform list.
function sanitizeStats(raw: unknown): PlayerDoc["stats"] | undefined {
  if (!isObject(raw)) return undefined;
  const out: NonNullable<PlayerDoc["stats"]> = { platforms: sanitizeNumbers(raw.platforms, PLATFORMS_MAX) };
  for (const [id, v] of Object.entries(raw)) {
    if (id === "platforms") continue;
    if (Object.keys(out).length >= KEYS_MAX) break;
    if (!isId(id) || !finite(v)) continue;
    out[id] = id === "coinsEarned" ? clampNum(v, COINS_MAX) : id === "bestWagon" || id === "reached" ? clampInt(v, WAGONS_MAX) : clampNum(v, COUNTER_MAX);
  }
  return out;
}

// The game is client-authoritative -- no server-side gameplay validation. What IS enforced:
// shape and bounds, so a malformed payload can never corrupt this player's own Mongo document.
// A forged number can only ever affect the sender's own save (and the leaderboards).
// Used both on what the client sends and on the doc read back from Mongo.
export function sanitizeProgress(raw: unknown): Partial<PlayerDoc> | null {
  if (!isObject(raw)) return null;
  const out: Partial<PlayerDoc> = {};

  if (finite(raw.coins)) out.coins = clampNum(raw.coins, COINS_MAX);
  if (raw.items !== undefined) out.items = sanitizeIds(raw.items);
  // The equipped item must be owned (null = none); when this save doesn't carry the list, trust the id's shape only.
  if (raw.equipped === null) out.equipped = null;
  else if (isId(raw.equipped) && (!out.items || out.items.includes(raw.equipped))) out.equipped = raw.equipped;
  if (raw.upgrades !== undefined) out.upgrades = sanitizeCounts(raw.upgrades, COUNTER_MAX);
  if (finite(raw.chestAt)) out.chestAt = clampInt(raw.chestAt, Date.now() + 10 * 60 * 1000);
  if (raw.quests !== undefined) {
    const quests = sanitizeQuests(raw.quests);
    if (quests) out.quests = quests;
  }
  if (raw.stats !== undefined) {
    const stats = sanitizeStats(raw.stats);
    if (stats) out.stats = stats;
  }
  if (typeof raw.starterPack === "boolean") out.starterPack = raw.starterPack;
  if (typeof raw.conductorBundle === "boolean") out.conductorBundle = raw.conductorBundle;
  if (raw.index !== undefined) out.index = sanitizeIds(raw.index);
  if (raw.cleared !== undefined) out.cleared = sanitizeNumbers(raw.cleared, WAGONS_MAX);
  if (typeof raw.tutorial === "string" && (TUTORIAL_STATES as readonly string[]).includes(raw.tutorial)) out.tutorial = raw.tutorial as TutorialState;
  if (finite(raw.lastSeen)) out.lastSeen = clampInt(raw.lastSeen, Date.now() + 10 * 60 * 1000);
  return out;
}

type Mirrors = Pick<PlayerDoc, "coinsEarned" | "wins" | "bestWagon" | "found">;

// The leaderboard mirrors of a (sanitized) save: only the fields the save actually carries.
export function boardMirrors(patch: Partial<PlayerDoc>): Mirrors {
  const m: Mirrors = {};
  const s = patch.stats;
  if (s) {
    if (typeof s.coinsEarned === "number") m.coinsEarned = s.coinsEarned;
    if (typeof s.wins === "number") m.wins = Math.floor(s.wins);
    if (typeof s.bestWagon === "number") m.bestWagon = s.bestWagon;
  }
  if (patch.index) m.found = patch.index.length;
  return m;
}
