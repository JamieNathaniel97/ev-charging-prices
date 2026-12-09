// Run: node --test tests/pricing.test.mjs   (or VS Code's Code.exe with ELECTRON_RUN_AS_NODE=1)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  chargeKw, DEFAULT_PROFILE, energyNow, haversineMi, membershipFor, minuteOfWeek, nextPenalty, simulate, slotIndex,
} from "../pricing.js";

test("slotIndex / minuteOfWeek use UK local time, Monday first", () => {
  assert.equal(slotIndex(new Date("2026-12-07T00:00:00Z")), 0);             // Mon 00:00 GMT
  assert.equal(slotIndex(new Date("2026-12-09T17:45:00Z")), 2 * 48 + 35);   // Wed 17:45 GMT
  assert.equal(slotIndex(new Date("2026-07-05T22:59:00Z")), 6 * 48 + 47);   // Sun 23:59 BST
  assert.equal(minuteOfWeek(new Date("2026-07-05T23:00:00Z")), 0);          // Mon 00:00 BST
});

test("energyNow handles flat, grid and missing prices", () => {
  assert.equal(energyNow({ e: 45 }, 10), 45);
  const grid = Array(336).fill(54); grid[3] = 44;
  assert.equal(energyNow({ e: grid }, 3), 44);
  assert.equal(energyNow({ e: null }, 3), null);
  assert.equal(energyNow(null, 3), null);
});

test("chargeKw respects car limits and connector type", () => {
  const car = { ...DEFAULT_PROFILE, acKw: 7.4, dcKw: 50 };
  assert.equal(chargeKw({ s: "Type 2", kw: 22 }, car), 7.4 * 0.95);    // car's AC limit
  assert.equal(chargeKw({ s: "CCS", kw: 350 }, car), 50 * 0.75);       // car's DC limit
  assert.equal(chargeKw({ s: "CCS", kw: 350 }, { ...car, dcKw: 0 }), null); // can't rapid charge
  assert.equal(chargeKw({ s: "Type 2", kw: 3.7 }, car), 3.7 * 0.95);   // charger is the limit
});

test("simulate: flat price, flat fee, time fee", () => {
  const r = simulate({ e: 45, f: 100 }, { kw: 10, kwh: 30, startMin: 0 });
  assert.equal(r.minutes, 180);
  assert.equal(Math.round(r.cost), 1450);
  const t = simulate({ e: 50, t: 120 }, { kw: 40, kwh: 30, startMin: 0 });
  assert.equal(Math.round(t.cost), 1500 + 90);  // 45 min at 120p/h
});

test("simulate: session crossing a time band is priced per step", () => {
  const grid = Array(336).fill(60);
  for (let s = 0; s < 14; s++) grid[s] = 40; // Mon 00:00-07:00 at 40p
  // 10 kWh at 10 kW starting Mon 06:30: 30 min at 40p (5 kWh) + 30 min at 60p (5 kWh) = 500p
  const r = simulate({ e: grid }, { kw: 10, kwh: 10, startMin: 6 * 60 + 30 });
  assert.equal(Math.round(r.cost), 500);
});

test("simulate: overstay penalties apply only to long sessions", () => {
  const p = { e: 70, dur: [{ after_min: 60, flat: 3000 }] };
  const fast = simulate(p, { kw: 37.5, kwh: 20, startMin: 0 });   // 32 min
  assert.equal(fast.penalties.length, 0);
  assert.equal(nextPenalty(p, fast.minutes).after_min, 60);
  const slow = simulate(p, { kw: 7, kwh: 20, startMin: 0 });      // 172 min
  assert.equal(slow.penalties[0].amount, 3000);
  assert.equal(Math.round(slow.cost), 1400 + 3000);
  const perHr = simulate({ e: 50, dur: [{ after_min: 60, per_hr: 6000, until_min: 120 }] }, { kw: 10, kwh: 30, startMin: 0 });
  assert.equal(Math.round(perHr.penalties[0].amount), 6000); // 60 min charged between 60 and 120
});

test("memberships match on operator name and only ever lower the price", () => {
  const ms = [{ network: "GeniePoint", p_kwh: 40 }];
  assert.equal(membershipFor(["GeniePoint", "GeniePoint (Equans)"], ms).p_kwh, 40);
  assert.equal(membershipFor(["Urban Fox"], ms), null);
  const r = simulate({ e: 60 }, { kw: 10, kwh: 10, startMin: 0, member: ms[0] });
  assert.equal(Math.round(r.cost), 400);
  assert.ok(r.memberUsed);
  const cheaper = simulate({ e: 30 }, { kw: 10, kwh: 10, startMin: 0, member: ms[0] });
  assert.equal(Math.round(cheaper.cost), 300);
  assert.ok(!cheaper.memberUsed);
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

test("headline prices and site headline respect the car", async () => {
  const { headlineP, siteHeadline } = await import("../pricing.js");
  assert.equal(headlineP({ e: 45 }), 45);
  assert.equal(headlineP({ e: [60, null, 40] }), 40);
  assert.equal(headlineP({ e: null }), null);
  const site = { c: [{ s: "CCS", kw: 50, t: "R" }, { s: "Type 2", kw: 7, t: "A" }] };
  const t = { R: { e: 70 }, A: { e: 45 } };
  assert.equal(siteHeadline(site, t, { ...DEFAULT_PROFILE }), 45);
  assert.equal(siteHeadline(site, t, { ...DEFAULT_PROFILE, acKw: 0 }), 70);
});

test("tileKeys covers the radius", async () => {
  const { tileKeys } = await import("../pricing.js");
  assert.deepEqual(tileKeys(55.5, -4.5, 5), ["55_-5"]);
  assert.deepEqual(tileKeys(55.99, -4.01, 5).sort(), ["55_-4", "55_-5", "56_-4", "56_-5"]);
});

test("latestChange finds site or tariff changes, newest first", async () => {
  const { latestChange, fmtPrice } = await import("../pricing.js");
  const hist = { changes: [
    { d: "2026-12-01", t: "A", from: 40, to: 44 },
    { d: "2026-12-05", s: "x:2", from: 44, to: 50 },
    { d: "2026-12-07", t: "A", from: 44, to: [45, 60] },
  ] };
  assert.equal(latestChange(hist, { i: "x:1", c: [{ t: "A" }] }).d, "2026-12-07");
  assert.equal(latestChange(hist, { i: "x:2", c: [{ t: "B" }] }).d, "2026-12-05");
  assert.equal(latestChange(hist, { i: "x:3", c: [{ t: "B" }] }), null);
  assert.equal(latestChange(null, { i: "x" }), null);
  assert.equal(fmtPrice([45, 60.5]), "45p–60.5p");
  assert.equal(fmtPrice(44), "44p");
});

test("reportUrl builds an encoded GitHub new-issue link", async () => {
  const { reportUrl } = await import("../pricing.js");
  const u = reportUrl("o/r", { id: "cps:1", name: "A & B", operator: "CPS", shown: "45p/kWh", date: "2026-12-09", source: "CPS" });
  assert.ok(u.startsWith("https://github.com/o/r/issues/new?labels=wrong-price&title=Wrong%20price%3A%20A%20%26%20B&body="));
  assert.ok(decodeURIComponent(u.split("body=")[1]).includes("`cps:1`"));
});
