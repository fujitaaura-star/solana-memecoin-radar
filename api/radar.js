// Serverless proxy for CoinGecko Onchain API (Vercel / Netlify-style function).
// The API key lives ONLY in the server environment variable COINGECKO_API_KEY.
// It is never sent to the browser and never committed to this repository.
//
// GET /api/radar?feed=new|trending|megafilter
// Response: { mode: "live", fetchedAt, tokens: [...] } or
//           { mode: "sample", reason } when no key is configured, so the
//           frontend can fall back to data/sample.json honestly.

const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const CACHE_TTL_MS = 45_000;
const cache = new Map();

const FEEDS = {
  new: "/onchain/networks/solana/new_pools?include=base_token,dex&page=1",
  trending: "/onchain/networks/solana/trending_pools?include=base_token,dex&page=1",
  megafilter:
    "/onchain/pools/megafilter?networks=solana&sort=h24_volume_usd_desc&include=base_token,dex&reserve_in_usd_min=25000&h24_volume_usd_min=5000&page=1",
};

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function normalizePool(item, included) {
  const a = item.attributes || {};
  const rel = item.relationships || {};
  const baseId = rel.base_token && rel.base_token.data && rel.base_token.data.id;
  const dexId = rel.dex && rel.dex.data && rel.dex.data.id;
  const base = (included || []).find((x) => x.id === baseId && x.type === "token") || {};
  const dex = (included || []).find((x) => x.id === dexId && x.type === "dex") || {};
  const ba = base.attributes || {};
  const priceChange = a.price_change_percentage || {};
  const volume = a.volume_usd || {};
  const txns = (a.transactions && a.transactions.h24) || {};
  return {
    name: ba.name || a.name || "Unknown token",
    symbol: ba.symbol || "",
    mint: ba.address || null,
    poolAddress: a.address || null,
    dex: (dex.attributes && dex.attributes.name) || dexId || "Solana DEX",
    imageUrl: ba.image_url || null,
    poolCreatedAt: a.pool_created_at || null,
    priceUsd: num(a.base_token_price_usd),
    change1hPct: num(priceChange.h1),
    change24hPct: num(priceChange.h24),
    liquidityUsd: num(a.reserve_in_usd),
    volume24hUsd: num(volume.h24),
    marketCapUsd: num(a.market_cap_usd),
    fdvUsd: num(a.fdv_usd),
    txns24h: txns.buys != null && txns.sells != null ? txns.buys + txns.sells : null,
    top10Pct: null, // enriched below when token info is available
  };
}

async function cgFetch(path, key) {
  const res = await fetch(CG_BASE + path, {
    headers: { accept: "application/json", "x-cg-pro-api-key": key },
  });
  if (!res.ok) throw new Error("CoinGecko " + res.status);
  return res.json();
}

// distribution_percentage buckets may arrive as fractions (0–1) or percents
// (0–100). Normalize to percents: if the buckets sum to ~1 they are fractions.
// (Same normalization as api/token.js, kept local so each function is standalone.)
function normalizeDistribution(dist) {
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

// Best-effort holder enrichment for the top tokens (token info endpoint).
// Failures are non-fatal: the score redistributes the holder weight.
// The detail view can also fetch /api/token on demand for any other token.
async function enrichHolders(tokens, key) {
  const targets = tokens.filter((t) => t.mint).slice(0, 8);
  await Promise.allSettled(
    targets.map(async (t) => {
      const info = await cgFetch(`/onchain/networks/solana/tokens/${t.mint}/info`, key);
      const d = (info && info.data && info.data.attributes) || {};
      const holders = d.holders || {};
      const distribution = normalizeDistribution(holders.distribution_percentage);
      if (distribution) {
        t.top10Pct = distribution.top10;
        t.holders = { count: num(holders.count), distribution };
      }
      if (d.gt_score != null) t.gtScore = num(d.gt_score);
    })
  );
}

export default async function handler(req, res) {
  const feed = (req.query && req.query.feed) || "new";
  const path = FEEDS[feed] || FEEDS.new;
  const key = process.env.COINGECKO_API_KEY;

  res.setHeader("cache-control", "public, s-maxage=45, stale-while-revalidate=120");

  if (!key) {
    return res.status(200).json({ mode: "sample", reason: "COINGECKO_API_KEY not configured" });
  }

  const hit = cache.get(feed);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    return res.status(200).json(hit.payload);
  }

  try {
    const raw = await cgFetch(path, key);
    const tokens = (raw.data || []).map((item) => normalizePool(item, raw.included));
    await enrichHolders(tokens, key);
    const payload = { mode: "live", feed, fetchedAt: new Date().toISOString(), tokens };
    cache.set(feed, { at: Date.now(), payload });
    return res.status(200).json(payload);
  } catch (err) {
    if (hit) return res.status(200).json(hit.payload);
    return res.status(200).json({ mode: "sample", reason: String(err && err.message || err) });
  }
}
