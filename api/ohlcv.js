// Serverless proxy for CoinGecko Onchain OHLCV (Vercel / Netlify-style function).
// The API key lives ONLY in the server environment variable COINGECKO_API_KEY.
// It is never sent to the browser and never committed to this repository.
//
// GET /api/ohlcv?pool=<poolAddress>&timeframe=hour|day|minute
// Response: { mode: "live", pool, timeframe, fetchedAt, candles: [{t,o,h,l,c,v}] }
//           or { mode: "sample", reason } when no key is configured, so the
//           frontend can fall back to the sample snapshot honestly.

const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const CACHE_TTL_MS = 60_000;
const cache = new Map();

const TIMEFRAMES = {
  minute: { path: "minute", aggregate: 15, limit: 96 },
  hour: { path: "hour", aggregate: 1, limit: 48 },
  day: { path: "day", aggregate: 1, limit: 30 },
};

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// CoinGecko returns data.attributes.ohlcv_list: [[ts_seconds, o, h, l, c, v], ...]
// newest first. Normalize to chronological {t (ISO), o, h, l, c, v} objects.
export function normalizeOhlcv(raw) {
  const list =
    (raw && raw.data && raw.data.attributes && raw.data.attributes.ohlcv_list) || [];
  return list
    .map((row) => {
      if (!Array.isArray(row) || row.length < 5) return null;
      const ts = num(row[0]);
      const o = num(row[1]), h = num(row[2]), l = num(row[3]), c = num(row[4]);
      if (ts == null || o == null || h == null || l == null || c == null) return null;
      return { t: new Date(ts * 1000).toISOString(), o, h, l, c, v: num(row[5]) };
    })
    .filter(Boolean)
    .sort((a, b) => new Date(a.t) - new Date(b.t));
}

async function cgFetch(path, key) {
  const res = await fetch(CG_BASE + path, {
    headers: { accept: "application/json", "x-cg-pro-api-key": key },
  });
  if (!res.ok) throw new Error("CoinGecko " + res.status);
  return res.json();
}

export default async function handler(req, res) {
  const pool = (req.query && req.query.pool) || "";
  const tfKey = TIMEFRAMES[req.query && req.query.timeframe] ? req.query.timeframe : "hour";
  const tf = TIMEFRAMES[tfKey];
  const key = process.env.COINGECKO_API_KEY;

  res.setHeader("cache-control", "public, s-maxage=60, stale-while-revalidate=180");

  if (!pool) {
    return res.status(400).json({ mode: "error", reason: "pool query parameter required" });
  }
  if (!key) {
    return res.status(200).json({ mode: "sample", reason: "COINGECKO_API_KEY not configured" });
  }

  const cacheKey = pool + "|" + tfKey;
  const hit = cache.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return res.status(200).json(hit.payload);
  }

  try {
    const path =
      `/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/${tf.path}` +
      `?aggregate=${tf.aggregate}&limit=${tf.limit}&currency=usd`;
    const raw = await cgFetch(path, key);
    const payload = {
      mode: "live",
      pool,
      timeframe: tfKey,
      fetchedAt: new Date().toISOString(),
      candles: normalizeOhlcv(raw),
    };
    cache.set(cacheKey, { at: Date.now(), payload });
    return res.status(200).json(payload);
  } catch (err) {
    if (hit) return res.status(200).json(hit.payload);
    return res.status(200).json({ mode: "sample", reason: String((err && err.message) || err) });
  }
}
