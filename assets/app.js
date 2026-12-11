"use strict";
/* Solana Memecoin Radar — Day 1 build.
   Data flow: browser -> /api/radar (serverless proxy holding the CoinGecko key)
   -> CoinGecko Onchain API. If the proxy reports no key (or the site is hosted
   statically without functions), the app falls back to data/sample.json and
   labels itself "Sample data" — it never pretends sample rows are live. */

const state = { feed: "new", tokens: [], mode: "sample", fetchedAt: null };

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
    const res = await fetch("data/sample.json");
    const data = await res.json();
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

  $("#tokenGrid").innerHTML = list.map(cardHtml).join("") ||
    `<p class="feed-status">No tokens match these filters. Lower the liquidity floor or clear the search.</p>`;

  document.querySelectorAll("[data-detail]").forEach((b) =>
    b.addEventListener("click", () => openDetail(b.getAttribute("data-detail"))));
}

function compColor(v) { return v === "Pass" ? "var(--good)" : v === "Watch" ? "var(--watch)" : "var(--bad)"; }
function bandClass(b) { return b === "Healthy" ? "score-good" : b === "Watch" ? "score-watch" : "score-bad"; }

function cardHtml(t) {
  const r = t.radar;
  const comps = r.parts.map((p) => `
    <div class="comp" title="${p.key}: ${p.note}">
      <span>${p.key}</span>
      <span class="comp-bar"><span class="comp-fill" style="display:block;width:${Math.round(p.score)}%;background:${compColor(p.verdict)}"></span></span>
      <span class="comp-verdict" style="color:${compColor(p.verdict)}">${p.verdict}</span>
    </div>`).join("");
  const missing = ["Liquidity", "Volume quality", "Holders", "Pool age", "Momentum"]
    .filter((k) => !r.parts.some((p) => p.key === k));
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
        <button class="btn" type="button" data-detail="${t.mint}">Details</button>
        <a class="btn" href="https://solscan.io/token/${t.mint}" target="_blank" rel="noopener">Solscan ↗</a>
      </span>
    </div>
  </article>`;
}

function shortAddr(a) { return a ? a.slice(0, 4) + "…" + a.slice(-4) : "—"; }
function escapeHtml(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------------- Detail modal (Day-1: facts + component audit) ---------------- */
function openDetail(mint) {
  const t = state.tokens.find((x) => x.mint === mint);
  if (!t) return;
  const r = t.radar;
  $("#detailBody").innerHTML = `
    <h2 id="detailTitle">${escapeHtml(t.name)} <span class="token-sub">${escapeHtml(t.symbol || "")}</span></h2>
    <p><strong>Radar Score ${r.total}/100 — ${r.band}.</strong> Higher means healthier (lower measured risk). Component audit:</p>
    <table class="detail-table">
      ${r.parts.map((p) => `<tr><td>${p.key} (weight ${p.weight})</td><td><strong style="color:${compColor(p.verdict)}">${Math.round(p.score)} · ${p.verdict}</strong> — ${escapeHtml(p.note)}</td></tr>`).join("")}
    </table>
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
    <p class="disclaimer">OHLCV chart, holder table, and watchlist arrive on Day 2 of the sprint. Data by CoinGecko API. Not financial advice.</p>
    <p><a href="https://solscan.io/token/${t.mint}" target="_blank" rel="noopener">Open on Solscan ↗</a> · <a href="https://www.coingecko.com" target="_blank" rel="noopener">CoinGecko ↗</a></p>`;
  $("#detailModal").hidden = false;
}

/* ---------------- Events ---------------- */
document.querySelectorAll(".tab").forEach((tab) => tab.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.remove("active"));
  tab.classList.add("active");
  state.feed = tab.getAttribute("data-feed");
  loadFeed();
}));
["minLiq", "sortSel", "searchInp"].forEach((id) => $("#" + id).addEventListener("input", render));
$("#refreshBtn").addEventListener("click", loadFeed);
$("#detailClose").addEventListener("click", () => { $("#detailModal").hidden = true; });
$("#detailModal").addEventListener("click", (e) => { if (e.target.id === "detailModal") e.target.hidden = true; });

loadFeed();
setInterval(() => { if (state.mode === "live") loadFeed(); }, 60000);
