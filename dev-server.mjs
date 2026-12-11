// Zero-dependency local dev server: static files + the three serverless
// proxies, so judges can run live mode with nothing but Node.js — no
// hosting account and no package downloads.
//
//   node dev-server.mjs            # http://localhost:8000
//   PORT=9000 node dev-server.mjs
//
// The CoinGecko key is read from COINGECKO_API_KEY (environment, or a
// local .env.local copied from .env.example). Without a key the proxies
// answer {mode:"sample"} and the app runs on the labeled sample snapshot.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 8000);

// Minimal .env.local loader (KEY=VALUE lines; existing env wins).
if (existsSync(join(ROOT, ".env.local"))) {
  for (const line of readFileSync(join(ROOT, ".env.local"), "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] == null) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".md": "text/plain; charset=utf-8",
};

const apiHandlers = {
  "/api/radar": (await import("./api/radar.js")).default,
  "/api/ohlcv": (await import("./api/ohlcv.js")).default,
  "/api/token": (await import("./api/token.js")).default,
};

function shimRes(res) {
  return {
    setHeader(k, v) { res.setHeader(k, v); },
    status(code) { res.statusCode = code; return this; },
    json(body) {
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify(body));
      return this;
    },
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const handler = apiHandlers[url.pathname];
  if (handler) {
    const query = Object.fromEntries(url.searchParams.entries());
    try {
      await handler({ query }, shimRes(res));
    } catch (err) {
      res.statusCode = 500;
      res.setHeader("content-type", "application/json; charset=utf-8");
      res.end(JSON.stringify({ mode: "sample", reason: String((err && err.message) || err) }));
    }
    return;
  }
  const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
  const file = normalize(join(ROOT, rel));
  if (!file.startsWith(ROOT)) { res.statusCode = 403; res.end("Forbidden"); return; }
  try {
    const data = await readFile(file);
    res.setHeader("content-type", MIME[extname(file)] || "application/octet-stream");
    res.end(data);
  } catch {
    res.statusCode = 404;
    res.end("Not found");
  }
});

server.listen(PORT, () => {
  console.log(`Solana Memecoin Radar dev server: http://localhost:${PORT}`);
  console.log(process.env.COINGECKO_API_KEY
    ? "Mode: live CoinGecko data (key from environment)."
    : "Mode: sample data (no COINGECKO_API_KEY set).");
});
