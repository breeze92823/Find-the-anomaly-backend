import { Room, Client, CloseCode } from "colyseus";
import { WorldState, PlayerState } from "./schema/WorldState.js";
import {
  AVATAR_MAX_LEN,
  AD,
  GUEST_ID_PREFIX,
  ID_PATTERN,
  LEADERBOARD_EVERY_MS,
  NAME_MAX,
  PARTY_TICK_MS,
  PFP_MAX_LEN,
  POSE_LIMIT,
  RECONNECT_SECONDS,
  ROOM_MAX_CLIENTS,
  SPEED_MAX,
  WAGON_INDEX_MAX,
} from "../constants.js";
import { Parties } from "../party.js";
import { getPlayers, type PlayerDoc } from "../db.js";
import { boardMirrors, sanitizeProgress } from "../sanitize.js";
import { ranksOf, topBoards } from "../leaderboard.js";
import { AdGate, verifyAdToken } from "../boxity/ads.js";
import { attachMirror, detachMirror, updateMirror, type Mirror } from "../boxity/mirror.js";
import { badgeCheck, badgeJoin } from "../boxity/index.js";

const RUN_STATUSES = ["ready", "out", "won", "lost", "cashed"];
// Still hunting: a player in one of these who leaves the run frees a seat (lighter next wagons).
const HUNTING = ["loading", "ready"];

function sanitizeName(raw: unknown): string {
  return typeof raw === "string" ? raw.slice(0, NAME_MAX) : "";
}

// A finite number clamped to -lim..lim, or null (the field is left as it was).
function bounded(v: unknown, lim: number): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : null;
}

function wrapAngle(a: number): number {
  return Math.atan2(Math.sin(a), Math.cos(a));
}

function sanitizePfp(raw: unknown): string {
  return typeof raw === "string" && raw.length <= PFP_MAX_LEN && /^https?:\/\//i.test(raw) ? raw : "";
}

/**
 * Room every client joins via `client.joinOrCreate("world", { userId, username, pfp })`. Loads and
 * saves each signed-in player's progress (MongoDB, see db.ts): the client's whole store.js save
 * (coins, items, upgrades, quests, stats, Anomaly Index...). The game is client-authoritative: no
 * gameplay rules live here, saves are only bounded (sanitize.ts). Full rooms spill into a fresh
 * one automatically (maxClients).
 */
export class WorldRoom extends Room<{ state: WorldState }> {
  state = new WorldState();
  maxClients = ROOM_MAX_CLIENTS;

  // sessionId -> user id (Bloxity id). Deliberately NOT part of WorldState: it only gates this
  // room's own Mongo reads/writes. Guests have no entry.
  private adGate = new AdGate();
  userIds = new Map<string, string>();
  // Boxity counters mirror of each signed-in session (stats, leaderboards, badges).
  private mirrorOf = new Map<string, { userId: string; m: Mirror }>();

  // sessionIds that already got a progress/noProgress answer for their current identity.
  private identified = new Set<string>();
  // sessionIds whose current identity's save has been read: only these may write. A save sent
  // before the load answered would overwrite the stored progress with a fresh player's defaults.
  private loaded = new Set<string>();

  // The platform bays (party.ts).
  parties = new Parties({
    state: this.state,
    clientOf: (sid) => this.clients.find((c) => c.sessionId === sid),
    userIdOf: (sid) => this.userIds.get(sid) ?? "",
  });

