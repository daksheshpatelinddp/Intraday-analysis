// Cloudflare Worker: live NSE data for the website (uses NSE's newer market-watch endpoint).
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CORS = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
const jarStr = (j) => Object.entries(j).map(([k, v]) => k + "=" + v).join("; ");
const num = (v) => { if (v == null || v === "") return null; const n = Number(String(v).replace(/,/g, "")); return isFinite(n) ? n : null; };
const pick = (r, keys) => { for (const k of keys) if (r[k] != null && r[k] !== "") return r[k]; return null; };
const csv = (t) => t.split(/\r?\n/).filter(Boolean).map((l) => l.split(",").map((x) => x.trim().replace(/^"|"$/g, "")));
function findRows(j) {
  if (Array.isArray(j)) return j;
  if (!j || typeof j !== "object") return [];
  for (const k of ["data", "dataList", "rows", "stocks"]) {
    const v = j[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") { const r = findRows(v); if (r.length) return r; }
  }
  return [];
}

async function getCookies() {
  const jar = {};
  for (const u of ["https://www.nseindia.com/", "https://www.nseindia.com/market-data/live-equity-market"]) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": UA, "Accept": "text/html,*/*", "Accept-Language": "en-US,en;q=0.9", "Cookie": jarStr(jar) } });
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
      headers: { "User-Agent": UA, "Accept": "*/*", "Accept-Language": "en-US,en;q=0.9",
        "Referer": "https://www.nseindia.com/market-data/live-equity-market", "Cookie": ck,
        "Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Sec-Fetch-Site": "same-origin" },
    });
    const t = await r.text();
    const e = { name, status: r.status, head: t.slice(0, 80) };
    log.push(e);
    if (!r.ok) return null;
    const j = JSON.parse(t);
    const rows = findRows(j);
    e.rows = rows.length;
    if (rows[0]) e.sample = JSON.stringify(rows[0]).slice(0, 500);
    return j;
  } catch (e) {
    log.push({ name, status: "error", head: String(e.message || e) });
    return null;
  }
}

