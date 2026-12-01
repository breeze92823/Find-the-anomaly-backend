import { BOARDS } from "./boards.js";
import { legionId, postJson, reportEnv } from "./env.js";
import { allMirrors, type Mirror } from "./mirror.js";

// Leaderboard scores from server-owned state. Every board is 'best' (the running total only goes up),
// so each flush just sends the current values of players whose counters changed.
export const SCORE_BATCH = 200;
export interface Score {
  board: string;
  userId: string;
  score: number;
}
export interface ScoreBatch {
  scores: Score[];
  commit: () => void;
}

export function buildScoreBatches(mirrors: Mirror[]): ScoreBatch[] {
  const entries: { score: Score[]; m: Mirror }[] = [];
  for (const m of mirrors) {
    if (!m.userId || !m.dirty) continue;
    const userId = legionId(m.userId);
    const score: Score[] = [];
    if (m.wins > 0) score.push({ board: "wins", userId, score: m.wins });
    if (m.bestWagon > 0) score.push({ board: "wagon", userId, score: m.bestWagon });
    if (m.found > 0) score.push({ board: "found", userId, score: m.found });
    if (m.coinsEarned > 0) score.push({ board: "coins", userId, score: m.coinsEarned });
    if (score.length) entries.push({ score, m });
    else m.dirty = false;
  }
  const batches: ScoreBatch[] = [];
  for (let i = 0; i < entries.length; i += SCORE_BATCH) {
    const part = entries.slice(i, i + SCORE_BATCH);
    batches.push({ scores: part.flatMap((e) => e.score), commit: () => part.forEach((e) => (e.m.dirty = false)) });
  }
  return batches;
}

let flushing: Promise<void> | null = null;
export function flushLeaderboards(): Promise<void> {
  return (flushing ??= run().finally(() => void (flushing = null)));
}
async function run(): Promise<void> {
  const env = reportEnv();
  if (!env) return;
  try {
    for (const batch of buildScoreBatches(allMirrors())) {
      const res = await postJson(`${env.apiUrl}/v1/leaderboards/hosted/${env.gameId}/report`, { boards: BOARDS, scores: batch.scores }, env.reportToken, 8000);
      console.log("[boxity boards]", res.status, JSON.stringify(res.body));
      if (res.status >= 200 && res.status < 300 && res.body?.ok !== false) batch.commit();
    }
  } catch (err) {
    console.warn("[boxity boards] failed", err);
  }
}
