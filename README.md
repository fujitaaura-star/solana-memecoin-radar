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
- **Token detail** — component audit, mint/pool addresses, market facts, Solscan + CoinGecko links. (OHLCV chart, holder table, watchlist/compare, and the daily share card land on Day 2 of the sprint.)
- **Sample-data mode** — with no API key configured, the app runs on a clearly labeled sample snapshot so judges can evaluate the full UI without a key. It never presents sample rows as live.

## Setup (3 steps)

```bash
git clone https://github.com/fujitaaura-star/solana-memecoin-radar.git
cd solana-memecoin-radar
# Option A — evaluate instantly (sample data, no key):
python3 -m http.server 8000        # open http://localhost:8000

# Option B — live CoinGecko data (Vercel serverless proxy):
cp .env.example .env.local         # paste your COINGECKO_API_KEY
npx vercel dev                     # or deploy: npx vercel --prod
```

The API key is read **only** by the serverless proxy (`api/radar.js`) from the `COINGECKO_API_KEY` environment variable. It is never shipped to the browser and never committed — `.env*` is gitignored, and this repo contains only `.env.example`.

## How CoinGecko API is used

CoinGecko data is the engine of the product — without it, there is no radar. All calls go through the proxy to the Pro API (`https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`), cached 45 seconds per feed:

| Endpoint | Used for |
|---|---|
| `GET /onchain/networks/solana/new_pools?include=base_token,dex` | "New pools" feed — Solana pools at birth |
| `GET /onchain/networks/solana/trending_pools?include=base_token,dex` | "Trending" feed |
| `GET /onchain/pools/megafilter?networks=solana&reserve_in_usd_min=25000&h24_volume_usd_min=5000` | "Quality screen" feed (Analyst+) |
| `GET /onchain/networks/solana/tokens/{mint}/info` | Holder distribution (top-10 share) + GT Score enrichment for the concentration component |

Price, 1h/24h change, liquidity (reserve), 24h volume, market cap/FDV, transaction counts, and pool creation time all come from the pool payloads above. Attribution: the UI footer and feed status credit **CoinGecko API** wherever data is displayed.

## How Solana is used

Everything in the product is Solana onchain data: the pools are Solana DEX pools (Raydium, Orca, Meteora, PumpSwap…), the tokens are SPL tokens addressed by mint, pool age is the Solana pool's creation time, and holder concentration describes Solana wallet distribution. Each card links the mint to Solscan. No other chain is included.

## What is new (built during the hackathon)

This is a new build (11–15 Dec 2026, see commit history). The scoring logic is inspired by risk filters from the author's separate paper-trading research, but the code, data source (CoinGecko onchain API), and public product surface are new and written for this hackathon. No code was copied from the earlier project.

## Roadmap inside the sprint

- **Day 1 (done):** repo, proxy + cache, sample-data mode, three feeds, Radar Score v1, token detail audit, public repo + deploy pipeline.
- **Day 2:** OHLCV chart, holder table, watchlist + compare (≤3), daily share card.
- **Day 3:** clean-clone test, screenshots, demo video ≤3 min.
- **Day 4:** final polish, pre-submit verification, submit.

## License

MIT — see [LICENSE](LICENSE). Data by CoinGecko API; token names in sample mode are fictional.
