import { schema, t, type SchemaType } from "@colyseus/schema";

// The live roster: who is in the room, where they stand and what they look like. Durable progress
// lives in Mongo (src/db.ts). To sync something new about a player, add a field here and accept it
// in a WorldRoom message.
export const PlayerState = schema(
  {
    username: t.string().default(""), // client-reported Bloxity displayName/username, not validated
    signedIn: t.boolean().default(false), // has a Bloxity id: only signed-in players are saved
    pfp: t.string().default(""), // Bloxity profile picture URL ("" = none)
    // Presence (message `pose`, ~10/s). Feet position in the scene the player is in: the lobby hall,
    // or the run's wagon scene (only teammates on the same wagon are drawn there).
    x: t.float32().default(0),
    y: t.float32().default(0),
    z: t.float32().default(0),
    yaw: t.float32().default(0),
    speed: t.float32().default(0), // horizontal m/s (drives the run animation)
    air: t.boolean().default(false), // airborne (jump pose)
    avatar: t.string().default(""), // Bloxity equipped-avatar JSON ("" = default look), message `setAvatar`
    // Where the player is: "lobby", or "run" (riding the train with their party).
    scene: t.string().default("lobby"),
    // The party this player rides with ("" = none). Set by the server when a bay departs.
    party: t.string().default(""),
    wagon: t.uint8().default(0), // 0-based wagon of the run (message `runState`)
    // Where the player is in the run (message `runStatus`): "" (lobby), "loading" (boarded, the
    // wagon still loading: set by the server at departure), "ready" (riding), "out" (shot a
    // passenger: spectating the team), "won" / "lost" / "cashed" (the run is over for them: the results screen; cashed = left at a
    // station stop with the streak pot).
    run: t.string().default(""),
    again: t.boolean().default(false), // voted Ride Again on the results screen (message `rideAgain`)
    bay: t.int8().default(-1), // platform bay (0-based) the player is waiting in, -1 = none
    away: t.boolean().default(false), // connection dropped, waiting RECONNECT_SECONDS: not drawn
  },
  "PlayerState",
);
export type PlayerState = SchemaType<typeof PlayerState>;

// One platform bay in the lobby (party.ts). phase:
//   "empty"     nobody waiting ("PLATFORM n / STEP IN TO START A PARTY")
//   "deciding"  the leader has the Create Party window open ("NAME'S PARTY / DECIDING...")
//   "open"      waiting for players until departAt ("NAME'S PARTY / HARD · 2/4 PLAYERS · OPEN")
export const BayState = schema(
  {
    phase: t.string().default("empty"),
    leader: t.string().default(""), // sessionId
    leaderName: t.string().default(""),
    size: t.uint8().default(1), // party size picked by the leader (1-4)
    count: t.uint8().default(0), // players standing in the bay
    difficulty: t.string().default("normal"),
    endless: t.boolean().default(false),
    friendsOnly: t.boolean().default(false),
    startAt: t.uint8().default(1), // 1-based wagon the run starts at (checkpoint)
    departAt: t.float64().default(0), // server epoch ms ("DEPARTS IN n")
    cancelAt: t.float64().default(0), // server epoch ms the deciding window auto-cancels
  },
  "BayState",
);
export type BayState = SchemaType<typeof BayState>;

export const WorldState = schema(
  {
    players: t.map(PlayerState), // keyed by sessionId
    bays: t.array(BayState), // BAY_COUNT platform bays
    serverTime: t.float64().default(0), // server epoch ms, refreshed every party tick (client clock offset)
  },
  "WorldState",
);
export type WorldState = SchemaType<typeof WorldState>;
