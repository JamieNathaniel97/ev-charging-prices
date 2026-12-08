// Run: node --test tests/   (or VS Code's Electron with ELECTRON_RUN_AS_NODE=1)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { energyNow, haversineMi, sessionCost, slotIndex } from "../pricing.js";

test("slotIndex uses UK local time, Monday first", () => {
  assert.equal(slotIndex(new Date("2026-12-07T00:00:00Z")), 0);             // Mon 00:00 GMT
  assert.equal(slotIndex(new Date("2026-12-09T17:45:00Z")), 2 * 48 + 35);   // Wed 17:45 GMT
  assert.equal(slotIndex(new Date("2026-07-05T22:59:00Z")), 6 * 48 + 47);   // Sun 23:59 BST
  assert.equal(slotIndex(new Date("2026-07-05T23:00:00Z")), 0);             // Mon 00:00 BST
});

test("energyNow handles flat, grid and missing prices", () => {
  assert.equal(energyNow({ e: 45 }, 10), 45);
  const grid = Array(336).fill(54); grid[3] = 44;
  assert.equal(energyNow({ e: grid }, 3), 44);
  assert.equal(energyNow({ e: null }, 3), null);
  assert.equal(energyNow(null, 3), null);
});

test("sessionCost adds flat and time fees", () => {
  // 30 kWh at 45p + £1 flat = £14.50
  assert.equal(sessionCost({ e: 45, f: 100 }, 22, 30, 0), 1450);
  // time fee 120p/hr, 50 kW connector -> 40 kW avg -> 0.75 h -> 90p
  assert.equal(sessionCost({ e: 50, t: 120 }, 50, 30, 0), 1500 + 90);
});

test("haversine: Glasgow to Edinburgh ~42 miles", () => {
  const d = haversineMi({ lat: 55.8642, lon: -4.2518 }, { lat: 55.9533, lon: -3.1883 });
  assert.ok(d > 40 && d < 44, String(d));
});

test("built data: every priced connector resolves to a profile", () => {
  const root = new URL("../data/build/", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", root)));
  let checked = 0;
  for (const key of Object.keys(manifest.tiles)) {
    for (const site of JSON.parse(readFileSync(new URL(`tiles/${key}.json`, root)))) {
      const tariffs = JSON.parse(readFileSync(new URL(`tariffs/${site.f}.json`, root)));
      for (const g of site.c) if (g.t) { assert.ok(tariffs[g.t], `${site.i} -> ${g.t}`); checked++; }
    }
  }
  assert.ok(checked > 1000, `only ${checked} priced connector groups`);
});
