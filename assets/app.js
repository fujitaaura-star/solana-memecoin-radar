"use strict";
/* Solana Memecoin Radar — Day 2 build.
   Data flow: browser -> /api/radar, /api/ohlcv, /api/token (serverless proxies
   holding the CoinGecko key) -> CoinGecko Onchain API. If a proxy reports no
   key (or the site is hosted statically without functions), the app falls back
   to data/sample.json and labels itself "Sample data" — it never pretends
   sample rows, sample charts, or sample holder tables are live.
   Day 2 adds: OHLCV candlestick chart, holder concentration table, a
   localStorage watchlist, side-by-side compare (max 3), and a downloadable
   daily share card (canvas PNG). Vanilla JS, no dependencies. */

const state = {
  feed: "new",
  tokens: [],
  mode: "sample",
  fetchedAt: null,
  watchlist: [], // [{mint, name, symbol, scoreAtAdd, addedAt}]
  compare: [], // [mint, ...] max 3
  watchOnly: false,
  detailMint: null,
  chartTimeframe: "hour",
};

const WATCH_KEY = "radar.watchlist.v1";
const COMPARE_KEY = "radar.compare.v1";
const COMPARE_MAX = 3;
const COMPONENT_KEYS = ["Liquidity", "Volume quality", "Holders", "Pool age", "Momentum"];

