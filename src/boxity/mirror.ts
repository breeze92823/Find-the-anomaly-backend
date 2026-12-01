// In-memory mirror of one signed-in player's counters, read from the saved doc after every
// successful save (values only ever go up, like the doc's $max mirrors). Stats, leaderboards and
// badges read from here. Shared by every room in the process.
export interface Mirror {
  userId: string;
  sessions: number;
  wins: number;
  bestWagon: number;
  found: number;
  coinsEarned: number;
  dirty: boolean; // changed since the boards were last sent
}

const mirrors = new Map<string, Mirror>();
export const allMirrors = () => [...mirrors.values()];
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

export interface Counters {
  wins?: number;
  bestWagon?: number;
  found?: number;
  coinsEarned?: number;
}

export function attachMirror(userId: string, doc?: Counters | null): Mirror {
  let m = mirrors.get(userId);
  if (!m) {
    m = { userId, sessions: 0, wins: num(doc?.wins), bestWagon: num(doc?.bestWagon), found: num(doc?.found), coinsEarned: num(doc?.coinsEarned), dirty: true };
    mirrors.set(userId, m);
  }
  m.sessions++;
  return m;
}
export function detachMirror(userId: string): void {
  const m = mirrors.get(userId);
  if (m) m.sessions = Math.max(0, m.sessions - 1);
}
// Raises the counters to what the saved doc now holds.
export function updateMirror(m: Mirror, c: Counters): void {
  const next = { wins: num(c.wins), bestWagon: num(c.bestWagon), found: num(c.found), coinsEarned: num(c.coinsEarned) };
  for (const k of Object.keys(next) as (keyof typeof next)[]) {
    if (next[k] > m[k]) {
      m[k] = next[k];
      m.dirty = true;
    }
  }
}
export function pruneMirrors(): void {
  for (const [id, m] of mirrors) if (m.sessions === 0 && !m.dirty) mirrors.delete(id);
}
export const mirrorOf = (userId: string) => mirrors.get(userId);
