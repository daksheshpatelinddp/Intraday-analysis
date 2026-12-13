// Cloudflare Worker: live NSE data for the website.
// Routes: /api/market (index lists + indices), /api/index?name=NIFTY BANK, /api/all (every NSE stock), ?debug=1 on /api/market
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const CORS = { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" };
const MW = "/api/NextApi/apiClient/marketWatchApi?functionName=getIndicesData&symbol=";
const LISTS = [["NIFTY 50", "Nifty 50"], ["NIFTY NEXT 50", "Nifty Next 50"], ["NIFTY 100", "Nifty 100"], ["NIFTY 500", "Nifty 500"], ["NIFTY MIDCAP 150", "Midcap 150"], ["NIFTY SMALLCAP 250", "Smallcap 250"], ["NIFTY MICROCAP 250", "Microcap 250"], ["NIFTY TOTAL MARKET", "Total Market"], ["SECURITIES IN F&O", "F&O"]];
const SYMKEYS = ["symbol", "cmSymbol", "symbolName", "identifier"];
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
    if (rows[0]) e.sample = JSON.stringify(rows[0]).slice(0, 300);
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
  [a, c].forEach((txt) => {
    const A = csv(txt);
    if (A.length) {
      const hi = A[0].findIndex((x) => /industry/i.test(x)), hs = A[0].findIndex((x) => /^symbol/i.test(x));
      A.slice(1).forEach((r) => { if (r[hs] && !ind[r[hs]]) ind[r[hs]] = r[hi]; });
    }
  });
  const B = csv(b);
  if (B.length) { const hs = B[0].findIndex((x) => /^symbol/i.test(x)); B.slice(1).forEach((r) => { if (r[hs]) fo.add(r[hs]); }); }
  if (Object.keys(ind).length) { STATIC = { ind, fo }; STATIC_T = Date.now(); }
  return { ind, fo };
}

const oiMap = (oi) => { const m = {}; if (oi && oi.data) oi.data.forEach((x) => (m[x.symbol] = x)); return m; };

function mapRows(rows, st, oim, ixm) {
  const out = [];
  rows.forEach((x) => {
    const sym = pick(x, SYMKEYS);
    const ltp = num(pick(x, ["lastPrice", "ltp", "lastTradedPrice", "last", "price"]));
    let pc = num(pick(x, ["previousClose", "prevClose", "pClose", "previousClosePrice", "prevClosePrice"]));
    const pch = num(pick(x, ["pChange", "pchange", "perChange", "percentChange"]));
    if (!pc && ltp && pch != null) pc = ltp / (1 + pch / 100);
    const op0 = num(pick(x, ["open", "openPrice", "dayOpen"])), op = op0 > 0 ? op0 : null;
    if (!sym || x.priority === 1 || !(ltp > 0) || !(pc > 0) || /^NIFTY|^SECURITIES|^INDIA VIX/.test(sym)) return;
    const o = oim[sym], ixs = (ixm[sym] || []).slice();
    const isFo = st.fo.has(sym) || ixs.includes("F&O");
    if (isFo && !ixs.includes("F&O")) ixs.push("F&O");
    out.push({
      sym, sec: st.ind[sym] || "Other", ltp, pc, op,
      chg: (ltp / pc - 1) * 100,
      fo: op ? (ltp / op - 1) * 100 : null,
      gap: op ? (op / pc - 1) * 100 : null,
      vol: num(pick(x, ["totalTradedVolume", "tradedQuantity", "volume", "totalTradedQty", "tradedVolume"])) || 0,
      fno: isFo, ix: ixs,
      m1: num(x.perChange30d), m12: num(x.perChange365d),
      oi: o ? Number(o.latestOI) : null,
      oic: o && o.avgInOI != null ? Number(o.avgInOI) : null,
    });
  });
  return out;
}