let STATIC = null, STATIC_T = 0;
async function getStatic(log) {
  if (STATIC && Date.now() - STATIC_T < 6 * 3600e3) return STATIC;
  const get = async (u, name) => {
    try {
      const r = await fetch(u, { headers: { "User-Agent": UA, "Accept": "*/*" } });
      log.push({ name, status: r.status });
      return r.ok ? await r.text() : "";
    } catch (e) { log.push({ name, status: "error", head: String(e.message || e) }); return ""; }
  };
  const [a, b, c] = await Promise.all([
    get("https://nsearchives.nseindia.com/content/indices/ind_nifty500list.csv", "Industry list"),
    get("https://nsearchives.nseindia.com/content/fo/fo_mktlots.csv", "F&O list"),
    get("https://nsearchives.nseindia.com/content/indices/ind_niftytotalmarket_list.csv", "Total market list"),
  ]);
  const ind = {}, fo = new Set();
  [a, c].forEach((txt) => { const A = csv(txt); if (A.length) { const hi = A[0].findIndex((x) => /industry/i.test(x)), hs = A[0].findIndex((x) => /^symbol/i.test(x)); A.slice(1).forEach((r) => { if (r[hs] && !ind[r[hs]]) ind[r[hs]] = r[hi]; }); } });
  const B = csv(b);
  if (B.length) { const hs = B[0].findIndex((x) => /^symbol/i.test(x)); B.slice(1).forEach((r) => { if (r[hs]) fo.add(r[hs]); }); }
  if (Object.keys(ind).length) { STATIC = { ind, fo }; STATIC_T = Date.now(); }
  return { ind, fo };
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { headers: { ...CORS, "Access-Control-Allow-Methods": "GET" } });
    const url = new URL(req.url);
    if (url.pathname !== "/api/market") return new Response(JSON.stringify({ ok: true, use: "/api/market", debug: "/api/market?debug=1" }), { headers: CORS });
    const debug = url.searchParams.get("debug");
    const cache = caches.default, key = new Request(url.origin + "/api/market");
    if (!debug) { const hit = await cache.match(key); if (hit) return hit; }

    const log = [];
    const ck = await getCookies();
    const [st, oi] = await Promise.all([getStatic(log), nse("/api/live-analysis-oi-spurts-underlyings", ck, log, "OI")]);
    const LISTS = [["NIFTY 50", "Nifty 50"], ["NIFTY NEXT 50", "Nifty Next 50"], ["NIFTY 100", "Nifty 100"], ["NIFTY 500", "Nifty 500"], ["NIFTY MIDCAP 150", "Midcap 150"], ["NIFTY SMALLCAP 250", "Smallcap 250"], ["NIFTY MICROCAP 250", "Microcap 250"], ["NIFTY TOTAL MARKET", "Total Market"], ["SECURITIES IN F&O", "F&O"]];
    const [ai, ...lj] = await Promise.all([
      nse("/api/allIndices", ck, log, "All indices"),
      ...LISTS.map(([n]) => nse("/api/NextApi/apiClient/marketWatchApi?functionName=getIndicesData&symbol=" + encodeURIComponent(n), ck, log, n)),
    ]);
    const seen = new Set(), rows = [], ixm = {};
    lj.forEach((j, i) => findRows(j).forEach((x) => {
      const s = pick(x, ["symbol", "cmSymbol", "symbolName", "identifier"]);
      if (!s) return;
      (ixm[s] = ixm[s] || []).push(LISTS[i][1]);
      if (!seen.has(s)) { seen.add(s); rows.push(x); }
    }));
    const indices = [];
    findRows(ai).forEach((x) => {
      const name = x.index || x.indexSymbol, ltp = num(x.last), pc = num(x.previousClose), op = num(x.open);
      if (!name || !(ltp > 0)) return;
      const chg = num(x.percentChange) != null ? num(x.percentChange) : pc ? (ltp / pc - 1) * 100 : null;
      indices.push({ n: name, ltp, chg, fo: op > 0 ? (ltp / op - 1) * 100 : null, adv: num(x.advances), dec: num(x.declines) });
    });
    if (debug) return new Response(JSON.stringify(log, null, 1), { headers: CORS });

    const oim = {};
    if (oi && oi.data) oi.data.forEach((x) => (oim[x.symbol] = x));
    const stocks = [];
    rows.forEach((x) => {
      const sym = pick(x, ["symbol", "cmSymbol", "symbolName", "identifier"]);
      const ltp = num(pick(x, ["lastPrice", "ltp", "lastTradedPrice", "last", "price"]));
      let pc = num(pick(x, ["previousClose", "prevClose", "pClose", "previousClosePrice", "prevClosePrice"]));
      const pch = num(pick(x, ["pChange", "pchange", "perChange", "percentChange"]));
      if (!pc && ltp && pch != null) pc = ltp / (1 + pch / 100);
      const op0 = num(pick(x, ["open", "openPrice", "dayOpen"]));
      const op = op0 > 0 ? op0 : null;
      if (!sym || !(ltp > 0) || !(pc > 0) || /^NIFTY|^SECURITIES/.test(sym)) return;
      const o = oim[sym];
      stocks.push({
        sym, sec: st.ind[sym] || "Other", ltp, pc, op,
        chg: (ltp / pc - 1) * 100,
        fo: op ? (ltp / op - 1) * 100 : null,
        gap: op ? (op / pc - 1) * 100 : null,
        vol: num(pick(x, ["totalTradedVolume", "tradedQuantity", "volume", "totalTradedQty", "tradedVolume"])) || 0,
        fno: st.fo.has(sym) || (ixm[sym] || []).includes("F&O"),
        ix: (ixm[sym] || []).concat(st.fo.has(sym) && !(ixm[sym] || []).includes("F&O") ? ["F&O"] : []),
        m1: num(x.perChange30d), m12: num(x.perChange365d),
        oi: o ? Number(o.latestOI) : null,
        oic: o && o.avgInOI != null ? Number(o.avgInOI) : null,
      });
    });

    if (!stocks.length) {
      const why = log.map((l) => l.name + " " + l.status + (l.rows != null ? " rows " + l.rows : "")).join(", ");
      return new Response(JSON.stringify({ error: "No stock data (" + why + ")", log }), { status: 502, headers: CORS });
    }
    const res = new Response(JSON.stringify({ ts: new Date().toISOString(), oiOk: !!oi, stocks, indices }), { headers: { ...CORS, "Cache-Control": "public, max-age=20" } });
    ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  },
};
