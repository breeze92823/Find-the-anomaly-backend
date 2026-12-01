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
  SOLO_DIFFICULTIES,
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
// friendsOnly, startAt, friends: [userId] }, cancelParty, rideAgain { bay, difficulty, endless,
// friendsOnly, startAt } (results screen: once every teammate still on the run has voted, they
// all board again together with a new party id and seed), startTutorial (the new-player guide:
// a solo tutorial ride right away).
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
const isSolo = (d: Difficulty) => SOLO_DIFFICULTIES.includes(d);

function send(client: Client | undefined, type: string, payload: unknown) {
  try {
    client?.send(type, payload);
  } catch {
    // Gone meanwhile.
  }
}

export interface RideOptions {
  bay: number;
  difficulty: Difficulty;
  endless: boolean;
  friendsOnly: boolean;
  startAt: number;
}

export class Parties {
  // bay index -> the leader's friend ids (Friends Only parties). Not synced: only gates joins.
  private friends = new Map<number, Set<string>>();
  // party id -> the run options of a Ride Again vote in progress.
  private again = new Map<string, RideOptions>();
  // party id -> the party size the next wagons are dressed for. Starts at the size at departure and
  // drops by one each time a teammate who was still hunting leaves the run (quits, cashes out at a
  // station stop, or is gone for good). Players who are out (wrong shot) do not change it.
  private seats = new Map<string, number>();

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
    const difficulty: Difficulty = isDifficulty(o?.difficulty) ? o.difficulty : "normal";
    // The tutorial is a solo practice ride: whatever size was asked for, it is a party of one.
    const solo = isSolo(difficulty);
    const size = solo ? 1 : typeof o?.size === "number" && Number.isInteger(o.size) ? Math.min(PARTY_MAX, Math.max(1, o.size)) : 1;
    b.size = size;
    b.difficulty = difficulty;
    // Endless is a setting on top of a difficulty, not for the tutorial.
    b.endless = o?.endless === true && b.difficulty !== "tutorial";
    b.friendsOnly = o?.friendsOnly === true && size > 1;
    b.startAt = !solo && typeof o?.startAt === "number" && Number.isInteger(o.startAt) ? Math.min(WAGONS_MAX, Math.max(1, o.startAt)) : 1;
    if (b.friendsOnly) {
      const ids = Array.isArray(o?.friends) ? o.friends.filter((f): f is string => typeof f === "string" && f.length <= 128).slice(0, FRIENDS_MAX) : [];
      this.friends.set(i, new Set(ids));
    }
    b.phase = "open";
    b.cancelAt = 0;
    b.departAt = Date.now() + (size === 1 ? SOLO_DEPART_MS : DEPART_MS);
  }

  // The new-player guide's "Start Tutorial" (client party.startTutorial): a solo practice ride at
  // once, from wherever the player stands in the lobby (out of any bay first).
  tutorial(client: Client) {
    const sid = client.sessionId;
    const p = this.player(sid);
    if (!p || p.scene !== "lobby") return;
    if (p.bay >= 0) this.leave(sid);
    this.board([sid], { bay: 0, difficulty: "tutorial", endless: false, friendsOnly: false, startAt: 1 });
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
    this.board(members, { bay: i, difficulty: b.difficulty as Difficulty, endless: b.endless, friendsOnly: b.friendsOnly, startAt: b.startAt });
    this.reset(i);
  }

  // Sends these players off together: one party id and seed (the run is dressed from the seed).
  private board(members: string[], o: RideOptions) {
    const partyId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
    const seed = (Math.random() * 2 ** 31) | 0;
    const names = members.map((sid) => this.player(sid)?.username || "Player");
    const msg = {
      partyId,
      seed,
      bay: o.bay,
      difficulty: o.difficulty,
      endless: o.endless,
      startAt: o.startAt,
      size: members.length,
      // Friends Only: everyone else in the bay is a friend of the leader (+5% Coins each).
      friends: o.friendsOnly ? members.length - 1 : 0,
      members: names,
    };
    this.seats.set(partyId, members.length);
    for (const sid of members) {
      const p = this.player(sid)!;
      p.party = partyId;
      p.scene = "run";
      p.run = "loading";
      p.again = false;
      p.wagon = Math.max(0, o.startAt - 1);
      send(this.host.clientOf(sid), "board", msg);
    }
  }

  // Results screen: Ride Again. The run options come from the voter (every teammate has the same).
  rideAgain(sid: string, o: CreateOptions & { bay?: unknown }) {
    const p = this.player(sid);
    if (!p || p.scene !== "run" || !p.party) return;
    p.again = true;
    const difficulty = isDifficulty(o?.difficulty) ? o.difficulty : "normal";
    this.again.set(p.party, {
      bay: typeof o?.bay === "number" && Number.isInteger(o.bay) ? Math.min(BAY_COUNT - 1, Math.max(0, o.bay)) : 0,
      difficulty,
      endless: o?.endless === true && difficulty !== "tutorial",
      friendsOnly: o?.friendsOnly === true && !isSolo(difficulty),
      startAt: !isSolo(difficulty) && typeof o?.startAt === "number" && Number.isInteger(o.startAt) ? Math.min(WAGONS_MAX, Math.max(1, o.startAt)) : 1,
    });
    this.checkAgain(p.party);
  }

  // Everyone of this party still on the run (and connected) has voted: they ride again. Also called
  // when someone leaves the run, since the rest may all have voted already.
  checkAgain(party: string): void {
    if (party && this.seats.has(party) && !this.mates(party).length) this.seats.delete(party);
    if (!party || !this.again.has(party)) return;
    const mates: string[] = [];
    this.host.state.players.forEach((p, sid) => {
      if (p.party === party && p.scene === "run" && !p.away) mates.push(sid);
    });
    if (!mates.length) return void this.again.delete(party);
    if (!mates.every((sid) => this.player(sid)!.again)) return;
    const o = this.again.get(party)!;
    this.again.delete(party);
    this.board(mates, o);
  }

  // Everyone of this party still in scene "run" (except `but`).
  private mates(party: string, but = ""): string[] {
    const out: string[] = [];
    this.host.state.players.forEach((p, sid) => {
      if (sid !== but && p.party === party && p.scene === "run") out.push(sid);
    });
    return out;
  }

  // A teammate who was still hunting left the run (`name`; `but` = their session if it is still in
  // the party, e.g. cashing out). The rest get `team { type: "left", from, size, at }`: wagons from
  // index `at` on are dressed for `size` players. `at` is one past the furthest wagon any of them has
  // booted, so no teammate is already in a car that would now be dressed differently.
  seatLost(party: string, name: string, but = ""): void {
    const size = this.seats.get(party);
    if (!party || size === undefined) return;
    const mates = this.mates(party, but);
    if (!mates.length) return void this.seats.delete(party);
    const next = Math.max(1, size - 1);
    this.seats.set(party, next);
    let at = 0;
    for (const sid of mates) at = Math.max(at, (this.player(sid)!.wagon | 0) + 1);
    const msg = { type: "left", from: name || "Player", size: next, at };
    for (const sid of mates) send(this.host.clientOf(sid), "team", msg);
  }
}