  messages = {
    // Debounced push of the client's whole progress. Upserts, so a first save creates the document.
    saveProgress: async (client: Client, msg: unknown) => {
      const p = this.state.players.get(client.sessionId);
      const patch = sanitizeProgress(msg);
      if (!p || !patch || !this.loaded.has(client.sessionId)) return;

      const userId = this.userIds.get(client.sessionId);
      if (!userId) return;
      const players = getPlayers();
      if (!players) return; // Mongo unset/unreachable -- degrade silently
      // The leaderboard mirrors only ever go up ($max), so a stale or replayed save can't lower a rank.
      const mirrors = boardMirrors(patch);
      try {
        await players.updateOne(
          { _id: userId },
          {
            // Display name comes from this connection's own PlayerState, not `msg`.
            $set: { ...patch, username: p.username || "Player", updatedAt: new Date() },
            ...(Object.keys(mirrors).length > 0 && { $max: mirrors }),
            $setOnInsert: { version: 1 },
          },
          { upsert: true },
        );
        const held = this.mirrorOf.get(client.sessionId);
        if (held && held.userId === userId) {
          updateMirror(held.m, { wins: mirrors.wins, bestWagon: mirrors.bestWagon, found: mirrors.found, coinsEarned: mirrors.coinsEarned });
          void badgeCheck(held.m);
        }
      } catch (err) {
        console.warn("[WorldRoom] saveProgress failed", err);
      }
    },
    // Re-states identity after a login/logout that happens AFTER join (a guest who signs in
    // mid-session). The server answers with progress/noProgress for the new identity.
    identify: (client: Client, msg: { username?: string; userId?: string; pfp?: string }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      if (typeof msg?.username === "string") p.username = sanitizeName(msg.username);
      if (typeof msg?.pfp === "string") p.pfp = sanitizePfp(msg.pfp);
      if (typeof msg?.userId === "string") this.setUserId(client, p, msg.userId);
    },

    // --- Presence: relayed through the roster, only bounded -------------------------------
    pose: (client: Client, msg: { x?: unknown; y?: unknown; z?: unknown; yaw?: unknown; speed?: unknown; air?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      this.applyPose(p, msg);
    },
    // A Boxity emote pick, relayed to everyone else (clients play the catalogue clip they know by id).
    emote: (client: Client, msg: { id?: unknown }) => {
      if (!this.state.players.get(client.sessionId) || typeof msg?.id !== "string" || !ID_PATTERN.test(msg.id)) return;
      this.broadcast("emote", { id: msg.id, from: client.sessionId }, { except: client });
    },
    // A rewarded ad finished on the client: check its token with Boxity, then tell the client to grant
    // the Free Chest bonus (the save is client-authoritative, so the server never writes coins itself).
    adReward: async (client: Client, msg: { placement?: unknown; kind?: unknown; token?: unknown; nonce?: unknown }) => {
      const nonce = typeof msg?.nonce === "string" ? msg.nonce.slice(0, 32) : "";
      const kind = typeof msg?.kind === "string" ? msg.kind : "";
      const deny = (reason: string) => client.send("adResult", { ok: false, kind, nonce, reason });
      if (msg?.placement !== AD.placement || !(AD.kinds as readonly string[]).includes(kind)) return deny("placement");
      const userId = this.userIds.get(client.sessionId);
      if (!userId || !this.loaded.has(client.sessionId)) return deny("guest");
      const token = typeof msg?.token === "string" ? msg.token : "";
      if (token.length < 8 || token.length > 4096) return deny("token");
      const why = this.adGate.check(client.sessionId);
      if (why) return deny(why);
      let valid = false;
      try {
        valid = await verifyAdToken(token);
      } catch {
        valid = false;
      }
      if (!valid) {
        this.adGate.refund(client.sessionId);
        return deny("token");
      }
      client.send("adResult", { ok: true, kind, nonce });
    },
    setAvatar: (client: Client, msg: { avatar?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (p && typeof msg?.avatar === "string" && msg.avatar.length <= AVATAR_MAX_LEN) p.avatar = msg.avatar;
    },

    // --- Parties (party.ts) -------------------------------------------------------------
    enterBay: (client: Client, msg: unknown) => this.parties.enter(client, msg),
    leaveBay: (client: Client) => this.parties.leave(client.sessionId),
    createParty: (client: Client, msg: unknown) => this.parties.create(client, (msg ?? {}) as object),
    cancelParty: (client: Client) => this.parties.cancel(client),
    startTutorial: (client: Client) => this.parties.tutorial(client),

    // --- The run: which wagon the player is on; team events to their own party only ------
    runState: (client: Client, msg: { wagon?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || p.scene !== "run") return;
      if (typeof msg?.wagon === "number" && Number.isInteger(msg.wagon)) p.wagon = Math.max(0, Math.min(WAGON_INDEX_MAX, msg.wagon));
    },
    // { type: "kill", wagon, index } (a monster shot down: teammates on that wagon see it die too).
    team: (client: Client, msg: { type?: unknown; wagon?: unknown; index?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || !p.party || msg?.type !== "kill") return;
      const wagon = typeof msg.wagon === "number" && Number.isInteger(msg.wagon) ? msg.wagon : -1;
      const index = typeof msg.index === "number" && Number.isInteger(msg.index) ? msg.index : -1;
      if (wagon < 0 || index < 0 || index > 16) return;
      const out = { type: "kill", wagon, index, from: p.username || "Player" };
      for (const c of this.clients) {
        if (c.sessionId === client.sessionId || this.state.players.get(c.sessionId)?.party !== p.party) continue;
        try {
          c.send("team", out);
        } catch {
          // Gone meanwhile.
        }
      }
    },
    // Where the player is in the run: "ready" (loaded, riding), "out" (shot a passenger: spectating),
    // "won" / "lost" / "cashed" (results screen; cashed = stepped off at a station stop with the
    // streak pot). "loading" is set by the server when the party departs.
    runStatus: (client: Client, msg: { status?: unknown }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p || p.scene !== "run" || typeof msg?.status !== "string" || !RUN_STATUSES.includes(msg.status)) return;
      const wasHunting = HUNTING.includes(p.run);
      p.run = msg.status;
      // Cashing out at a station stop steps off the train: the team rides on with one seat fewer.
      if (wasHunting && msg.status === "cashed") this.parties.seatLost(p.party, p.username, client.sessionId);
    },
    // Results screen: this player votes to ride again with the same party (party.ts).
    rideAgain: (client: Client, msg: unknown) => this.parties.rideAgain(client.sessionId, (msg ?? {}) as object),
    // Back in the lobby (run over, or quit).
    leaveRun: (client: Client) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      const party = p.party;
      const quit = p.scene === "run" && HUNTING.includes(p.run);
      p.scene = "lobby";
      p.party = "";
      p.wagon = 0;
      p.run = "";
      p.again = false;
      if (quit) this.parties.seatLost(party, p.username); // quit mid-run: the team rides lighter
      this.parties.checkAgain(party); // the rest may all have voted to ride again
    },
  };

