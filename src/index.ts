import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { installBoxityReporters } from "./boxity/index.js";
import { installRoomReporter } from "./legion-room-reporter.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();

// Listens on PORT (or 2567).
await listen(app);

// Boxity hosting only (no-op without BLOXITY_REPORT_TOKEN / MATCHMAKER_REPORT_URL / BLOXITY_GAME_ID):
// pushes live rooms to the matchmaker so "Open Rooms", Play with friends and join-by-id work.
installRoomReporter();
installBoxityReporters();
