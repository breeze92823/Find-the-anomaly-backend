// Badges this game gives (declared to Boxity on start) and the rules that earn them: a pure
// function of SERVER-owned counters, never of a client message.
export type Rarity = "common" | "uncommon" | "rare" | "epic" | "legendary";
export interface BadgeDef {
  key: string; // permanent: never rename or reuse
  name: string;
  description: string;
  icon: string;
  rarity: Rarity;
}

export const BADGES: BadgeDef[] = [
  { key: "welcome", name: "All Aboard", description: "Join Find the Anomaly.", icon: "🚂", rarity: "common" },
  { key: "sharp_eye", name: "Sharp Eye", description: "Find your first anomaly.", icon: "👁️", rarity: "common" },
  { key: "detective", name: "Detective", description: "Find 25 anomalies.", icon: "🔍", rarity: "uncommon" },
  { key: "inspector", name: "Inspector", description: "Find 100 anomalies.", icon: "🕵️", rarity: "rare" },
  { key: "first_win", name: "Safe Arrival", description: "Win your first ride.", icon: "🏁", rarity: "common" },
  { key: "winner_10", name: "Regular Rider", description: "Win 10 rides.", icon: "🎟️", rarity: "uncommon" },
  { key: "winner_50", name: "Conductor", description: "Win 50 rides.", icon: "🎩", rarity: "epic" },
  { key: "wagon_10", name: "Ten Wagons Deep", description: "Reach wagon 10.", icon: "🚃", rarity: "uncommon" },
  { key: "wagon_50", name: "Long Haul", description: "Reach wagon 50.", icon: "🚆", rarity: "rare" },
  { key: "wagon_100", name: "Endless Line", description: "Reach wagon 100.", icon: "🌌", rarity: "legendary" },
];

export interface BadgeCounters {
  wins: number;
  bestWagon: number;
  found: number;
}

export function badgesFor(c: BadgeCounters): string[] {
  const out = ["welcome"];
  if (c.found >= 1) out.push("sharp_eye");
  if (c.found >= 25) out.push("detective");
  if (c.found >= 100) out.push("inspector");
  if (c.wins >= 1) out.push("first_win");
  if (c.wins >= 10) out.push("winner_10");
  if (c.wins >= 50) out.push("winner_50");
  if (c.bestWagon >= 10) out.push("wagon_10");
  if (c.bestWagon >= 50) out.push("wagon_50");
  if (c.bestWagon >= 100) out.push("wagon_100");
  return out;
}
