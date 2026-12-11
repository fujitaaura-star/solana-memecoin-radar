# Solana Memecoin Radar — Signal, Not Just Numbers

**Live demo (live CoinGecko data):** https://solana-memecoin-radar-two.vercel.app/  
**Mirror (sample-data mode):** https://fujitaaura-star.github.io/solana-memecoin-radar/  
**Repo:** https://github.com/fujitaaura-star/solana-memecoin-radar

**Triage new Solana memecoins in one screen.** The Radar reads CoinGecko onchain data and turns it into an explainable **Radar Score (0–100)** — every score shows its five components, so you see *why* a token looks healthy or dangerous instead of staring at raw numbers.

Built for the **CoinGecko × Superteam Long Tail Hackathon** (Analytics, Data & Media track), 11–15 Dec 2026.

> Informational tool only. A high Radar Score is not a buy signal; a low score is not financial advice. Memecoins can go to zero in minutes.

## What it does

- **Live radar feed** — newest Solana pools, trending pools, and a megafilter quality screen, refreshed from CoinGecko onchain endpoints.
- **Radar Score 0–100** (higher = healthier) with a transparent component audit on every card:
  - *Liquidity depth (25%)* — log-scaled pool reserve; $100k+ earns full marks.
  - *Volume quality (20%)* — 24h volume ÷ liquidity; 0.2–3× is the healthy band, dead or wash-churn ratios score poorly.
  - *Holder concentration (25%)* — top-10 wallet share from CoinGecko token info; <20% healthy, >50% scores zero.
  - *Pool age (15%)* — matures over the first week; minutes-old pools carry launch-window risk.
  - *Momentum stability (15%)* — moderate moves score well; vertical pumps and cliff drops score poorly.
  - A component with no data is dropped and its weight redistributed — the card says so. No hidden guesses.
- **Bands:** 70–100 Healthy · 45–69 Watch · 0–44 High risk.
- **Token detail** — component audit, mint/pool addresses, market facts, Solscan + CoinGecko links, plus:
  - **OHLCV candlestick chart** (15m / 1h / 1d) drawn on a plain canvas from CoinGecko pool OHLCV, with volume bars, range, and window change. In sample mode it shows clearly labeled sample candles from the bundled snapshot — never presented as live prices.
  - **Holder concentration table** — holder count and the full distribution breakdown (top 10, wallets 11–20, 21–40, everyone else) from CoinGecko token info, fetched on demand for any token. Sample mode shows the snapshot's labeled sample breakdown.
- **Watchlist** — ☆ Watch saves a token to a watchlist persisted in `localStorage` (survives reloads), with a watchlist panel and a watchlist-only filter. Entries refresh with the current feed; tokens outside the feed keep their score-at-add-time label.
- **Compare** — line up to 3 tokens side by side: Radar Score, all five components, and key market facts, with the healthier measured value per row highlighted (ties included). The selection persists in `localStorage` too.
- **Daily share card** — one click generates a 1200×675 PNG summarizing the current feed's top healthy and highest-risk tokens, with the date, "Data by CoinGecko API" attribution, the @FujitaAura watermark, and the not-financial-advice disclaimer. Download it or copy it straight to the clipboard. In sample mode the card itself carries a SAMPLE DATA banner.
- **Sample-data mode** — with no API key configured, the app runs on a clearly labeled sample snapshot so judges can evaluate the full UI without a key. It never presents sample rows, charts, or holder tables as live.

## Setup (3 steps)

```bash
git clone https://github.com/fujitaaura-star/solana-memecoin-radar.git
cd solana-memecoin-radar
# Option A — evaluate instantly (sample data, no key, no downloads):
python3 -m http.server 8000        # open http://localhost:8000

# Option B — live CoinGecko data locally (Node.js only, no hosting account):
cp .env.example .env.local         # paste your COINGECKO_API_KEY
node dev-server.mjs                # open http://localhost:8000

# Option C — deploy live (Vercel serverless proxy):
npx vercel --prod                  # set COINGECKO_API_KEY in project env
```

`dev-server.mjs` is a zero-dependency Node server that serves the static app and mounts the same three proxies used in production, so live mode works locally with nothing but Node.js. Option A needs no key at all: the app detects the missing proxy and runs on the labeled sample snapshot.

