// Cloudflare Worker: fetches live NSE data and returns clean JSON for the website.
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CORS = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };

async function getCookies() {
  const r = await fetch("https://www.nseindia.com/", {
    headers: { "User-Agent": UA, "Accept": "text/html,*/*", "Accept-Language": "en-US,en;q=0.9" },
  });
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  return sc.map((c) => c.split(";")[0]).join("; ");
}

async function nse(path, cookie) {
  const r = await fetch("https://www.nseindia.com" + path, {
    headers: {
      "User-Agent": UA,
      "Accept": "application/json, text/plain, */*",
      "Accept-Language": "en-US,en;q=0.9",
      "Referer": "https://www.nseindia.com/market-data/live-equity-market",
      "Cookie": cookie,
    },
  });
  if (!r.ok) throw new Error("NSE returned " + r.status + " for " + path);
  return r.json();
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS")
      return new Response(null, { headers: { ...CORS, "Access-Control-Allow-Methods": "GET" } });
    const url = new URL(req.url);
    if (url.pathname !== "/api/market")
      return new Response(JSON.stringify({ ok: true, use: "/api/market" }), { headers: CORS });

    const cache = caches.default;
    const key = new Request(url.origin + "/api/market");
    const hit = await cache.match(key);
    if (hit) return hit;

    try {
      const ck = await getCookies();
      const [eq, oi] = await Promise.all([
        nse("/api/equity-stockIndices?index=NIFTY%20500", ck),
        nse("/api/live-analysis-oi-spurts-underlyings", ck).catch(() => null),
      ]);
      const oim = {};
      if (oi && oi.data) oi.data.forEach((x) => (oim[x.symbol] = x));

      const stocks = (eq.data || [])
        .filter((x) => x.meta && x.symbol !== "NIFTY 500" && x.lastPrice > 0 && x.previousClose > 0)
        .map((x) => {
          const o = oim[x.symbol];
          const op = x.open > 0 ? x.open : null;
          return {
            sym: x.symbol,
            sec: x.meta.industry || "Other",
            ltp: x.lastPrice,
            pc: x.previousClose,
            op,
            chg: (x.lastPrice / x.previousClose - 1) * 100,
            fo: op ? (x.lastPrice / op - 1) * 100 : null,
            gap: op ? (op / x.previousClose - 1) * 100 : null,
            vol: x.totalTradedVolume || 0,
            fno: !!x.meta.isFNOSec,
            oi: o ? Number(o.latestOI) : null,
            oic: o && o.avgInOI != null ? Number(o.avgInOI) : null,
          };
        });

      const res = new Response(JSON.stringify({ ts: new Date().toISOString(), oiOk: !!oi, stocks }), {
        headers: { ...CORS, "Cache-Control": "public, max-age=20" },
      });
      ctx.waitUntil(cache.put(key, res.clone()));
      return res;
    } catch (e) {
      return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 502, headers: CORS });
    }
  },
};