async function getLive(ck, log) {
  const [st, oi] = await Promise.all([getStatic(log), nse("/api/live-analysis-oi-spurts-underlyings", ck, log, "OI")]);
  const [ai, ...lj] = await Promise.all([
    nse("/api/allIndices", ck, log, "All indices"),
    ...LISTS.map(([n]) => nse(MW + encodeURIComponent(n), ck, log, n)),
  ]);
  const seen = new Set(), rows = [], ixm = {};
  lj.forEach((j, i) => findRows(j).forEach((x) => {
    const s = pick(x, SYMKEYS);
    if (!s) return;
    (ixm[s] = ixm[s] || []).push(LISTS[i][1]);
    if (!seen.has(s)) { seen.add(s); rows.push(x); }
  }));
  const stocks = mapRows(rows, st, oiMap(oi), ixm);
  const indices = [];
  findRows(ai).forEach((x) => {
    const n = x.index || x.indexSymbol, ltp = num(x.last), pc = num(x.previousClose), op = num(x.open);
    const adv = num(x.advances), dec = num(x.declines), unc = num(x.unchanged), vix = /VIX/i.test(n || "");
    if (!n || !(ltp > 0)) return;
    if (!vix && !((adv || 0) + (dec || 0) + (unc || 0) > 0)) return;
    const chg = num(x.percentChange) != null ? num(x.percentChange) : pc ? (ltp / pc - 1) * 100 : null;
    indices.push({ n, ltp, chg, fo: op > 0 ? (ltp / op - 1) * 100 : null, adv, dec, vix });
  });
  return { stocks, indices, oiOk: !!oi, st };
}

async function getBhav(log) {
  for (let i = 0; i < 8; i++) {
    const d = new Date(Date.now() + 5.5 * 3600e3 - i * 864e5), wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const ds = String(d.getUTCDate()).padStart(2, "0") + String(d.getUTCMonth() + 1).padStart(2, "0") + d.getUTCFullYear();
    try {
      const r = await fetch("https://nsearchives.nseindia.com/products/content/sec_bhavdata_full_" + ds + ".csv", { headers: { "User-Agent": UA, "Accept": "*/*" } });
      log.push({ name: "Bhavcopy " + ds, status: r.status });
      if (r.ok) return csv(await r.text());
    } catch (e) { log.push({ name: "Bhavcopy " + ds, status: "error", head: String(e.message || e) }); }
  }
  return null;
}

