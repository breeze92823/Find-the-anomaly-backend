import type { Client } from "colyseus";

import {
  BAY_COUNT,
  DECIDE_MS,
  DEPART_MS,
  DIFFICULTIES,
  FRIENDS_MAX,
  FULL_DEPART_MS,
  PARTY_MAX,
  SOLO_DEPART_MS,
  WAGONS_MAX,
  type Difficulty,
} from "./constants.js";
import { BayState, type PlayerState, type WorldState } from "./rooms/schema/WorldState.js";

// The lobby's platform bays, server-authoritative so every player in the room sees the same
// parties. A player stepping onto an empty bay becomes its leader and gets the Create Party window
// (phase "deciding"); once created the bay is "open" and others can step in until it departs. On
// departure every member gets `board` with the same partyId and seed: the run is dressed from the
// seed, so teammates ride the same train, and the roster's `party` field lets clients draw only
// their own team inside the wagon.
//
// Client -> server: enterBay { bay }, leaveBay, createParty { size, difficulty, endless,
// friendsOnly, startAt, friends: [userId] }, cancelParty.
// Server -> client: bayJoined { bay, leader }, bayRefused { bay, reason: "deciding" | "full" |
// "friends" | "busy" }, partyCancelled { bay, reason: "timeout" | "cancelled" }, board { ... }.

export interface PartyHost {
  state: WorldState;
  clientOf(sessionId: string): Client | undefined;
  userIdOf(sessionId: string): string;
}

export interface CreateOptions {
  size?: unknown;
  difficulty?: unknown;
  endless?: unknown;
  friendsOnly?: unknown;
  startAt?: unknown;
  friends?: unknown;
}

const isDifficulty = (v: unknown): v is Difficulty => typeof v === "string" && (DIFFICULTIES as readonly string[]).includes(v);

function send(client: Client | undefined, type: string, payload: unknown) {
  try {
    client?.send(type, payload);
  } catch {
    // Gone meanwhile.
  }
}

export class Parties {
  // bay index -> the leader's friend ids (Friends Only parties). Not synced: only gates joins.
  private friends = new Map<number, Set<string>>();

  constructor(private host: PartyHost) {
    for (let i = 0; i < BAY_COUNT; i++) host.state.bays.push(new BayState());
  }

  private get bays() {
    return this.host.state.bays;
  }
  private player(sid: string): PlayerState | undefined {
    return this.host.state.players.get(sid);
  }
  private members(bay: number): string[] {
    const out: string[] = [];
    this.host.state.players.forEach((p, sid) => {
      if (p.bay === bay) out.push(sid);
    });
    return out;
  }
  private reset(i: number) {
    const b = this.bays[i];
    b.phase = "empty";
    b.leader = b.leaderName = "";
    b.size = 1;
    b.count = 0;
    b.difficulty = "normal";
    b.endless = b.friendsOnly = false;
    b.startAt = 1;
    b.departAt = b.cancelAt = 0;
    this.friends.delete(i);
    for (const sid of this.members(i)) this.player(sid)!.bay = -1;
  }

  enter(client: Client, raw: unknown) {
    const sid = client.sessionId;
    const p = this.player(sid);
    const i = typeof raw === "number" ? raw : typeof (raw as any)?.bay === "number" ? (raw as any).bay : -1;
    if (!p || !Number.isInteger(i) || i < 0 || i >= BAY_COUNT) return;
    if (p.bay === i) return; // already in
    if (p.scene !== "lobby") return send(client, "bayRefused", { bay: i, reason: "busy" });
    if (p.bay >= 0) this.leave(sid);
    const b = this.bays[i];
    const now = Date.now();
    if (b.phase === "empty") {
      p.bay = i;
      b.phase = "deciding";
      b.leader = sid;
      b.leaderName = p.username || "Player";
      b.count = 1;
      b.cancelAt = now + DECIDE_MS;
      return send(client, "bayJoined", { bay: i, leader: true });
    }
    if (b.phase === "deciding") return send(client, "bayRefused", { bay: i, reason: "deciding" });
    // Open: room left, and a friend of the leader's when Friends Only.
    if (b.count >= b.size) return send(client, "bayRefused", { bay: i, reason: "full" });
    if (b.friendsOnly && !this.friends.get(i)?.has(this.host.userIdOf(sid))) return send(client, "bayRefused", { bay: i, reason: "friends" });
    p.bay = i;
    b.count = this.members(i).length;
    if (b.count >= b.size) b.departAt = Math.min(b.departAt, now + FULL_DEPART_MS);
    send(client, "bayJoined", { bay: i, leader: false });
  }

