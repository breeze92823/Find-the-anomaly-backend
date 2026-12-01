import { legionId, postJson, reportEnv } from "./env.js";
import { allMirrors, type Mirror } from "./mirror.js";

// "Only in this game" profile stats, from the server's mirror of the saved doc.
export const STAT_DEFS = [
  { key: "wins", label: "Wins", type: "number", sortOrder: 1 },
  { key: "best_wagon", label: "Best Wagon", type: "number", sortOrder: 2 },
  { key: "anomalies_found", label: "Anomalies Found", type: "number", sortOrder: 3 },
  { key: "coins_earned", label: "Coins Earned", type: "number", sortOrder: 4 },
] as const;

const CEILING = 1_000_000_000;
export const STAT_BATCH = 200;
export interface StatPlayer {
  userId: string;
  values: Record<string, number>;
}
const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= CEILING;

export function buildStatBatches(mirrors: Mirror[]): StatPlayer[][] {
  const rows: StatPlayer[] = [];
  for (const m of mirrors) {
    if (!m.userId) continue;
    const raw = { wins: m.wins, best_wagon: m.bestWagon, anomalies_found: m.found, coins_earned: m.coinsEarned };
    const values: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) if (ok(v)) values[k] = v;
    if (Object.keys(values).length) rows.push({ userId: legionId(m.userId), values });
  }
  const batches: StatPlayer[][] = [];
  for (let i = 0; i < rows.length; i += STAT_BATCH) batches.push(rows.slice(i, i + STAT_BATCH));
  return batches;
}

export async function flushStats(): Promise<void> {
  const env = reportEnv();
  if (!env) return;
  try {
    for (const players of buildStatBatches(allMirrors())) {
      const res = await postJson(`${env.apiUrl}/v1/games/${env.gameId}/stats`, { definitions: STAT_DEFS, players }, env.reportToken, 8000);
      console.log("[boxity stats]", res.status, JSON.stringify(res.body));
    }
  } catch (err) {
    console.warn("[boxity stats] failed", err);
  }
}
