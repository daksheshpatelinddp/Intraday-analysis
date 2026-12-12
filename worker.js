// Cloudflare Worker: live NSE data for the website. Tries several NSE lists and reports what NSE answered.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CORS = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };

const jarStr = (j) => Object.entries(j).map(([k, v]) => k + "=" + v).join("; ");

async function getCookies() {
  const jar = {};
  for (const u of ["https://www.nseindia.com/", "https://www.nseindia.com/market-data/live-equity-market"]) {
    try {
      const r = await fetch(u, {
        headers: { "User-Agent": UA, "Accept": "text/html,application/xhtml+xml,*/*", "Accept-Language": "en-US,en;q=0.9", "Cookie": jarStr(jar) },
      });
      (r.headers.getSetCookie ? r.headers.getSetCookie() : []).forEach((c) => {
        const kv = c.split(";")[0], i = kv.indexOf("=");
        if (i > 0) jar[kv.slice(0, i)] = kv.slice(i + 1);
      });
    } catch (e) {}
  }
  return jarStr(jar);
}

async function nse(path, ck, log, name) {
  try {
    const r = await fetch("https://www.nseindia.com" + path, {
      headers: {
        "User-Agent": UA, "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.nseindia.com/market-data/live-equity-market", "Cookie": ck,
        "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin",
      },
    });
    const t = await r.text();
    log.push({ name, status: r.status, head: t.slice(0, 100) });
    if (!r.ok) return null;
    return JSON.parse(t);
  } catch (e) {
    log.push({ name, status: "error", head: String(e.message || e) });
    return null;
  }
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS")
      return new Response(null, { headers: { ...CORS, "Access-Control-Allow-Methods": "GET" } });
    const url = new URL(req.url);
    if (url.pathname !== "/api/market")
      return new Response(JSON.stringify({ ok: true, use: "/api/market", debug: "/api/market?debug=1" }), { headers: CORS });

    const debug = url.searchParams.get("debug");
    const cache = caches.default;
    const key = new Request(url.origin + "/api/market");
    if (!debug) { const hit = await cache.match(key); if (hit) return hit; }

    const log = [];
    const ck = await getCookies();
    log.push({ name: "cookies", status: ck ? "ok" : "none", head: ck.slice(0, 40) });
    const [fo, big, oi] = await Promise.all([
      nse("/api/equity-stockIndices?index=SECURITIES%20IN%20F%26O", ck, log, "F&O list"),
      nse("/api/equity-stockIndices?index=NIFTY%20500", ck, log, "Nifty 500"),
      nse("/api/live-analysis-oi-spurts-underlyings", ck, log, "OI"),
    ]);
    if (debug) return new Response(JSON.stringify(log, null, 1), { headers: CORS });

    const oim = {};
    if (oi && oi.data) oi.data.forEach((x) => (oim[x.symbol] = x));
    const map = new Map();
    const add = (rows, isFo) => (rows || []).forEach((x) => {
      if (x.priority === 1 || /^NIFTY|^SECURITIES/.test(x.symbol) || !(x.lastPrice > 0) || !(x.previousClose > 0)) return;
      const m = x.meta || {}, o = oim[x.symbol], op = x.open > 0 ? x.open : null;
      const prev = map.get(x.symbol);
      map.set(x.symbol, {
        sym: x.symbol,
        sec: m.industry || (prev && prev.sec) || "Other",
        ltp: x.lastPrice, pc: x.previousClose, op,
        chg: (x.lastPrice / x.previousClose - 1) * 100,
        fo: op ? (x.lastPrice / op - 1) * 100 : null,
        gap: op ? (op / x.previousClose - 1) * 100 : null,
        vol: x.totalTradedVolume || 0,
        fno: isFo || !!m.isFNOSec || !!(prev && prev.fno),
        oi: o ? Number(o.latestOI) : null,
        oic: o && o.avgInOI != null ? Number(o.avgInOI) : null,
      });
    });
    add(big && big.data, false);
    add(fo && fo.data, true);
    const stocks = [...map.values()];

    if (!stocks.length) {
      const why = log.map((l) => l.name + " " + l.status).join(", ");
      return new Response(JSON.stringify({ error: "No data from NSE (" + why + ")", log }), { status: 502, headers: CORS });
    }
    const res = new Response(JSON.stringify({ ts: new Date().toISOString(), oiOk: !!oi, stocks }), {
      headers: { ...CORS, "Cache-Control": "public, max-age=20" },
    });
    ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  },
};
