// The leaderboards this game declares to Boxity. The CLIENT passes the same array to
// Legion.SDK.leaderboard.define() (src/config.js BOARDS): keep the two identical.
export interface BoardDef {
  id: string;
  label: string;
  order: "desc" | "asc";
  mode: "best" | "sum" | "latest";
  format: "number" | "compact" | "time";
  reset: "none" | "daily" | "weekly" | "monthly";
}

export const BOARDS: BoardDef[] = [
  { id: "wins", label: "Wins", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "wagon", label: "Best wagon", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "found", label: "Anomalies found", order: "desc", mode: "best", format: "number", reset: "none" },
  { id: "coins", label: "Coins earned", order: "desc", mode: "best", format: "compact", reset: "weekly" },
];
