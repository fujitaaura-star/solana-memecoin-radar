// Day 2 headless tests — run with: node --test tests/
// Covers pure UI logic (score, watchlist, compare, holders, chart geometry,
// share-card selection) and the serverless proxy handlers with mocked fetch.
// No network and no real API key are used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const app = require("../assets/app.js");
const sample = JSON.parse(fs.readFileSync(new URL("../data/sample.json", import.meta.url), "utf8"));

const scored = sample.feeds.new.map((t) => ({ ...t, radar: app.scoreToken(t) }));

test("scoreToken: healthy sample token scores in Healthy band with 5 components", () => {
  const moonKoi = scored.find((t) => t.symbol === "MKOI");
  assert.equal(moonKoi.radar.parts.length, 5);
  assert.ok(moonKoi.radar.total >= 70, "expected >=70, got " + moonKoi.radar.total);
  assert.equal(moonKoi.radar.band, "Healthy");
});

test("scoreToken: concentrated minutes-old pump scores High risk", () => {
  const dump = scored.find((t) => t.symbol === "DUMP");
  assert.ok(dump.radar.total < 45, "expected <45, got " + dump.radar.total);
  assert.equal(dump.radar.band, "High risk");
});

test("watchlist: toggle adds snapshot, toggle again removes, persists shape", () => {
  const t = scored[0];
  let list = app.toggleWatchlist([], t);
  assert.equal(list.length, 1);
  assert.equal(list[0].mint, t.mint);
  assert.equal(list[0].scoreAtAdd, t.radar.total);
  assert.ok(app.isWatched(list, t.mint));
  // JSON round-trip (what localStorage does)
  list = JSON.parse(JSON.stringify(list));
  assert.ok(app.isWatched(list, t.mint));
  list = app.toggleWatchlist(list, t);
  assert.equal(list.length, 0);
});

test("compare: caps at 3 with an error, removal frees a slot", () => {
  let list = [];
  for (const m of ["a", "b", "c"]) list = app.toggleCompare(list, m).list;
  assert.equal(list.length, 3);
  const blocked = app.toggleCompare(list, "d");
  assert.equal(blocked.list.length, 3);
  assert.match(blocked.error, /up to 3/);
  list = app.toggleCompare(list, "b").list;
  assert.deepEqual(list, ["a", "c"]);
  list = app.toggleCompare(list, "d").list;
  assert.deepEqual(list, ["a", "c", "d"]);
});

test("holderRows: sample distribution sums to ~100 and keeps top10 consistent", () => {
  for (const t of scored) {
    const rows = app.holderRows(t);
    assert.ok(rows && rows.length === 4, t.symbol);
    const sum = rows.reduce((a, r) => a + r.pct, 0);
    assert.ok(Math.abs(sum - 100) < 0.2, t.symbol + " sum " + sum);
    assert.equal(rows[0].pct, t.top10Pct);
  }
  assert.equal(app.holderRows({}), null);
});

test("sample OHLCV: 24 candles per token, last close equals priceUsd, sane OHLC", () => {
  for (const t of sample.feeds.new) {
    assert.equal(t.ohlcv.length, 24, t.symbol);
    const last = t.ohlcv[t.ohlcv.length - 1];
    assert.ok(Math.abs(last.c - t.priceUsd) < 1e-6, t.symbol);
    for (const c of t.ohlcv) {
      assert.ok(c.h >= Math.max(c.o, c.c) && c.l <= Math.min(c.o, c.c), t.symbol + " OHLC order");
      assert.ok(c.v > 0);
    }
  }
});

test("chart geometry: bars inside plot, up/down flags, last price mapping", () => {
  const candles = scored[0].ohlcv;
  const g = app.computeChartGeometry(candles, 620, 260);
  assert.equal(g.bars.length, 24);
  for (const b of g.bars) {
    assert.ok(b.bodyTop <= b.bodyBottom);
    assert.ok(b.wickTop <= b.bodyTop && b.wickBottom >= b.bodyBottom - 1);
    assert.ok(b.volTop >= b.volBottom - 42 && b.volTop <= b.volBottom);
  }
  assert.equal(g.stats.last.c, candles[candles.length - 1].c);
  assert.equal(app.computeChartGeometry([], 620, 260), null);
});