  // The player stepped out (or left the room / went into a run).
  leave(sid: string) {
    const p = this.player(sid);
    const i = p?.bay ?? -1;
    if (!p || i < 0) return;
    p.bay = -1;
    const b = this.bays[i];
    const rest = this.members(i);
    if (!rest.length || b.phase === "deciding") return this.reset(i);
    b.count = rest.length;
    if (b.leader === sid) {
      // The party lives on under someone still waiting.
      b.leader = rest[0];
      b.leaderName = this.player(rest[0])?.username || "Player";
    }
  }

  create(client: Client, o: CreateOptions) {
    const sid = client.sessionId;
    const p = this.player(sid);
    const i = p?.bay ?? -1;
    if (!p || i < 0) return;
    const b = this.bays[i];
    if (b.phase !== "deciding" || b.leader !== sid) return;
    const size = typeof o?.size === "number" && Number.isInteger(o.size) ? Math.min(PARTY_MAX, Math.max(1, o.size)) : 1;
    b.size = size;
    b.difficulty = isDifficulty(o?.difficulty) ? o.difficulty : "normal";
    // Endless is a setting on top of a difficulty, not for the tutorial.
    b.endless = o?.endless === true && b.difficulty !== "tutorial";
    b.friendsOnly = o?.friendsOnly === true && size > 1;
    b.startAt = typeof o?.startAt === "number" && Number.isInteger(o.startAt) ? Math.min(WAGONS_MAX, Math.max(1, o.startAt)) : 1;
    if (b.friendsOnly) {
      const ids = Array.isArray(o?.friends) ? o.friends.filter((f): f is string => typeof f === "string" && f.length <= 128).slice(0, FRIENDS_MAX) : [];
      this.friends.set(i, new Set(ids));
    }
    b.phase = "open";
    b.cancelAt = 0;
    b.departAt = Date.now() + (size === 1 ? SOLO_DEPART_MS : DEPART_MS);
  }

  // The leader closed the window (Cancel / X): the bay frees up; they must step out and in again.
  cancel(client: Client) {
    const p = this.player(client.sessionId);
    const i = p?.bay ?? -1;
    if (!p || i < 0) return;
    const b = this.bays[i];
    if (b.leader !== client.sessionId) return this.leave(client.sessionId);
    if (b.phase === "deciding") {
      this.reset(i);
      send(client, "partyCancelled", { bay: i, reason: "cancelled" });
    } else this.leave(client.sessionId);
  }

  // Every PARTY_TICK_MS: auto-cancel stale windows, send off parties whose time is up.
  tick(now = Date.now()) {
    this.host.state.serverTime = now;
    this.bays.forEach((b, i) => {
      if (b.phase === "deciding" && now >= b.cancelAt) {
        const leader = b.leader;
        this.reset(i);
        send(this.host.clientOf(leader), "partyCancelled", { bay: i, reason: "timeout" });
      } else if (b.phase === "open" && now >= b.departAt) this.depart(i);
    });
  }

  private depart(i: number) {
    const b = this.bays[i];
    const members = this.members(i);
    if (!members.length) return this.reset(i);
    const partyId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const seed = (Math.random() * 2 ** 31) | 0;
    const names = members.map((sid) => this.player(sid)?.username || "Player");
    const msg = {
      partyId,
      seed,
      bay: i,
      difficulty: b.difficulty,
      endless: b.endless,
      startAt: b.startAt,
      size: members.length,
      // Friends Only: everyone else in the bay is a friend of the leader (+5% Coins each).
      friends: b.friendsOnly ? members.length - 1 : 0,
      members: names,
    };
    for (const sid of members) {
      const p = this.player(sid)!;
      p.party = partyId;
      p.scene = "run";
      p.wagon = Math.max(0, b.startAt - 1);
      send(this.host.clientOf(sid), "board", msg);
    }
    this.reset(i);
  }
}