function rvols(c) {
  const ts = c.timestamp || [], vo = ((c.indicators || {}).quote || [{}])[0].volume || [], IST = 19800, bars = new Map();
  ts.forEach((t, i) => {
    if (vo[i] == null) return;
    const day = Math.floor((t + IST) / 86400), tod = (t + IST) % 86400;
    if (tod < 33300 || tod >= 55800) return;
    if (!bars.has(day)) bars.set(day, new Map());
    bars.get(day).set(tod, vo[i]);
  });
  const days = [...bars.keys()].sort((a, b) => a - b);
  if (!days.length) return null;
  const today = days[days.length - 1], tb = bars.get(today);
  const rt = (c.meta && c.meta.regularMarketTime) || ts[ts.length - 1];
  const done = [...tb.keys()].sort((a, b) => a - b).filter((td) => today * 86400 + td - IST + 300 <= rt);
  if (!done.length) return null;
  const last = done[done.length - 1], prev = days.slice(0, -1).slice(-20);
  const avg = (fn) => {
    const xs = [];
    prev.forEach((d) => { const v = fn(bars.get(d)); if (v != null) xs.push(v); });
    return xs.length >= 3 ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const w = (m) => { const a = m.get(last - 600), b = m.get(last - 300), z = m.get(last); return a != null && b != null && z != null ? a + b + z : null; };
  const tn = [...tb.keys()].filter((td) => td <= last).length;
  const cd = (m) => { let t = 0, n = 0; m.forEach((v, td) => { if (td <= last) { t += v; n++; } }); return n === tn ? t : null; };
  const ad = avg(cd), vd = cd(tb);
  const a5 = avg((m) => (m.get(last) != null ? m.get(last) : null)), v15 = w(tb), a15 = avg(w);
  return { r5: a5 > 0 ? tb.get(last) / a5 : null, r15: v15 != null && a15 > 0 ? v15 / a15 : null, rd: vd != null && ad > 0 ? vd / ad : null, nd: prev.length, bt: String(Math.floor(last / 3600)).padStart(2, "0") + ":" + String(Math.floor((last % 3600) / 60)).padStart(2, "0"), rb: today * 86400 + last - IST + 300 };
}

async function yahoo(sym) {
  const base = "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(sym) + ".NS?";
  const get = async (q) => {
    try {
      const r = await fetch(base + q, { headers: { "User-Agent": UA, "Accept": "application/json" } });
      if (!r.ok) {
        let m = String(r.status);
        try { const e = ((await r.json()).chart || {}).error; if (e && e.description) m += " " + e.description; } catch (_) {}
        return { err: m };
      }
      const c = ((await r.json()).chart || {}).result;
      return c && c[0] ? c[0] : { err: "no data" };
    } catch (e) { return { err: String(e.message || e) }; }
  };
  const [c1, c5] = await Promise.all([get("interval=1m&range=1d"), get("interval=5m&range=55d")]);
  const out = {};
  if (c1 && !c1.err) {
    const ts = c1.timestamp || [], q = ((c1.indicators || {}).quote || [{}])[0], cl = q.close || [], vo = q.volume || [], pts = [];
    let yv = 0;
    ts.forEach((t, i) => { if (cl[i] != null) pts.push([t, cl[i]]); yv += vo[i] || 0; });
    if (pts.length >= 2) {
      const [lt, lp] = pts[pts.length - 1];
      const back = (min) => {
        const target = lt - min * 60;
        if (pts[0][0] > target + 30) return null;
        for (let i = pts.length - 1; i >= 0; i--) if (pts[i][0] <= target) return (lp / pts[i][1] - 1) * 100;
        return null;
      };
      Object.assign(out, { asof: lt, yv, h3: back(180), h1: back(60), m15: back(15), m5: back(5), m3: back(3), m1: back(1) });
    }
  }
  if (c5 && !c5.err) { const rv = rvols(c5); if (rv) { Object.assign(out, rv); if (rv.r5 == null) out.e5 = "no matching history (earlier sessions " + rv.nd + ", bar " + rv.bt + ")"; } else out.e5 = "no completed 5-minute bar"; }
  else if (c5) out.e5 = c5.err;
  return Object.keys(out).some((k) => k !== "e5") ? out : null;
}

async function yhist(sym) {
  try {
    const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(sym) + ".NS?interval=1d&range=1y", { headers: { "User-Agent": UA, "Accept": "application/json" } });
    if (!r.ok) return null;
    const c = ((await r.json()).chart || {}).result;
    if (!c || !c[0]) return null;
    const ts = c[0].timestamp || [], ind = c[0].indicators || {};
    const adj = ((ind.adjclose || [{}])[0] || {}).adjclose || ((ind.quote || [{}])[0] || {}).close || [], pts = [];
    ts.forEach((t, i) => { if (adj[i] != null) pts.push([t, adj[i]]); });
    if (pts.length < 20) return null;
    const [lt, lp] = pts[pts.length - 1];
    const back = (m) => {
      const d = new Date(lt * 1000); d.setUTCMonth(d.getUTCMonth() - m);
      const tt = d.getTime() / 1000;
      if (pts[0][0] > tt + 5 * 86400) return null;
      let p = pts[0];
      for (let i = pts.length - 1; i >= 0; i--) if (pts[i][0] <= tt) { p = pts[i]; break; }
      return (lp / p[1] - 1) * 100;
    };
    return { m1: back(1), m3: back(3), m6: back(6), m12: back(12) };
  } catch (e) { return null; }
}

async function buildAll(log) {
  const ck = await getCookies();
  const live = await getLive(ck, log);
  const stocks = live.stocks.slice(), have = new Set(stocks.map((s) => s.sym));
  const B = await getBhav(log);
  let eodDate = "";
  if (B && B.length > 1) {
    const H = B[0].map((x) => x.toUpperCase()), I = (n) => H.indexOf(n);
    eodDate = B[1][I("DATE1")] || "";
    B.slice(1).forEach((r) => {
      const sym = r[I("SYMBOL")], ser = r[I("SERIES")];
      if (!sym || have.has(sym) || (ser !== "EQ" && ser !== "BE")) return;
      const pc = num(r[I("PREV_CLOSE")]), ltp = num(r[I("CLOSE_PRICE")]) || num(r[I("LAST_PRICE")]), o = num(r[I("OPEN_PRICE")]), op = o > 0 ? o : null;
      if (!(pc > 0) || !(ltp > 0)) return;
      stocks.push({
        sym, sec: live.st.ind[sym] || "Other", ltp, pc, op,
        chg: (ltp / pc - 1) * 100, fo: op ? (ltp / op - 1) * 100 : null, gap: op ? (op / pc - 1) * 100 : null,
        vol: num(r[I("TTL_TRD_QNTY")]) || 0, fno: live.st.fo.has(sym), ix: [], m1: null, m12: null, oi: null, oic: null, eod: true,
      });
    });
  }
  if (!stocks.length) throw new Error("No stock data from NSE");
  return { ts: new Date().toISOString(), eodDate, stocks };
}