test("compareRows: highlights healthier liquidity and lower top-10", () => {
  const a = scored.find((t) => t.symbol === "MKOI"); // liq 340k, top10 8.1
  const b = scored.find((t) => t.symbol === "DUMP"); // liq 5.1k, top10 63
  const rows = app.compareRows([a, b]);
  const liq = rows.find((r) => r.label === "Liquidity");
  assert.equal(liq.bestIdx, 0);
  const top10 = rows.find((r) => r.label === "Top-10 holders");
  assert.equal(top10.bestIdx, 0);
  const score = rows.find((r) => r.label === "Radar Score");
  assert.equal(score.bestIdx, 0);
  assert.equal(rows.length, 15); // score + 5 components + 9 market facts
});

test("shareCardData: top-3 healthy desc, bottom-3 risky asc, counts consistent", () => {
  const d = app.shareCardData(scored);
  assert.equal(d.healthy.length, 3);
  assert.equal(d.risky.length, 3);
  assert.ok(d.healthy[0].radar.total >= d.healthy[1].radar.total);
  assert.ok(d.risky[0].radar.total <= d.risky[1].radar.total);
  assert.equal(d.total, scored.length);
  assert.equal(d.healthyCount, scored.filter((t) => t.radar.total >= 70).length);
  assert.equal(d.riskyCount, scored.filter((t) => t.radar.total < 45).length);
});

/* ---- Proxy handlers with mocked fetch (no real key, no network) ---- */
function mockRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

test("ohlcv proxy: no key -> honest sample mode; missing pool -> 400", async () => {
  delete process.env.COINGECKO_API_KEY;
  const { default: handler } = await import("../api/ohlcv.js");
  let res = mockRes();
  await handler({ query: { pool: "POOL123" } }, res);
  assert.equal(res.body.mode, "sample");
  res = mockRes();
  await handler({ query: {} }, res);
  assert.equal(res.statusCode, 400);
});

test("ohlcv proxy: mocked live payload normalized to chronological candles", async () => {
  process.env.COINGECKO_API_KEY = "test-key-not-real";
  const { default: handler, normalizeOhlcv } = await import("../api/ohlcv.js?live=1");
  const raw = { data: { attributes: { ohlcv_list: [
    [1765450200, 2, 3, 1.5, 2.5, 100], // newest first from CoinGecko
    [1765446600, 1, 2, 0.5, 2, 50],
    ["bad", 1, 1, 1, 1, 1],
  ] } } };
  const candles = normalizeOhlcv(raw);
  assert.equal(candles.length, 2);
  assert.ok(new Date(candles[0].t) < new Date(candles[1].t));
  assert.equal(candles[1].c, 2.5);

  let seenUrl = null;
  globalThis.fetch = async (url) => { seenUrl = url; return { ok: true, json: async () => raw }; };
  const res = mockRes();
  await handler({ query: { pool: "POOL123", timeframe: "day" } }, res);
  assert.equal(res.body.mode, "live");
  assert.equal(res.body.candles.length, 2);
  assert.match(seenUrl, /pools\/POOL123\/ohlcv\/day/);
  assert.ok(!JSON.stringify(res.body).includes("test-key-not-real"), "key must never leak into response");
});

test("token proxy: distribution fractions normalized to percents", async () => {
  const { normalizeDistribution, normalizeTokenInfo } = await import("../api/token.js");
  const frac = normalizeDistribution({ top_10: 0.25, "11_20": 0.2, "21_40": 0.25, rest: 0.3 });
  assert.deepEqual(frac, { top10: 25, b11_20: 20, b21_40: 25, rest: 30 });
  const pct = normalizeDistribution({ top_10: "25.5", "11_20": "20", "21_40": "25", rest: "29.5" });
  assert.equal(pct.top10, 25.5);
  const info = normalizeTokenInfo({ data: { attributes: { gt_score: 88, holders: { count: 1234, distribution_percentage: { top_10: 0.1, "11_20": 0.2, "21_40": 0.3, rest: 0.4 } } } } });
  assert.equal(info.top10Pct, 10);
  assert.equal(info.holders.count, 1234);
  assert.equal(normalizeDistribution({}), null);
});

test("token proxy: no key -> sample mode", async () => {
  delete process.env.COINGECKO_API_KEY;
  const { default: handler } = await import("../api/token.js?noke=1");
  const res = mockRes();
  await handler({ query: { mint: "MINT123" } }, res);
  assert.equal(res.body.mode, "sample");
});
