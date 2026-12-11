// Serverless proxy for CoinGecko Onchain token info (holder distribution).
// The API key lives ONLY in the server environment variable COINGECKO_API_KEY.
// It is never sent to the browser and never committed to this repository.
//
// GET /api/token?mint=<tokenMint>
// Response: { mode: "live", mint, fetchedAt, top10Pct, gtScore,
//             holders: { count, distribution: {top10, b11_20, b21_40, rest} } }
//           or { mode: "sample", reason } when no key is configured.

const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const CACHE_TTL_MS = 120_000;
const cache = new Map();

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// distribution_percentage buckets may arrive as fractions (0–1) or percents
// (0–100). Normalize to percents: if the buckets sum to ~1 they are fractions.
export function normalizeDistribution(dist) {
  const d = dist || {};
  const raw = {
    top10: num(d.top_10),
    b11_20: num(d["11_20"]),
    b21_40: num(d["21_40"]),
    rest: num(d.rest),
  };
  const vals = Object.values(raw).filter((v) => v != null);
  if (!vals.length) return null;
  const sum = vals.reduce((a, v) => a + v, 0);
  const scale = sum <= 1.5 ? 100 : 1;
  const out = {};
  for (const [k, v] of Object.entries(raw)) out[k] = v == null ? null : +(v * scale).toFixed(2);
  return out;
}

export function normalizeTokenInfo(raw) {
  const d = (raw && raw.data && raw.data.attributes) || {};
  const holders = d.holders || {};
  const distribution = normalizeDistribution(holders.distribution_percentage);
  return {
    top10Pct: distribution ? distribution.top10 : null,
    gtScore: num(d.gt_score),
    holders: {
      count: num(holders.count),
      distribution,
    },
  };
}

async function cgFetch(path, key) {
  const res = await fetch(CG_BASE + path, {
    headers: { accept: "application/json", "x-cg-pro-api-key": key },
  });
  if (!res.ok) throw new Error("CoinGecko " + res.status);
  return res.json();
}

export default async function handler(req, res) {
  const mint = (req.query && req.query.mint) || "";
  const key = process.env.COINGECKO_API_KEY;

  res.setHeader("cache-control", "public, s-maxage=120, stale-while-revalidate=300");

  if (!mint) {
    return res.status(400).json({ mode: "error", reason: "mint query parameter required" });
  }
  if (!key) {
    return res.status(200).json({ mode: "sample", reason: "COINGECKO_API_KEY not configured" });
  }

  const hit = cache.get(mint);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return res.status(200).json(hit.payload);
  }

  try {
    const raw = await cgFetch(`/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/info`, key);
    const payload = { mode: "live", mint, fetchedAt: new Date().toISOString(), ...normalizeTokenInfo(raw) };
    cache.set(mint, { at: Date.now(), payload });
    return res.status(200).json(payload);
  } catch (err) {
    if (hit) return res.status(200).json(hit.payload);
    return res.status(200).json({ mode: "sample", reason: String((err && err.message) || err) });
  }
}
