import assert from "assert";

import { COINS_MAX, WAGONS_MAX } from "../src/constants.js";
import { boardMirrors, sanitizeProgress } from "../src/sanitize.js";

describe("sanitizeProgress", () => {
  it("rejects non-objects and bounds numbers", () => {
    assert.strictEqual(sanitizeProgress(null), null);
    assert.strictEqual(sanitizeProgress([1]), null);
    const out = sanitizeProgress({ coins: 1e40, chestAt: NaN, starterPack: "yes", conductorBundle: true, hack: "x" })!;
    assert.strictEqual(out.coins, COINS_MAX);
    assert.strictEqual(out.chestAt, undefined);
    assert.strictEqual(out.starterPack, undefined);
    assert.strictEqual(out.conductorBundle, true);
    assert.ok(!("hack" in out));
    assert.strictEqual(sanitizeProgress({ coins: -5 })!.coins, 0);
  });

  it("keeps well-formed ids and only equips an owned item", () => {
    const out = sanitizeProgress({ items: ["lantern", "gold-ticket", "lantern", "Bad Id!", 7], equipped: "lantern", upgrades: { speed: 2.9, "bad id": 1, coins: "x" } })!;
    assert.deepStrictEqual(out.items, ["lantern", "gold-ticket"]);
    assert.strictEqual(out.equipped, "lantern");
    assert.deepStrictEqual(out.upgrades, { speed: 2 });
    assert.strictEqual(sanitizeProgress({ items: ["lantern"], equipped: "whistle" })!.equipped, undefined);
    assert.strictEqual(sanitizeProgress({ equipped: null })!.equipped, null);
  });

  it("bounds the quests and stats blocks", () => {
    const out = sanitizeProgress({
      quests: { day: "2026-12-01", progress: { walk: 120.5, visit: [1, 1, 3, 99, "x"], "bad id": 3 }, claimed: { walk: true, jump: "yes" } },
      stats: { walked: 12, wins: 3, coinsEarned: 1e40, bestWagon: 500, platforms: [2, 2, 5, 40], "bad id": 1, played: "x" },
      index: ["neck", "neck", "Bad Id!", "eyes"],
      cleared: [1, 1, 2, 0, 3.5, 999],
    })!;
    assert.deepStrictEqual(out.quests, { day: "2026-12-01", progress: { walk: 120.5, visit: [1, 3] }, claimed: { walk: true } });
    assert.deepStrictEqual(out.stats, { platforms: [2, 5], walked: 12, wins: 3, coinsEarned: COINS_MAX, bestWagon: WAGONS_MAX });
    assert.deepStrictEqual(out.index, ["neck", "eyes"]);
    assert.deepStrictEqual(out.cleared, [1, 2]);
    assert.strictEqual(sanitizeProgress({ quests: { day: "yesterday", progress: {}, claimed: {} } })!.quests, undefined);
  });

  it("keeps the new-player guide state only when it is a known one", () => {
    assert.strictEqual(sanitizeProgress({ tutorial: "done" })!.tutorial, "done");
    assert.strictEqual(sanitizeProgress({ tutorial: "skipped" })!.tutorial, "skipped");
    assert.strictEqual(sanitizeProgress({ tutorial: "" })!.tutorial, "");
    assert.strictEqual(sanitizeProgress({ tutorial: "hacked" })!.tutorial, undefined);
    assert.strictEqual(sanitizeProgress({ tutorial: 1 })!.tutorial, undefined);
  });

  it("mirrors the leaderboard stats", () => {
    const patch = sanitizeProgress({ stats: { coinsEarned: 900, wins: 4, bestWagon: 7, platforms: [] }, index: ["neck", "eyes", "jaw"] })!;
    assert.deepStrictEqual(boardMirrors(patch), { coinsEarned: 900, wins: 4, bestWagon: 7, found: 3 });
    assert.deepStrictEqual(boardMirrors({ coins: 5 }), {}, "a save without them carries no mirrors");
  });
});