  private applyPose(p: PlayerState, msg: { x?: unknown; y?: unknown; z?: unknown; yaw?: unknown; speed?: unknown; air?: unknown } | undefined) {
    const x = bounded(msg?.x, POSE_LIMIT);
    const y = bounded(msg?.y, POSE_LIMIT);
    const z = bounded(msg?.z, POSE_LIMIT);
    const yaw = bounded(msg?.yaw, 1e6);
    const speed = bounded(msg?.speed, SPEED_MAX);
    if (x !== null) p.x = x;
    if (y !== null) p.y = y;
    if (z !== null) p.z = z;
    if (yaw !== null) p.yaw = wrapAngle(yaw);
    if (speed !== null) p.speed = Math.abs(speed);
    if (typeof msg?.air === "boolean") p.air = msg.air;
  }

  // Leaderboards (leaderboard.ts): everyone gets the top lists + their own ranks every
  // LEADERBOARD_EVERY_MS, and once right after their save loads.
  onCreate() {
    this.clock.setInterval(() => {
      for (const c of this.clients) void this.sendLeaderboard(c);
    }, LEADERBOARD_EVERY_MS);
    this.parties.tick();
    this.clock.setInterval(() => this.parties.tick(), PARTY_TICK_MS);
  }

  // `leaderboard` { boards: { coins|wins|wagon|found: [{ name, value }] }, ranks: { stat: n | null } }.
  private async sendLeaderboard(client: Client) {
    const userId = this.userIds.get(client.sessionId) ?? "";
    const [boards, ranks] = await Promise.all([topBoards(), ranksOf(userId)]);
    if (!this.state.players.has(client.sessionId)) return;
    try {
      client.send("leaderboard", { boards, ranks });
    } catch {
      // Gone meanwhile.
    }
  }

  onJoin(client: Client, options?: { username?: string; userId?: string; pfp?: string; avatar?: unknown; pose?: any }) {
    const p = new PlayerState();
    p.username = sanitizeName(options?.username);
    p.pfp = sanitizePfp(options?.pfp);
    if (typeof options?.avatar === "string" && options.avatar.length <= AVATAR_MAX_LEN) p.avatar = options.avatar;
    this.applyPose(p, options?.pose);
    this.state.players.set(client.sessionId, p);
    this.setUserId(client, p, typeof options?.userId === "string" ? options.userId : "");
  }

  // A deliberate `room.leave()` closes with CONSENTED -- drop the player at once. Anything
  // else (WiFi blip, backgrounded tab) gets RECONNECT_SECONDS to reconnect with the same session.
  async onLeave(client: Client, code?: number) {
    // Nobody waits in a bay for a player who dropped: their spot frees up at once.
    this.parties.leave(client.sessionId);
    if (code === CloseCode.CONSENTED) {
      void this.stampLastSeen(client.sessionId);
      this.forgetSession(client.sessionId);
      return;
    }
    // Hidden from the others while away: nobody should see a frozen player for RECONNECT_SECONDS.
    const p = this.state.players.get(client.sessionId);
    if (p) p.away = true;
    try {
      await this.allowReconnection(client, RECONNECT_SECONDS);
      if (p) p.away = false;
    } catch {
      void this.stampLastSeen(client.sessionId);
      this.forgetSession(client.sessionId);
    }
  }