async function serve(req, ctx, ttl, build) {
  const cache = caches.default, key = new Request(req.url);
  const hit = await cache.match(key);
  if (hit) return hit;
  try {
    const res = new Response(JSON.stringify(await build()), { headers: { ...CORS, "Cache-Control": "public, max-age=" + ttl } });
    ctx.waitUntil(cache.put(key, res.clone()));
    return res;
  } catch (e) {
    return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 502, headers: CORS });
  }
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "OPTIONS") return new Response(null, { headers: { ...CORS, "Access-Control-Allow-Methods": "GET" } });
    const url = new URL(req.url), p = url.pathname;
    if (p === "/api/market") {
      if (url.searchParams.get("debug")) {
        const log = [];
        await getLive(await getCookies(), log);
        return new Response(JSON.stringify(log, null, 1), { headers: CORS });
      }
      return serve(req, ctx, 20, async () => {
        const log = [], live = await getLive(await getCookies(), log);
        if (!live.stocks.length) throw new Error("No stock data (" + log.map((l) => l.name + " " + l.status + (l.rows != null ? " rows " + l.rows : "")).join(", ") + ")");
        return { ts: new Date().toISOString(), oiOk: live.oiOk, stocks: live.stocks, indices: live.indices };
      });
    }
    if (p === "/api/index") {
      const name = url.searchParams.get("name");
      if (!name) return new Response(JSON.stringify({ error: "name missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 20, async () => {
        const log = [], ck = await getCookies();
        const [st, oi] = await Promise.all([getStatic(log), nse("/api/live-analysis-oi-spurts-underlyings", ck, log, "OI")]);
        const j = await nse(MW + encodeURIComponent(name), ck, log, name);
        let stocks = mapRows(findRows(j), st, oiMap(oi), {});
        if (!stocks.length) {
          const slug = name.toLowerCase().replace(/^nifty\s*/, "").replace(/[^a-z0-9]/g, "");
          try {
            const r = await fetch("https://nsearchives.nseindia.com/content/indices/ind_nifty" + slug + "list.csv", { headers: { "User-Agent": UA, "Accept": "*/*" } });
            log.push({ name: "Constituent file", status: r.status });
            if (r.ok) {
              const C = csv(await r.text()), hs = C.length ? C[0].findIndex((x) => /^symbol/i.test(x)) : -1;
              const want = new Set(hs >= 0 ? C.slice(1).map((x) => x[hs]).filter(Boolean) : []);
              if (want.size) stocks = (await getLive(ck, log)).stocks.filter((x) => want.has(x.sym));
            }
          } catch (e) { log.push({ name: "Constituent file", status: "error", head: String(e.message || e) }); }
        }
        if (!stocks.length) throw new Error("No stocks found for " + name + " (" + log.map((l) => l.name + " " + l.status).join(", ") + ")");
        return { ts: new Date().toISOString(), name, stocks };
      });
    }
    if (p === "/api/intraday") {
      const syms = (url.searchParams.get("symbols") || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 20);
      if (!syms.length) return new Response(JSON.stringify({ error: "symbols missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 45, async () => {
        const data = {};
        await Promise.all(syms.map(async (s) => { data[s] = await yahoo(s); }));
        if (!Object.values(data).some(Boolean)) throw new Error("Yahoo returned no data (blocked or market data unavailable)");
        return { ts: new Date().toISOString(), data };
      });
    }
    if (p === "/api/history") {
      const syms = (url.searchParams.get("symbols") || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 40);
      if (!syms.length) return new Response(JSON.stringify({ error: "symbols missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 3600, async () => {
        const data = {};
        await Promise.all(syms.map(async (x) => { data[x] = await yhist(x); }));
        if (!Object.values(data).some(Boolean)) throw new Error("Yahoo returned no history (blocked or unavailable)");
        return { ts: new Date().toISOString(), data };
      });
    }
    if (p === "/api/all") return serve(req, ctx, 60, () => buildAll([]));
    return new Response(JSON.stringify({ ok: true, use: ["/api/market", "/api/index?name=NIFTY BANK", "/api/all"], debug: "/api/market?debug=1" }), { headers: CORS });
  },
};
