import assert from "assert";
import type { ColyseusTestServer } from "@colyseus/testing";

import type appConfig from "../src/app.config.js";
import { FULL_DEPART_MS, PARTY_TICK_MS } from "../src/constants.js";
import { WorldState } from "../src/rooms/schema/WorldState.js";
import { sleep } from "./fakePlayers.js";
import { testServer } from "./server.js";

const quiet = (c: any) => {
  for (const t of ["leaderboard", "noProgress", "progress", "bayJoined", "bayRefused", "partyCancelled", "board", "team"]) c.onMessage(t, () => {});
};

describe("parties", () => {
  let colyseus: ColyseusTestServer<typeof appConfig>;
  before(async () => (colyseus = await testServer()));
  beforeEach(async () => await colyseus.cleanup());

  it("has 5 bays and a room size of 20", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    assert.strictEqual(room.state.bays.length, 5);
    assert.strictEqual(room.maxClients, 20);
  });

  it("makes the first player in a bay the deciding leader and refuses others meanwhile", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    quiet(a);
    let refused: any = null;
    quiet(b);
    b.onMessage("bayRefused", (m: any) => (refused = m));
    a.send("enterBay", { bay: 2 });
    await sleep(60);
    const bay = room.state.bays[2];
    assert.strictEqual(bay.phase, "deciding");
    assert.strictEqual(bay.leaderName, "Jaye");
    b.send("enterBay", { bay: 2 });
    await sleep(60);
    assert.strictEqual(refused?.reason, "deciding");
    assert.strictEqual(room.state.players.get(b.sessionId)!.bay, -1);
  });

  it("opens a party, lets others in up to its size, and boards everyone with one party id and seed", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const c = await colyseus.connectTo(room, { userId: "guest-c", username: "Cy" });
    const boards: any[] = [];
    let refused: any = null;
    for (const x of [a, b, c]) quiet(x);
    a.onMessage("board", (m: any) => boards.push(m));
    b.onMessage("board", (m: any) => boards.push(m));
    c.onMessage("bayRefused", (m: any) => (refused = m));

    a.send("enterBay", { bay: 0 });
    await sleep(50);
    a.send("createParty", { size: 2, difficulty: "hard", endless: false, friendsOnly: false });
    await sleep(50);
    const bay = room.state.bays[0];
    assert.strictEqual(bay.phase, "open");
    assert.strictEqual(bay.difficulty, "hard");
    assert.strictEqual(bay.size, 2);

    b.send("enterBay", { bay: 0 });
    await sleep(50);
    assert.strictEqual(bay.count, 2);
    c.send("enterBay", { bay: 0 });
    await sleep(50);
    assert.strictEqual(refused?.reason, "full");

    // Full: it leaves within FULL_DEPART_MS.
    bay.departAt = Date.now() - 1;
    await sleep(400);
    assert.strictEqual(boards.length, 2);
    assert.strictEqual(boards[0].partyId, boards[1].partyId);
    assert.strictEqual(boards[0].seed, boards[1].seed);
    assert.strictEqual(boards[0].difficulty, "hard");
    assert.deepStrictEqual(boards[0].members.sort(), ["Bo", "Jaye"]);
    const pa = room.state.players.get(a.sessionId)!;
    assert.strictEqual(pa.scene, "run");
    assert.strictEqual(pa.party, boards[0].partyId);
    assert.strictEqual(bay.phase, "empty");
  });

  it("makes the tutorial a solo ride from the first car, whatever was asked", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const boards: any[] = [];
    let refused: any = null;
    for (const x of [a, b]) quiet(x);
    a.onMessage("board", (m: any) => boards.push(m));
    b.onMessage("bayRefused", (m: any) => (refused = m));
    a.send("enterBay", { bay: 1 });
    await sleep(50);
    a.send("createParty", { size: 4, difficulty: "tutorial", endless: true, friendsOnly: true, startAt: 5 });
    await sleep(50);
    const bay = room.state.bays[1];
    assert.strictEqual(bay.phase, "open");
    assert.strictEqual(bay.difficulty, "tutorial");
    assert.strictEqual(bay.size, 1);
    assert.strictEqual(bay.endless, false);
    assert.strictEqual(bay.friendsOnly, false);
    assert.strictEqual(bay.startAt, 1);
    b.send("enterBay", { bay: 1 });
    await sleep(50);
    assert.strictEqual(refused?.reason, "full");
    bay.departAt = Date.now() - 1;
    await sleep(400);
    assert.strictEqual(boards.length, 1);
    assert.strictEqual(boards[0].size, 1);
    assert.strictEqual(boards[0].startAt, 1);
    assert.deepStrictEqual(boards[0].members, ["Jaye"]);
  });

  it("boards a solo tutorial straight from the lobby on startTutorial", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const boards: any[] = [];
    quiet(a);
    a.onMessage("board", (m: any) => boards.push(m));
    a.send("enterBay", { bay: 3 });
    await sleep(50);
    a.send("startTutorial");
    await sleep(80);
    assert.strictEqual(boards.length, 1);
    assert.strictEqual(boards[0].difficulty, "tutorial");
    assert.strictEqual(boards[0].size, 1);
    const pa = room.state.players.get(a.sessionId)!;
    assert.strictEqual(pa.scene, "run");
    assert.strictEqual(pa.bay, -1);
    assert.strictEqual(room.state.bays[3].phase, "empty");
    // Already riding: ignored.
    a.send("startTutorial");
    await sleep(80);
    assert.strictEqual(boards.length, 1);
  });

  it("keeps Friends Only parties to the leader's friends", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "u-a", username: "Jaye" });
    const f = await colyseus.connectTo(room, { userId: "u-friend", username: "Pal" });
    const s = await colyseus.connectTo(room, { userId: "u-stranger", username: "Who" });
    let refused: any = null;
    for (const x of [a, f, s]) quiet(x);
    s.onMessage("bayRefused", (m: any) => (refused = m));
    a.send("enterBay", { bay: 1 });
    await sleep(50);
    a.send("createParty", { size: 4, difficulty: "normal", friendsOnly: true, friends: ["u-friend"] });
    await sleep(50);
    f.send("enterBay", { bay: 1 });
    s.send("enterBay", { bay: 1 });
    await sleep(60);
    assert.strictEqual(room.state.players.get(f.sessionId)!.bay, 1);
    assert.strictEqual(refused?.reason, "friends");
  });

  it("frees the bay when the deciding leader cancels or times out, and hands an open party on", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    let cancelled: any = null;
    quiet(a);
    quiet(b);
    a.onMessage("partyCancelled", (m: any) => (cancelled = m));
    a.send("enterBay", { bay: 3 });
    await sleep(50);
    room.state.bays[3].cancelAt = Date.now() - 1;
    await sleep(400);
    assert.strictEqual(cancelled?.reason, "timeout");
    assert.strictEqual(room.state.bays[3].phase, "empty");

    a.send("enterBay", { bay: 4 });
    await sleep(50);
    a.send("createParty", { size: 3 });
    b.send("enterBay", { bay: 4 });
    await sleep(60);
    a.send("leaveBay");
    await sleep(60);
    assert.strictEqual(room.state.bays[4].leaderName, "Bo");
    assert.strictEqual(room.state.bays[4].count, 1);
  });

  it("relays team kills to the sender's own party only", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const o = await colyseus.connectTo(room, { userId: "guest-o", username: "Other" });
    const got: Record<string, any[]> = { b: [], o: [] };
    for (const x of [a, b, o]) quiet(x);
    b.onMessage("team", (m: any) => got.b.push(m));
    o.onMessage("team", (m: any) => got.o.push(m));
    room.state.players.get(a.sessionId)!.party = "p1";
    room.state.players.get(b.sessionId)!.party = "p1";
    room.state.players.get(o.sessionId)!.party = "p2";
    a.send("team", { type: "kill", wagon: 2, index: 1 });
    await sleep(60);
    assert.deepStrictEqual(got.b, [{ type: "kill", wagon: 2, index: 1, from: "Jaye" }]);
    assert.strictEqual(got.o.length, 0);
  });

  it("frees a seat for the next wagons when a teammate still hunting leaves, not when an out one does", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const c = await colyseus.connectTo(room, { userId: "guest-c", username: "Cy" });
    const d = await colyseus.connectTo(room, { userId: "guest-d", username: "Di" });
    const left: any[] = [];
    let partyId = "";
    for (const x of [a, b, c, d]) quiet(x);
    a.onMessage("team", (m: any) => m.type === "left" && left.push(m));
    a.onMessage("board", (m: any) => (partyId = m.partyId));
    a.send("enterBay", { bay: 3 });
    await sleep(50);
    a.send("createParty", { size: 4, difficulty: "normal", endless: false, friendsOnly: false });
    await sleep(50);
    for (const x of [b, c, d]) x.send("enterBay", { bay: 3 });
    await sleep(FULL_DEPART_MS + 2 * PARTY_TICK_MS + 100);
    assert.ok(partyId);
    for (const x of [a, b, c, d]) x.send("runStatus", { status: "ready" });
    a.send("runState", { wagon: 2 });
    b.send("runState", { wagon: 4 });
    d.send("runStatus", { status: "out" });
    await sleep(60);

    b.send("leaveRun"); // quits while hunting: wagons past the furthest one reached get lighter
    await sleep(60);
    assert.deepStrictEqual(left, [{ type: "left", from: "Bo", size: 3, at: 3 }]);
    d.send("leaveRun"); // already out (wrong shot): changes nothing
    await sleep(60);
    assert.strictEqual(left.length, 1);
    c.send("runStatus", { status: "cashed" }); // steps off at a station stop
    await sleep(60);
    assert.deepStrictEqual(left[1], { type: "left", from: "Cy", size: 2, at: 3 });
    await c.leave();
    await sleep(60);
    assert.strictEqual(left.length, 2); // already counted when cashing out
  });

  it("tracks run status and boards the party again once everyone still riding votes Ride Again", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    const b = await colyseus.connectTo(room, { userId: "guest-b", username: "Bo" });
    const c = await colyseus.connectTo(room, { userId: "guest-c", username: "Cy" });
    const boards: Record<string, any[]> = { a: [], b: [], c: [] };
    for (const x of [a, b, c]) quiet(x);
    a.onMessage("board", (m: any) => boards.a.push(m));
    b.onMessage("board", (m: any) => boards.b.push(m));
    c.onMessage("board", (m: any) => boards.c.push(m));
    for (const x of [a, b, c]) {
      const p = room.state.players.get(x.sessionId)!;
      p.party = "p1";
      p.scene = "run";
      p.run = "loading";
    }
    a.send("runStatus", { status: "ready" });
    b.send("runStatus", { status: "bogus" });
    await sleep(50);
    assert.strictEqual(room.state.players.get(a.sessionId)!.run, "ready");
    assert.strictEqual(room.state.players.get(b.sessionId)!.run, "loading");

    const opts = { bay: 1, difficulty: "hard", endless: false, friendsOnly: false, startAt: 1 };
    a.send("rideAgain", opts);
    b.send("rideAgain", opts);
    await sleep(60);
    assert.strictEqual(boards.a.length, 0); // Cy has not voted yet
    c.send("leaveRun"); // ...and goes back to the station instead
    await sleep(60);
    assert.strictEqual(boards.a.length, 1);
    assert.strictEqual(boards.b.length, 1);
    assert.strictEqual(boards.c.length, 0);
    assert.strictEqual(boards.a[0].size, 2);
    assert.strictEqual(boards.a[0].difficulty, "hard");
    assert.strictEqual(boards.a[0].partyId, boards.b[0].partyId);
    assert.notStrictEqual(boards.a[0].partyId, "p1");
    const pa = room.state.players.get(a.sessionId)!;
    assert.strictEqual(pa.run, "loading");
    assert.strictEqual(pa.again, false);
    assert.strictEqual(room.state.players.get(c.sessionId)!.run, "");
  });

  it("bounds poses", async () => {
    const room = await colyseus.createRoom<WorldState>("world", {});
    const a = await colyseus.connectTo(room, { userId: "guest-a", username: "Jaye" });
    quiet(a);
    a.send("pose", { x: 5, y: 1e9, z: "x", yaw: 7, speed: -3, air: true });
    await sleep(50);
    const p = room.state.players.get(a.sessionId)!;
    assert.strictEqual(p.x, 5);
    assert.strictEqual(p.y, 2000);
    assert.strictEqual(p.z, 0);
    assert.ok(Math.abs(p.yaw - (7 - 2 * Math.PI)) < 1e-4);
    assert.strictEqual(p.speed, 3);
    assert.strictEqual(p.air, true);
  });
});