The API key is read **only** by the serverless proxies (`api/radar.js`, `api/ohlcv.js`, `api/token.js`) from the `COINGECKO_API_KEY` environment variable. It is never shipped to the browser and never committed — `.env*` is gitignored, and this repo contains only `.env.example`.

## Screenshots

Live CoinGecko data, captured from the running app:

**Radar feed + Radar Score** — every card shows its five score components with pass/watch/fail labels.

![Radar feed with Radar Scores](https://solana-memecoin-radar-two.vercel.app/docs/screenshots/feed-radar-score.jpg)

**Token detail** — live OHLCV candlestick chart, holder concentration table, and the component audit.

![Token detail with chart and holders](https://solana-memecoin-radar-two.vercel.app/docs/screenshots/detail-chart-holders.jpg)

**Side-by-side compare** — up to 3 tokens, healthier value highlighted per row.

![Side-by-side compare](https://solana-memecoin-radar-two.vercel.app/docs/screenshots/compare.jpg)

**Daily share card** — one-click 1200×675 PNG with CoinGecko attribution.

![Daily share card](https://solana-memecoin-radar-two.vercel.app/docs/screenshots/daily-share-card-canvas.jpg)

## How CoinGecko API is used

CoinGecko data is the engine of the product — without it, there is no radar. All calls go through the proxy to the Pro API (`https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`), cached 45 seconds per feed:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/new_pools?include=base_token,dex` | "New pools" feed — Solana pools at birth |
| `GET /onchain/networks/solana/trending_pools?include=base_token,dex` | "Trending" feed |
| `GET /onchain/pools/megafilter?networks=solana&reserve_in_usd_min=25000&h24_volume_usd_min=5000` | "Quality screen" feed (Analyst+) |
| `GET /onchain/networks/solana/tokens/{mint}/info` | Holder distribution (top-10 share + full breakdown) + GT Score — feed enrichment and the detail-view holder table |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/{minute\|hour\|day}` | Candlestick chart in the token detail view |

Price, 1h/24h change, liquidity (reserve), 24h volume, market cap/FDV, transaction counts, and pool creation time all come from the pool payloads above. Attribution: the UI footer and feed status credit **CoinGecko API** wherever data is displayed.

The browser never calls CoinGecko directly. Three same-origin serverless proxies hold the key and normalize responses: `api/radar.js` (feeds, 45s cache), `api/ohlcv.js` (candles, 60s cache), and `api/token.js` (holder info on demand, 120s cache). Each returns `{mode: "sample"}` when no key is configured so the frontend falls back honestly.

## Tests

```bash
node --test tests/day2.test.mjs   # 13 headless tests, no network, no key
```

Covers the Radar Score bands, watchlist/compare logic (including the 3-token cap), holder-row math, sample OHLCV consistency, chart geometry, share-card selection, and all three proxy handlers with mocked CoinGecko responses (including "key never appears in a response").

## How Solana is used

Everything in the product is Solana onchain data: the pools are Solana DEX pools (Raydium, Orca, Meteora, PumpSwap…), the tokens are SPL tokens addressed by mint, pool age is the Solana pool's creation time, and holder concentration describes Solana wallet distribution. Each card links the mint to Solscan. No other chain is included.

## What is new (built during the hackathon)

This is a new build (11–15 Dec 2026, see commit history). The scoring logic is inspired by risk filters from the author's separate paper-trading research, but the code, data source (CoinGecko onchain API), and public product surface are new and written for this hackathon. No code was copied from the earlier project.

## Roadmap inside the sprint

- **Day 1 (done):** repo, proxy + cache, sample-data mode, three feeds, Radar Score v1, token detail audit, public repo + deploy pipeline.
- **Day 2 (done, features frozen):** OHLCV candlestick chart (15m/1h/1d), holder concentration table, watchlist + compare (≤3), daily share card PNG (download + copy-to-clipboard, @FujitaAura watermark), mobile polish (touch targets, safe-area compare tray), headless test suite (13 tests) + a jsdom end-to-end smoke run of sample mode. Live-mode verified against the real CoinGecko API (feeds, OHLCV, holder distribution) and on the Vercel deployment.
- **Day 3 (done):** clean-clone test from this README (sample + live mode verified from a fresh clone; local live mode now runs via zero-dependency `node dev-server.mjs`), screenshots above, demo video ≤3 min recorded.
- **Day 4:** final polish, pre-submit verification, submit.

## License

MIT — see [LICENSE](LICENSE). Data by CoinGecko API; token names in sample mode are fictional.