  // Server-clock "last seen" for a player who has really gone. Call before forgetSession.
  private async stampLastSeen(sessionId: string) {
    const userId = this.userIds.get(sessionId);
    const players = getPlayers();
    if (!userId || !players) return;
    try {
      await players.updateOne({ _id: userId }, { $set: { lastSeen: Date.now() } });
    } catch (err) {
      console.warn("[WorldRoom] stampLastSeen failed", err);
    }
  }

  private dropMirror(sessionId: string) {
    const held = this.mirrorOf.get(sessionId);
    if (!held) return;
    detachMirror(held.userId);
    this.mirrorOf.delete(sessionId);
  }

  // Drops a session's per-connection bookkeeping.
  private forgetSession(sessionId: string) {
    this.parties.leave(sessionId);
    const gone = this.state.players.get(sessionId);
    const party = gone?.party ?? "";
    const quit = !!gone && gone.scene === "run" && HUNTING.includes(gone.run);
    this.state.players.delete(sessionId);
    if (quit) this.parties.seatLost(party, gone!.username); // gone for good mid-run
    this.parties.checkAgain(party);
    this.dropMirror(sessionId);
    this.adGate.forget(sessionId);
    this.userIds.delete(sessionId);
    this.identified.delete(sessionId);
    this.loaded.delete(sessionId);
  }

  // Client-trusted Bloxity user id (guest ids are dropped, see GUEST_ID_PREFIX). A forged id can
  // only read/overwrite the SENDER's own save (there is no cross-player read in `saveProgress`).
  // Called from both onJoin and `identify`; answers with progress / noProgress / serverError.
  private setUserId(client: Client, p: PlayerState, raw: string) {
    let userId = raw.slice(0, 128);
    // Guests (client-made `guest-...` ids) get no identity: nothing is loaded or saved for them.
    if (userId.startsWith(GUEST_ID_PREFIX)) userId = "";
    const prev = this.userIds.get(client.sessionId) || "";
    // No change (e.g. a username-only identify) -- but the very first call must still answer.
    if (userId === prev && this.identified.has(client.sessionId)) return;
    this.identified.add(client.sessionId);
    this.loaded.delete(client.sessionId); // no writes until the new identity's save is read
    this.dropMirror(client.sessionId);
    p.signedIn = !!userId;

    if (userId) {
      // Evict any OTHER live session already claiming this account, so one account never has
      // two writers (a crashed tab lingers up to RECONNECT_SECONDS via allowReconnection in onLeave).
      for (const [sid, uid] of this.userIds) {
        if (sid === client.sessionId || uid !== userId) continue;
        this.forgetSession(sid);
        const stale = this.clients.find((c) => c.sessionId === sid);
        if (stale) {
          try {
            stale.send("replaced", {}); // the client must not rejoin, or two tabs would evict each other forever
            stale.leave(CloseCode.CONSENTED);
          } catch {
            // Already gone -- nothing to clean up.
          }
        }
      }
      this.userIds.set(client.sessionId, userId);
    } else {
      // No identity: stop persisting for this connection. (The client flushes a final
      // saveProgress under the OLD id before sending `identify`.)
      this.userIds.delete(client.sessionId);
    }

    void this.loadProgress(client, userId, p);
  }

  // Sends the saved doc to just this client so it can hydrate its state ("progress"), or
  // "noProgress" when there is nothing to load (new account, guest, or Mongo unset). Both carry
  // `serverTime` so the client can run its chest cooldown and quest day on the server's clock. A
  // failed read sends "serverError" and keeps saving off, so a save that could not be read is never
  // overwritten.
  private async loadProgress(client: Client, userId: string, p: PlayerState) {
    const players = getPlayers();
    let doc: PlayerDoc | null = null;
    if (userId && players) {
      try {
        doc = await players.findOne({ _id: userId });
      } catch (err) {
        console.warn("[WorldRoom] loadProgress failed", err);
        client.send("serverError", {});
        return;
      }
    }
    // The player may have left, or switched identity again, while the read was in flight.
    if (this.state.players.get(client.sessionId) !== p || (this.userIds.get(client.sessionId) ?? "") !== userId) return;

    this.loaded.add(client.sessionId);
    if (userId) {
      this.dropMirror(client.sessionId);
      const m = attachMirror(userId, doc);
      this.mirrorOf.set(client.sessionId, { userId, m });
      badgeJoin(m);
    }
    const serverTime = Date.now();
    if (!doc) client.send("noProgress", { serverTime });
    else client.send("progress", { ...(sanitizeProgress(doc) ?? {}), serverTime });
    void this.sendLeaderboard(client);
  }
}