const $ = (s) => document.querySelector(s);
const fmtUsd = (v) => {
  if (v == null || isNaN(v)) return "—";
  const a = Math.abs(v);
  if (a >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
  if (a >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
  if (a >= 1e3) return "$" + (v / 1e3).toFixed(1) + "k";
  if (a >= 1) return "$" + v.toFixed(2);
  return "$" + v.toPrecision(2);
};
const fmtPct = (v) => (v == null || isNaN(v) ? "—" : (v >= 0 ? "+" : "") + v.toFixed(1) + "%");
const fmtAge = (iso) => {
  if (!iso) return "—";
  const m = Math.max(0, (Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 60) return Math.round(m) + "m";
  if (m < 1440) return (m / 60).toFixed(1) + "h";
  return (m / 1440).toFixed(1) + "d";
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
function shortAddr(a) { return a ? a.slice(0, 4) + "…" + a.slice(-4) : "—"; }
function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------------- Radar Score (0–100, higher = healthier) ----------------
   Five transparent components. Weights: liquidity 25, volume quality 20,
   holder concentration 25, pool age 15, momentum stability 15.
   A component with no data is dropped and its weight redistributed. */
function scoreToken(t) {
  const parts = [];

  // 1) Liquidity depth (25) — log scale: $1k -> 0, $100k -> 100
  if (t.liquidityUsd != null) {
    const s = clamp(((Math.log10(Math.max(t.liquidityUsd, 1)) - 3) / 2) * 100, 0, 100);
    parts.push({ key: "Liquidity", weight: 25, score: s, note: fmtUsd(t.liquidityUsd) + " reserve" });
  }
  // 2) Volume quality (20) — 24h volume / liquidity; sweet spot 0.2–3x
  if (t.volume24hUsd != null && t.liquidityUsd > 0) {
    const r = t.volume24hUsd / t.liquidityUsd;
    let s;
    if (r < 0.05) s = 10;
    else if (r < 0.2) s = 45;
    else if (r <= 3) s = 100 - Math.abs(Math.log10(r / 0.8)) * 18;
    else if (r <= 8) s = 55;
    else s = 25;
    parts.push({ key: "Volume quality", weight: 20, score: clamp(s, 0, 100), note: r.toFixed(2) + "× vol/liq" });
  }
  // 3) Holder concentration (25) — top-10 share; <20% full marks, >50% zero
  if (t.top10Pct != null) {
    const s = clamp(100 - Math.max(0, t.top10Pct - 20) * (100 / 30), 0, 100);
    parts.push({ key: "Holders", weight: 25, score: s, note: "top10 " + t.top10Pct.toFixed(1) + "%" });
  }
  // 4) Pool age (15) — matures over ~7 days (log scale from 5 minutes)
  if (t.poolCreatedAt) {
    const mins = Math.max(1, (Date.now() - new Date(t.poolCreatedAt).getTime()) / 60000);
    const s = clamp(((Math.log10(mins) - Math.log10(5)) / (Math.log10(10080) - Math.log10(5))) * 100, 0, 100);
    parts.push({ key: "Pool age", weight: 15, score: s, note: fmtAge(t.poolCreatedAt) + " old" });
  }
  // 5) Momentum stability (15) — moderate moves good, vertical moves bad
  if (t.change1hPct != null) {
    const a = Math.abs(t.change1hPct);
    let s = a <= 10 ? 100 : a <= 30 ? 78 : a <= 60 ? 52 : a <= 120 ? 30 : 12;
    if (t.change24hPct != null && t.change24hPct < -60) s = Math.min(s, 25);
    parts.push({ key: "Momentum", weight: 15, score: s, note: fmtPct(t.change1hPct) + " 1h" });
  }

  const totalW = parts.reduce((a, p) => a + p.weight, 0);
  const total = totalW ? Math.round(parts.reduce((a, p) => a + p.score * p.weight, 0) / totalW) : 0;
  const band = total >= 70 ? "Healthy" : total >= 45 ? "Watch" : "High risk";
  const verdict = (s) => (s >= 70 ? "Pass" : s >= 45 ? "Watch" : "Fail");
  return { total, band, parts: parts.map((p) => ({ ...p, verdict: verdict(p.score) })) };
}

/* ---------------- Watchlist + compare (pure logic, localStorage-backed) ---------------- */
function toggleWatchlist(list, token) {
  const i = list.findIndex((w) => w.mint === token.mint);
  if (i >= 0) return list.filter((_, j) => j !== i);
  return [...list, {
    mint: token.mint,
    name: token.name,
    symbol: token.symbol || "",
    scoreAtAdd: token.radar ? token.radar.total : null,
    addedAt: new Date().toISOString(),
  }];
}
function isWatched(list, mint) { return list.some((w) => w.mint === mint); }

// Returns {list, error}: error is a user-facing string when the cap blocks the add.
function toggleCompare(list, mint) {
  if (list.includes(mint)) return { list: list.filter((m) => m !== mint), error: null };
  if (list.length >= COMPARE_MAX) return { list, error: "Compare holds up to " + COMPARE_MAX + " tokens. Remove one first." };
  return { list: [...list, mint], error: null };
}

function loadStored(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    const v = raw ? JSON.parse(raw) : fallback;
    return Array.isArray(v) ? v : fallback;
  } catch (e) { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable: keep in-memory state */ }
}

/* ---------------- Holder concentration (pure) ---------------- */
// Returns [{label, pct}] buckets from token.holders.distribution, or null.
function holderRows(token) {
  const dist = token && token.holders && token.holders.distribution;
  if (!dist) return null;
  const rows = [
    ["Top 10 wallets", dist.top10],
    ["Wallets 11–20", dist.b11_20],
    ["Wallets 21–40", dist.b21_40],
    ["Everyone else", dist.rest],
  ].filter(([, v]) => v != null && !isNaN(v));
  return rows.length ? rows.map(([label, pct]) => ({ label, pct })) : null;
}

/* ---------------- OHLCV chart geometry (pure) ---------------- */
function candleStats(candles) {
  if (!candles || !candles.length) return null;
  let hi = -Infinity, lo = Infinity, volMax = 0;
  for (const c of candles) {
    hi = Math.max(hi, c.h); lo = Math.min(lo, c.l);
    if (c.v != null) volMax = Math.max(volMax, c.v);
  }
  const first = candles[0], last = candles[candles.length - 1];
  return { hi, lo, volMax, first, last, changePct: first.o > 0 ? ((last.c - first.o) / first.o) * 100 : null };
}

// Maps candles to pixel geometry for a w×h plot. Pure: unit-tested headlessly.
function computeChartGeometry(candles, w, h) {
  const stats = candleStats(candles);
  if (!stats) return null;
  const padR = 64, padT = 10, volH = Math.round(h * 0.16), padB = 18 + volH;
  const plotW = w - padR - 8, plotH = h - padT - padB;
  const span = stats.hi - stats.lo || stats.hi * 0.01 || 1;
  const y = (p) => padT + ((stats.hi - p) / span) * plotH;
  const step = plotW / candles.length;
  const bodyW = Math.max(1, Math.min(14, step * 0.62));
  const bars = candles.map((c, i) => {
    const cx = 8 + step * i + step / 2;
    return {
      cx, up: c.c >= c.o,
      wickTop: y(c.h), wickBottom: y(c.l),
      bodyTop: y(Math.max(c.o, c.c)), bodyBottom: Math.max(y(Math.min(c.o, c.c)), y(Math.max(c.o, c.c)) + 1),
      bodyW,
      volTop: stats.volMax > 0 && c.v != null ? h - 18 - (c.v / stats.volMax) * volH : h - 18,
      volBottom: h - 18,
    };
  });
  return { stats, bars, y, padT, plotH, lastY: y(stats.last.c), w, h };
}

function drawCandles(canvas, candles) {
  const ctx = canvas.getContext("2d");
  const dpr = (typeof window !== "undefined" && window.devicePixelRatio) || 1;
  const w = canvas.clientWidth || 620, h = canvas.clientHeight || 260;
  canvas.width = w * dpr; canvas.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const g = computeChartGeometry(candles, w, h);
  if (!g) {
    ctx.fillStyle = "#93a0bd"; ctx.font = "13px system-ui";
    ctx.fillText("No candle data available for this pool yet.", 12, 24);
    return;
  }
  // gridlines + price labels
  ctx.font = "10px ui-monospace, monospace";
  for (let i = 0; i <= 4; i++) {
    const p = g.stats.lo + ((g.stats.hi - g.stats.lo) / 4) * i;
    const yy = g.y(p);
    ctx.strokeStyle = "rgba(35,44,68,.7)"; ctx.beginPath(); ctx.moveTo(8, yy); ctx.lineTo(w - 64, yy); ctx.stroke();
    if (Math.abs(yy - g.lastY) > 12) { ctx.fillStyle = "#93a0bd"; ctx.fillText(fmtUsd(p), w - 60, yy + 3); }
  }
  for (const b of g.bars) {
    const color = b.up ? "#14f195" : "#ff5470";
    ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.beginPath(); ctx.moveTo(b.cx, b.wickTop); ctx.lineTo(b.cx, b.wickBottom); ctx.stroke();
    ctx.fillRect(b.cx - b.bodyW / 2, b.bodyTop, b.bodyW, Math.max(1, b.bodyBottom - b.bodyTop));
    ctx.globalAlpha = 0.35;
    ctx.fillRect(b.cx - b.bodyW / 2, b.volTop, b.bodyW, b.volBottom - b.volTop);
    ctx.globalAlpha = 1;
  }
  // last-price dashed line
  ctx.strokeStyle = "rgba(232,236,246,.55)"; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(8, g.lastY); ctx.lineTo(w - 64, g.lastY); ctx.stroke(); ctx.setLineDash([]);
  ctx.fillStyle = "#e8ecf6"; ctx.fillText(fmtUsd(g.stats.last.c), w - 60, g.lastY - 4);
}

/* ---------------- Compare rows (pure) ---------------- */
function partScore(token, key) {
  const p = token.radar && token.radar.parts.find((x) => x.key === key);
  return p ? Math.round(p.score) : null;
}
// best: "max" | "min" | null — which column to highlight, if any.
function compareRows(tokens) {
  const rows = [
    { label: "Radar Score", get: (t) => t.radar.total + " · " + t.radar.band, num: (t) => t.radar.total, best: "max" },
    ...COMPONENT_KEYS.map((k) => ({
      label: k, get: (t) => { const s = partScore(t, k); return s == null ? "no data" : s + "/100"; },
      num: (t) => partScore(t, k), best: "max",
    })),
    { label: "Price", get: (t) => fmtUsd(t.priceUsd), num: () => null, best: null },
    { label: "Change 1h / 24h", get: (t) => fmtPct(t.change1hPct) + " / " + fmtPct(t.change24hPct), num: () => null, best: null },
    { label: "Liquidity", get: (t) => fmtUsd(t.liquidityUsd), num: (t) => t.liquidityUsd, best: "max" },
    { label: "Volume 24h", get: (t) => fmtUsd(t.volume24hUsd), num: (t) => t.volume24hUsd, best: "max" },
    { label: "Market cap / FDV", get: (t) => fmtUsd(t.marketCapUsd) + " / " + fmtUsd(t.fdvUsd), num: (t) => t.marketCapUsd, best: "max" },
    { label: "Top-10 holders", get: (t) => (t.top10Pct != null ? t.top10Pct.toFixed(1) + "%" : "no data"), num: (t) => t.top10Pct, best: "min" },
    { label: "Pool age", get: (t) => fmtAge(t.poolCreatedAt), num: (t) => (t.poolCreatedAt ? Date.now() - new Date(t.poolCreatedAt).getTime() : null), best: "max" },
    { label: "Transactions 24h", get: (t) => (t.txns24h != null ? t.txns24h.toLocaleString() : "—"), num: (t) => t.txns24h, best: "max" },
    { label: "DEX", get: (t) => t.dex || "—", num: () => null, best: null },
  ];
  return rows.map((r) => {
    let bestIdxs = [];
    if (r.best && tokens.length > 1) {
      const nums = tokens.map(r.num);
      const valid = nums.filter((n) => n != null && !isNaN(n));
      if (valid.length > 1) {
        const target = r.best === "max" ? Math.max(...valid) : Math.min(...valid);
        bestIdxs = nums.map((n, i) => (n === target ? i : -1)).filter((i) => i >= 0);
      }
    }
    return { label: r.label, cells: tokens.map(r.get), bestIdx: bestIdxs.length ? bestIdxs[0] : -1, bestIdxs };
  });
}

/* ---------------- Daily share card data (pure) ---------------- */
function shareCardData(tokens) {
  const sorted = [...tokens].sort((a, b) => b.radar.total - a.radar.total);
  return {
    healthy: sorted.slice(0, 3),
    risky: sorted.slice(-3).reverse(),
    total: tokens.length,
    healthyCount: tokens.filter((t) => t.radar.total >= 70).length,
    riskyCount: tokens.filter((t) => t.radar.total < 45).length,
  };
}

/* ---------------- Data loading ---------------- */
async function loadFeed() {
  const status = $("#feedStatus");
  status.textContent = "Loading " + state.feed + " feed…";
  try {
    const res = await fetch("/api/radar?feed=" + encodeURIComponent(state.feed), { headers: { accept: "application/json" } });
    if (!res.ok) throw new Error("proxy " + res.status);
    const data = await res.json();
    if (data.mode === "live" && Array.isArray(data.tokens)) {
      state.mode = "live"; state.tokens = data.tokens; state.fetchedAt = data.fetchedAt;
    } else {
      throw new Error(data.reason || "no key");
    }
  } catch (e) {
    // Sample snapshot: local file first; if a deployment omits it, fall back
    // to the same snapshot in the public repo (identical bytes).
    let data = null;
    for (const url of ["data/sample.json", "https://raw.githubusercontent.com/fujitaaura-star/solana-memecoin-radar/main/data/sample.json"]) {
      try {
        const res = await fetch(url);
        if (res.ok) { data = await res.json(); break; }
      } catch (err) { /* try next source */ }
    }
    if (!data) { status.textContent = "Could not load live data or the sample snapshot. Check your connection and refresh."; return; }
    state.mode = "sample";
    state.tokens = data.feeds[state.feed] || data.feeds.new;
    state.fetchedAt = data.generatedAt;
  }
  state.tokens = state.tokens.map((t) => ({ ...t, radar: scoreToken(t) }));
  render();
}

function visibleTokens() {
  const minLiq = Number($("#minLiq").value || 0);
  const q = ($("#searchInp").value || "").trim().toLowerCase();
  const sort = $("#sortSel").value;
  let list = state.tokens.filter((t) => (t.liquidityUsd || 0) >= minLiq);
  if (state.watchOnly) list = list.filter((t) => isWatched(state.watchlist, t.mint));
  if (q) list = list.filter((t) => [t.name, t.symbol, t.mint].join(" ").toLowerCase().includes(q));
  const by = {
    score: (a, b) => b.radar.total - a.radar.total,
    age: (a, b) => new Date(b.poolCreatedAt) - new Date(a.poolCreatedAt),
    volume: (a, b) => (b.volume24hUsd || 0) - (a.volume24hUsd || 0),
    liquidity: (a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0),
  };
  return list.sort(by[sort] || by.score);
}

/* ---------------- Rendering ---------------- */
function compColor(v) { return v === "Pass" ? "var(--good)" : v === "Watch" ? "var(--watch)" : "var(--bad)"; }
function bandClass(b) { return b === "Healthy" ? "score-good" : b === "Watch" ? "score-watch" : "score-bad"; }

function render() {
  const badge = $("#modeBadge");
  badge.textContent = state.mode === "live" ? "Live · CoinGecko" : "Sample data";
  badge.className = "badge " + (state.mode === "live" ? "badge-live" : "badge-sample");

  const list = visibleTokens();
  const healthy = state.tokens.filter((t) => t.radar.total >= 70).length;
  const risky = state.tokens.filter((t) => t.radar.total < 45).length;
  $("#heroStats").innerHTML = [
    [state.tokens.length, "tokens on radar"],
    [healthy, "healthy (70+)"],
    [risky, "high risk (<45)"],
    [state.fetchedAt ? new Date(state.fetchedAt).toLocaleTimeString() : "—", state.mode === "live" ? "last live fetch" : "sample snapshot"],
  ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("");

  $("#feedStatus").textContent =
    (state.mode === "live"
      ? "Live CoinGecko onchain data · "
      : "Sample snapshot (add a CoinGecko key to the server env for live data) · ") +
    list.length + " of " + state.tokens.length + " tokens shown. Data by CoinGecko API.";

  $("#watchCount").textContent = state.watchlist.length ? " (" + state.watchlist.length + ")" : "";
  $("#watchToggleBtn").classList.toggle("active", state.watchOnly);
  $("#watchToggleBtn").setAttribute("aria-pressed", String(state.watchOnly));

  $("#tokenGrid").innerHTML = list.map(cardHtml).join("") ||
    `<p class="feed-status">${state.watchOnly ? "Your watchlist is empty for this feed. Tap ☆ Watch on a card to add a token — it is saved in this browser." : "No tokens match these filters. Lower the liquidity floor or clear the search."}</p>`;

  renderWatchlistPanel();
  renderCompareTray();
  bindCardButtons();
}

function cardHtml(t) {
  const r = t.radar;
  const watched = isWatched(state.watchlist, t.mint);
  const inCompare = state.compare.includes(t.mint);
  const comps = r.parts.map((p) => `
    <div class="comp" title="${p.key}: ${p.note}">
      <span>${p.key}</span>
      <span class="comp-bar"><span class="comp-fill" style="display:block;width:${Math.round(p.score)}%;background:${compColor(p.verdict)}"></span></span>
      <span class="comp-verdict" style="color:${compColor(p.verdict)}">${p.verdict}</span>
    </div>`).join("");
  const missing = COMPONENT_KEYS.filter((k) => !r.parts.some((p) => p.key === k));
  return `
  <article class="card">
    <div class="card-head">
      <div class="token-id">
        ${t.imageUrl ? `<img class="token-img" src="${t.imageUrl}" alt="" loading="lazy">` : `<span class="token-img" aria-hidden="true"></span>`}
        <div>
          <div class="token-name">${escapeHtml(t.name)} <span class="token-sub">${escapeHtml(t.symbol || "")}</span></div>
          <div class="token-sub">${escapeHtml(t.dex || "Solana DEX")} · pool ${fmtAge(t.poolCreatedAt)} old</div>
        </div>
      </div>
      <div class="score"><div class="score-ring ${bandClass(r.band)}">${r.total}</div><small>${r.band}</small></div>
    </div>
    <div class="metrics">
      <div class="metric"><span>Price</span><b>${fmtUsd(t.priceUsd)}</b></div>
      <div class="metric"><span>1h</span><b class="${(t.change1hPct || 0) >= 0 ? "up" : "down"}">${fmtPct(t.change1hPct)}</b></div>
      <div class="metric"><span>24h</span><b class="${(t.change24hPct || 0) >= 0 ? "up" : "down"}">${fmtPct(t.change24hPct)}</b></div>
      <div class="metric"><span>Liquidity</span><b>${fmtUsd(t.liquidityUsd)}</b></div>
      <div class="metric"><span>Volume 24h</span><b>${fmtUsd(t.volume24hUsd)}</b></div>
      <div class="metric"><span>Top 10 hold</span><b>${t.top10Pct != null ? t.top10Pct.toFixed(1) + "%" : "no data"}</b></div>
    </div>
    <div class="components">${comps}</div>
    ${missing.length ? `<p class="disclaimer">No data for: ${missing.join(", ")} — weight redistributed.</p>` : ""}
    <div class="card-foot">
      <span class="mono">${shortAddr(t.mint)}</span>
      <span class="card-actions">
        <button class="btn btn-small ${watched ? "btn-on" : ""}" type="button" data-watch="${t.mint}" aria-pressed="${watched}">${watched ? "★ Watching" : "☆ Watch"}</button>
        <button class="btn btn-small ${inCompare ? "btn-on" : ""}" type="button" data-compare="${t.mint}" aria-pressed="${inCompare}">${inCompare ? "✓ Compare" : "+ Compare"}</button>
        <button class="btn btn-small" type="button" data-detail="${t.mint}">Details</button>
        <a class="btn btn-small" href="https://solscan.io/token/${t.mint}" target="_blank" rel="noopener">Solscan ↗</a>
      </span>
    </div>
  </article>`;
}

function bindCardButtons() {
  document.querySelectorAll("[data-detail]").forEach((b) =>
    b.addEventListener("click", () => openDetail(b.getAttribute("data-detail"))));
  document.querySelectorAll("[data-watch]").forEach((b) =>
    b.addEventListener("click", () => {
      const t = state.tokens.find((x) => x.mint === b.getAttribute("data-watch"));
      if (t) { state.watchlist = toggleWatchlist(state.watchlist, t); store(WATCH_KEY, state.watchlist); render(); }
    }));
  document.querySelectorAll("[data-compare]").forEach((b) =>
    b.addEventListener("click", () => {
      const { list, error } = toggleCompare(state.compare, b.getAttribute("data-compare"));
      state.compare = list; store(COMPARE_KEY, state.compare);
      render();
      if (error) $("#feedStatus").textContent = error;
    }));
}

/* ---------------- Watchlist panel ---------------- */
function renderWatchlistPanel() {
  const panel = $("#watchlistPanel");
  if (!state.watchlist.length) { panel.hidden = true; panel.innerHTML = ""; return; }
  panel.hidden = false;
  const rows = state.watchlist.map((w) => {
    const t = state.tokens.find((x) => x.mint === w.mint);
    if (t) {
      return `<div class="watch-row">
        <span class="watch-name">${escapeHtml(t.name)} <span class="token-sub">${escapeHtml(t.symbol || "")}</span></span>
        <span class="score-ring score-mini ${bandClass(t.radar.band)}">${t.radar.total}</span>
        <span class="token-sub">${t.radar.band} · ${fmtUsd(t.priceUsd)} · 24h ${fmtPct(t.change24hPct)}</span>
        <span class="card-actions">
          <button class="btn btn-small" type="button" data-detail="${t.mint}">Details</button>
          <button class="btn btn-small" type="button" data-unwatch="${t.mint}">Remove</button>
        </span></div>`;
    }
    return `<div class="watch-row">
      <span class="watch-name">${escapeHtml(w.name)} <span class="token-sub">${escapeHtml(w.symbol || "")}</span></span>
      <span class="token-sub">not in current feed · score at add time: ${w.scoreAtAdd != null ? w.scoreAtAdd : "—"}</span>
      <span class="card-actions"><button class="btn btn-small" type="button" data-unwatch="${w.mint}">Remove</button></span></div>`;
  }).join("");
  panel.innerHTML = `<h2>Watchlist <span class="token-sub">(saved in this browser)</span></h2>${rows}
    <p class="disclaimer">Watchlist entries refresh with the current feed. Tokens not in this feed keep the score from when you added them.</p>`;
  panel.querySelectorAll("[data-detail]").forEach((b) =>
    b.addEventListener("click", () => openDetail(b.getAttribute("data-detail"))));
  panel.querySelectorAll("[data-unwatch]").forEach((b) =>
    b.addEventListener("click", () => {
      state.watchlist = state.watchlist.filter((w) => w.mint !== b.getAttribute("data-unwatch"));
      store(WATCH_KEY, state.watchlist); render();
    }));
}

/* ---------------- Compare ---------------- */
function renderCompareTray() {
  const tray = $("#compareTray");
  if (!state.compare.length) { tray.hidden = true; tray.innerHTML = ""; return; }
  tray.hidden = false;
  const chips = state.compare.map((mint) => {
    const t = state.tokens.find((x) => x.mint === mint);
    const w = state.watchlist.find((x) => x.mint === mint);
    const label = t ? t.symbol || t.name : w ? w.symbol || w.name : shortAddr(mint);
    return `<span class="chip">${escapeHtml(label)} <button type="button" data-uncompare="${mint}" aria-label="Remove ${escapeHtml(label)} from compare">✕</button></span>`;
  }).join("");
  tray.innerHTML = `<strong>Compare ${state.compare.length}/${COMPARE_MAX}:</strong> ${chips}
    <button class="btn btn-small" type="button" id="compareOpenBtn" ${state.compare.length < 2 ? "disabled" : ""}>Compare side by side</button>
    <button class="btn btn-small btn-ghost" type="button" id="compareClearBtn">Clear</button>
    ${state.compare.length < 2 ? `<span class="token-sub">add at least 2 tokens</span>` : ""}`;
  tray.querySelectorAll("[data-uncompare]").forEach((b) =>
    b.addEventListener("click", () => {
      state.compare = state.compare.filter((m) => m !== b.getAttribute("data-uncompare"));
      store(COMPARE_KEY, state.compare); render();
    }));
  const openBtn = $("#compareOpenBtn");
  if (openBtn) openBtn.addEventListener("click", openCompare);
  $("#compareClearBtn").addEventListener("click", () => { state.compare = []; store(COMPARE_KEY, state.compare); render(); });
}

function openCompare() {
  const tokens = state.compare.map((mint) => state.tokens.find((x) => x.mint === mint)).filter(Boolean);
  if (tokens.length < 2) {
    $("#compareBody").innerHTML = `<h2 id="compareTitle">Compare</h2><p>Select at least 2 tokens from the current feed to compare. Tokens from another feed keep their slot — switch feeds or clear the selection.</p>`;
  } else {
    const rows = compareRows(tokens);
    $("#compareBody").innerHTML = `
      <h2 id="compareTitle">Side-by-side compare</h2>
      <p class="token-sub">${state.mode === "live" ? "Live CoinGecko data" : "Sample data — for UI evaluation, not live market data"} · best value per row is highlighted · Data by CoinGecko API</p>
      <div class="compare-scroll"><table class="compare-table">
        <thead><tr><th></th>${tokens.map((t) => `<th>${escapeHtml(t.name)}<br><span class="token-sub">${escapeHtml(t.symbol || "")} · ${shortAddr(t.mint)}</span></th>`).join("")}</tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${r.label}</td>${r.cells.map((c, i) => `<td class="${r.bestIdxs.includes(i) ? "cell-best" : ""}">${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      <p class="disclaimer">Highlighting marks the healthier measured value for that row only — it is not a recommendation. Not financial advice.</p>`;
  }
  $("#compareModal").hidden = false;
}

/* ---------------- Token detail: chart + holders + audit ---------------- */
async function fetchOhlcv(token) {
  if (state.mode === "sample") return { candles: token.ohlcv || [], sample: true };
  try {
    const res = await fetch(`/api/ohlcv?pool=${encodeURIComponent(token.poolAddress || "")}&timeframe=${state.chartTimeframe}`,
      { headers: { accept: "application/json" } });
    const data = await res.json();
    if (data.mode === "live" && Array.isArray(data.candles)) return { candles: data.candles, sample: false };
    throw new Error(data.reason || "no candles");
  } catch (e) {
    return { candles: token.ohlcv || [], sample: true, error: String(e.message || e) };
  }
}

async function ensureHolders(token) {
  if (holderRows(token) || state.mode === "sample" || !token.mint) return;
  try {
    const res = await fetch(`/api/token?mint=${encodeURIComponent(token.mint)}`, { headers: { accept: "application/json" } });
    const data = await res.json();
    if (data.mode === "live") {
      token.holders = data.holders;
      if (data.top10Pct != null) token.top10Pct = data.top10Pct;
      if (data.gtScore != null) token.gtScore = data.gtScore;
      token.radar = scoreToken(token);
    }
  } catch (e) { /* holder table shows its no-data state */ }
}

function holderTableHtml(token) {
  const rows = holderRows(token);
  const sample = state.mode === "sample";
  if (!rows) {
    return `<h3>Holder concentration</h3>
      <p class="token-sub">No holder distribution data for this token yet${sample ? " in the sample snapshot" : " from CoinGecko token info"} — the Holders component weight is redistributed in the score.</p>`;
  }
  const count = token.holders && token.holders.count;
  return `<h3>Holder concentration ${sample ? `<span class="badge badge-sample">Sample</span>` : ""}</h3>
    ${count != null ? `<p class="token-sub">${count.toLocaleString()} holders (CoinGecko token info)</p>` : ""}
    <table class="detail-table holder-table">
      ${rows.map((r) => `<tr><td>${r.label}</td><td><span class="holder-bar"><span class="holder-fill" style="display:block;width:${clamp(r.pct, 0, 100)}%"></span></span> ${r.pct.toFixed(1)}%</td></tr>`).join("")}
    </table>
    <p class="disclaimer">${sample ? "Sample holder breakdown from the bundled snapshot — illustrative, not live wallet data." : "Distribution from CoinGecko token info. Top-10 share feeds the Holders score component."}</p>`;
}

async function openDetail(mint) {
  const t = state.tokens.find((x) => x.mint === mint);
  if (!t) return;
  state.detailMint = mint;
  const watched = isWatched(state.watchlist, mint);
  const inCompare = state.compare.includes(mint);
  $("#detailBody").innerHTML = `
    <h2 id="detailTitle">${escapeHtml(t.name)} <span class="token-sub">${escapeHtml(t.symbol || "")}</span></h2>
    <p><strong>Radar Score ${t.radar.total}/100 — ${t.radar.band}.</strong> Higher means healthier (lower measured risk).</p>
    <p class="card-actions">
      <button class="btn btn-small ${watched ? "btn-on" : ""}" type="button" id="detailWatchBtn">${watched ? "★ Watching" : "☆ Watch"}</button>
      <button class="btn btn-small ${inCompare ? "btn-on" : ""}" type="button" id="detailCompareBtn">${inCompare ? "✓ In compare" : "+ Compare"}</button>
    </p>
    <h3>Price chart (OHLCV) ${state.mode === "sample" ? `<span class="badge badge-sample">Sample chart</span>` : ""}</h3>
    <div class="chart-controls" role="group" aria-label="Chart timeframe">
      ${["minute", "hour", "day"].map((tf) => `<button class="btn btn-small ${state.chartTimeframe === tf ? "btn-on" : ""}" type="button" data-tf="${tf}" ${state.mode === "sample" && tf !== "hour" ? "disabled title='Sample snapshot holds hourly candles'" : ""}>${tf === "minute" ? "15m" : tf === "hour" ? "1h" : "1d"}</button>`).join("")}
      <span class="token-sub" id="chartNote">loading candles…</span>
    </div>
    <canvas id="ohlcvChart" class="ohlcv-chart" aria-label="Candlestick price chart"></canvas>
    <div id="holderSection"><p class="token-sub">Loading holder data…</p></div>
    <h3>Component audit</h3>
    <table class="detail-table" id="auditTable"></table>
    <table class="detail-table">
      <tr><td>Mint (Solana)</td><td class="mono">${t.mint}</td></tr>
      <tr><td>Pool</td><td class="mono">${t.poolAddress || "—"}</td></tr>
      <tr><td>DEX</td><td>${escapeHtml(t.dex || "—")}</td></tr>
      <tr><td>Pool created</td><td>${t.poolCreatedAt ? new Date(t.poolCreatedAt).toLocaleString() : "—"} (${fmtAge(t.poolCreatedAt)} ago)</td></tr>
      <tr><td>Price</td><td>${fmtUsd(t.priceUsd)}</td></tr>
      <tr><td>Liquidity / Volume 24h</td><td>${fmtUsd(t.liquidityUsd)} / ${fmtUsd(t.volume24hUsd)}</td></tr>
      <tr><td>Market cap / FDV</td><td>${fmtUsd(t.marketCapUsd)} / ${fmtUsd(t.fdvUsd)}</td></tr>
      <tr><td>Transactions 24h</td><td>${t.txns24h != null ? t.txns24h.toLocaleString() : "—"}</td></tr>
    </table>
    <p class="disclaimer">Data by CoinGecko API${state.mode === "sample" ? " (sample snapshot shown — chart and holders are labeled sample values)" : ""}. Not financial advice.</p>
    <p><a href="https://solscan.io/token/${t.mint}" target="_blank" rel="noopener">Open on Solscan ↗</a> · <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko ↗</a></p>`;
  $("#detailModal").hidden = false;

  const renderAudit = () => {
    $("#auditTable").innerHTML = t.radar.parts.map((p) =>
      `<tr><td>${p.key} (weight ${p.weight})</td><td><strong style="color:${compColor(p.verdict)}">${Math.round(p.score)} · ${p.verdict}</strong> — ${escapeHtml(p.note)}</td></tr>`).join("");
  };
  renderAudit();

  $("#detailWatchBtn").addEventListener("click", () => {
    state.watchlist = toggleWatchlist(state.watchlist, t); store(WATCH_KEY, state.watchlist); render(); openDetail(mint);
  });
  $("#detailCompareBtn").addEventListener("click", () => {
    const { list, error } = toggleCompare(state.compare, mint);
    state.compare = list; store(COMPARE_KEY, state.compare); render();
    if (error) { $("#chartNote").textContent = error; } else openDetail(mint);
  });
  document.querySelectorAll("[data-tf]").forEach((b) => b.addEventListener("click", () => {
    state.chartTimeframe = b.getAttribute("data-tf"); openDetail(mint);
  }));

  const [{ candles, sample, error }] = await Promise.all([fetchOhlcv(t), ensureHolders(t)]);
  if (state.detailMint !== mint) return; // user moved on
  renderAudit();
  $("#holderSection").innerHTML = holderTableHtml(t);
  const canvas = $("#ohlcvChart");
  if (canvas) drawCandles(canvas, candles);
  const stats = candleStats(candles);
  $("#chartNote").textContent = stats
    ? `${candles.length} candles · ${sample ? "sample chart (synthetic snapshot candles, not live prices)" : "live CoinGecko OHLCV"} · range ${fmtUsd(stats.lo)}–${fmtUsd(stats.hi)} · window ${fmtPct(stats.changePct)}${error ? " · live fetch failed: " + error : ""}`
    : "No candles available for this pool yet.";
}

/* ---------------- Daily share card ---------------- */
function drawShareCard(canvas) {
  const W = 1200, H = 675;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");
  const data = shareCardData(state.tokens);
  const sample = state.mode === "sample";
  const dateStr = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  const feedLabel = { new: "New pools", trending: "Trending", megafilter: "Quality screen" }[state.feed] || state.feed;

  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, "#0b0e14"); grad.addColorStop(1, "#171e30");
  ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "#14f195"; ctx.lineWidth = 4; ctx.strokeRect(10, 10, W - 20, H - 20);

  ctx.fillStyle = "#e8ecf6"; ctx.font = "bold 44px system-ui, sans-serif";
  ctx.fillText("Solana Memecoin Radar", 48, 78);
  // Watermark: creator handle, top-right, visible on every shared card.
  ctx.textAlign = "right"; ctx.fillStyle = "rgba(232,236,246,.75)"; ctx.font = "bold 26px system-ui, sans-serif";
  ctx.fillText("@FujitaAura", W - 48, 64);
  ctx.textAlign = "left";
  ctx.fillStyle = "#93a0bd"; ctx.font = "24px system-ui, sans-serif";
  ctx.fillText("Daily radar · " + feedLabel + " · " + dateStr, 48, 116);
  ctx.fillText(data.total + " tokens scanned · " + data.healthyCount + " healthy (70+) · " + data.riskyCount + " high risk (<45)", 48, 150);
  if (sample) {
    ctx.fillStyle = "#ffb020"; ctx.font = "bold 26px system-ui, sans-serif";
    ctx.fillText("SAMPLE DATA — illustrative snapshot, not live market data", 48, 192);
  }

  const col = (x, title, color, tokens) => {
    ctx.fillStyle = color; ctx.font = "bold 28px system-ui, sans-serif";
    ctx.fillText(title, x, 248);
    tokens.forEach((t, i) => {
      const y = 300 + i * 96;
      ctx.fillStyle = "#121724"; ctx.fillRect(x, y - 44, 520, 80);
      ctx.strokeStyle = "#232c44"; ctx.lineWidth = 1; ctx.strokeRect(x, y - 44, 520, 80);
      ctx.fillStyle = color; ctx.font = "bold 40px system-ui, sans-serif";
      ctx.fillText(String(t.radar.total), x + 18, y + 14);
      ctx.fillStyle = "#e8ecf6"; ctx.font = "bold 26px system-ui, sans-serif";
      ctx.fillText(t.name + " (" + (t.symbol || "") + ")", x + 96, y - 2);
      ctx.fillStyle = "#93a0bd"; ctx.font = "20px system-ui, sans-serif";
      ctx.fillText(t.radar.band + " · liq " + fmtUsd(t.liquidityUsd) + " · 24h " + fmtPct(t.change24hPct) + " · top10 " + (t.top10Pct != null ? t.top10Pct.toFixed(1) + "%" : "n/a"), x + 96, y + 26);
    });
  };
  col(48, "Top healthy", "#14f195", data.healthy);
  col(632, "Highest risk", "#ff5470", data.risky);

  ctx.fillStyle = "#93a0bd"; ctx.font = "20px system-ui, sans-serif";
  ctx.fillText("Data by CoinGecko API · Radar Score 0–100 (higher = healthier measured risk) · @FujitaAura", 48, 606);
  ctx.fillStyle = "#6f7b99"; ctx.font = "18px system-ui, sans-serif";
  ctx.fillText("Not financial advice. A high score is not a buy signal; memecoins can go to zero in minutes.", 48, 638);
  return data;
}

function openShareCard() {
  $("#shareModal").hidden = false;
  drawShareCard($("#shareCanvas"));
}

/* ---------------- Events ---------------- */
function init() {
  state.watchlist = loadStored(WATCH_KEY, []);
  state.compare = loadStored(COMPARE_KEY, []).slice(0, COMPARE_MAX);

  document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
    tab.classList.add("active");
    state.feed = tab.getAttribute("data-feed");
    loadFeed();
  }));
  ["minLiq", "sortSel", "searchInp"].forEach((id) => $("#" + id).addEventListener("input", render));
  $("#refreshBtn").addEventListener("click", loadFeed);
  $("#watchToggleBtn").addEventListener("click", () => { state.watchOnly = !state.watchOnly; render(); });
  $("#shareBtn").addEventListener("click", openShareCard);
  $("#shareDownloadBtn").addEventListener("click", () => {
    const canvas = $("#shareCanvas");
    canvas.toBlob((blob) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "solana-memecoin-radar-" + new Date().toISOString().slice(0, 10) + (state.mode === "sample" ? "-sample" : "") + ".png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }, "image/png");
  });
  $("#shareCopyBtn").addEventListener("click", async () => {
    const note = $("#shareCopyNote");
    const canvas = $("#shareCanvas");
    try {
      const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
      if (!blob || !navigator.clipboard || typeof ClipboardItem === "undefined") throw new Error("unsupported");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      note.textContent = "Copied — paste it anywhere.";
    } catch (e) {
      note.textContent = "Copy not supported in this browser — use Download PNG.";
    }
  });
  $("#detailClose").addEventListener("click", () => { $("#detailModal").hidden = true; state.detailMint = null; });
  $("#detailModal").addEventListener("click", (e) => { if (e.target.id === "detailModal") { e.target.hidden = true; state.detailMint = null; } });
  $("#compareClose").addEventListener("click", () => { $("#compareModal").hidden = true; });
  $("#compareModal").addEventListener("click", (e) => { if (e.target.id === "compareModal") e.target.hidden = true; });
  $("#shareClose").addEventListener("click", () => { $("#shareModal").hidden = true; });
  $("#shareModal").addEventListener("click", (e) => { if (e.target.id === "shareModal") e.target.hidden = true; });

  loadFeed();
  setInterval(() => { if (state.mode === "live") loadFeed(); }, 60000);
}

if (typeof document !== "undefined") init();

// Exported for headless unit tests (tests/day2.test.mjs). No effect in browser.
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    scoreToken, toggleWatchlist, isWatched, toggleCompare, holderRows,
    candleStats, computeChartGeometry, compareRows, shareCardData,
    fmtUsd, fmtPct, COMPARE_MAX,
  };
}
