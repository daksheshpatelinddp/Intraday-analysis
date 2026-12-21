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

function rvWin(c, step, ws, nPrev) {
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
  const done = [...tb.keys()].sort((a, b) => a - b).filter((td) => today * 86400 + td - IST + step <= rt);
  if (!done.length) return null;
  const last = done[done.length - 1], prev = days.slice(0, -1).slice(-nPrev);
  const avg = (fn) => {
    const xs = [];
    prev.forEach((d) => { const v = fn(bars.get(d)); if (v != null) xs.push(v); });
    return xs.length >= 3 ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  };
  const win = (k) => (m) => { let t = 0; for (let i = 0; i < k; i++) { const v = m.get(last - step * i); if (v == null) return null; t += v; } return t; };
  const r = {};
  ws.forEach((k) => { const f = win(k), v = f(tb), a = avg(f); r[k] = v != null && a > 0 ? v / a : null; });
  const tn = [...tb.keys()].filter((td) => td <= last).length;
  const cd = (m) => { let t = 0, n = 0; m.forEach((v, td) => { if (td <= last) { t += v; n++; } }); return n === tn ? t : null; };
  const ad = avg(cd), vd = cd(tb);
  return { r, rd: vd != null && ad > 0 ? vd / ad : null, nd: prev.length, bt: String(Math.floor(last / 3600)).padStart(2, "0") + ":" + String(Math.floor((last % 3600) / 60)).padStart(2, "0"), rb: today * 86400 + last - IST + step };
}

// ---- Trend and swing levels: Dow theory on ATR ZigZag swings --------------------------------------------------
// Each timeframe looks at its own ideal number of recent bars (WINS below).
// Step 1, clean the bars: an inside bar is left out; an engulfing bar removes the earlier bar(s) it covers.
// Step 2, ZigZag swings: a swing high or low only counts once price has reversed by ZZK x ATR (average true range of
//   the window) from it, so small wiggles are ignored and only the big swings your eye follows are kept.
//   The current, not yet reversed extreme counts as the latest swing.
// Step 3, Dow: Up = last swing high AND last swing low both higher than the ones before (price still above the last
//   swing low). Down = both lower (price still below the last swing high). Otherwise Side.
//   One clean leg with no pullback yet reads Up or Down; a range smaller than the reversal size reads Side.
const WINS = { d: 120, h4: 70, h1: 70, m15: 75, m5: 75 };
const ZZK = 2;

function swingsPA(t, h, l, c, win) {
  const n = t.length, K = [];
  for (let i = Math.max(0, n - win); i < n; i++) {
    if (h[i] == null || l[i] == null) continue;
    let skip = false;
    while (K.length) {
      const p = K[K.length - 1];
      if (h[i] <= h[p] && l[i] >= l[p]) { skip = true; break; }
      if (h[i] >= h[p] && l[i] <= l[p]) { K.pop(); continue; }
      break;
    }
    if (!skip) K.push(i);
  }
  if (K.length < 5) return { H: [], L: [], n: K.length, dir: 0 };
  let tr = 0;
  for (let j = 0; j < K.length; j++) {
    const i = K[j], pc = j && c && c[K[j - 1]] != null ? c[K[j - 1]] : null;
    tr += pc == null ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - pc), Math.abs(l[i] - pc));
  }
  const thr = ZZK * tr / K.length;
  const H = [], L = [];
  let dir = 0, hv = h[K[0]], hi = K[0], lv = l[K[0]], li = K[0];
  for (let j = 1; j < K.length; j++) {
    const i = K[j];
    if (dir === 0) {
      if (h[i] > hv) { hv = h[i]; hi = i; }
      if (l[i] < lv) { lv = l[i]; li = i; }
      if (hv - l[i] >= thr && hi !== i) { H.push([t[hi], hv]); dir = -1; lv = l[i]; li = i; }
      else if (h[i] - lv >= thr && li !== i) { L.push([t[li], lv]); dir = 1; hv = h[i]; hi = i; }
    } else if (dir === 1) {
      if (h[i] > hv) { hv = h[i]; hi = i; }
      else if (hv - l[i] >= thr) { H.push([t[hi], hv]); dir = -1; lv = l[i]; li = i; }
    } else {
      if (l[i] < lv) { lv = l[i]; li = i; }
      else if (h[i] - lv >= thr) { L.push([t[li], lv]); dir = 1; hv = h[i]; hi = i; }
    }
  }
  if (dir === 1) H.push([t[hi], hv]); else if (dir === -1) L.push([t[li], lv]);
  return { H, L, n: K.length, dir };
}

function dowRule(H, L, px, dir) {
  if (H.length >= 2 && L.length >= 2) {
    const h1 = H[H.length - 2][1], h2 = H[H.length - 1][1], l1 = L[L.length - 2][1], l2 = L[L.length - 1][1];
    if (h2 > h1 && l2 > l1 && px > l2) return "U";
    if (h2 < h1 && l2 < l1 && px < h2) return "D";
    return "S";
  }
  if (H.length + L.length === 2 && dir) return dir > 0 ? "U" : "D";   // one clean leg, no pullback yet
  return "S";
}

// b = { t, h, l, c } arrays, oldest first. Returns { t: "U" | "D" | "S", H, L } (t is null when there are too few bars).
function dowTrend(b, win) {
  const sw = swingsPA(b.t, b.h, b.l, b.c, win || WINS.m15), px = b.c.length ? b.c[b.c.length - 1] : null;
  let t = null;
  if (px != null && sw.n >= 5) t = dowRule(sw.H, sw.L, px, sw.dir);
  return { t, H: sw.H, L: sw.L };
}

function ruleTrend(b, win) {
  const r = dowTrend(b, win);
  return r.t ? { t: r.t } : null;
}

function trendLabel(t) {
  return t === "U" ? "Uptrend (higher highs, higher lows)" : t === "D" ? "Downtrend (lower highs, lower lows)" : t === "S" ? "Sideways or mixed" : "Not enough swings";
}

// Trading-session 5-minute bars grouped per day: [ts, slot, high, low, close]
function sessBars(c) {
  const ts = c.timestamp || [], q = ((c.indicators || {}).quote || [{}])[0] || {}, H = q.high || [], Lo = q.low || [], C = q.close || [];
  const days = new Map();
  for (let i = 0; i < ts.length; i++) {
    if (C[i] == null || H[i] == null || Lo[i] == null) continue;
    const tt = ts[i] + 19800, day = Math.floor(tt / 86400), tod = tt % 86400;
    if (tod < 33300 || tod >= 55800) continue;
    let a = days.get(day);
    if (!a) days.set(day, (a = []));
    a.push([ts[i], Math.floor((tod - 33300) / 300), H[i], Lo[i], C[i]]);
  }
  return [...days.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]);
}

// Join k 5-minute bars into one bar (k=1: 5m, 3: 15m, 12: 1H, 48: 4H). Short end-of-day stubs are dropped
// (keepStub=false) except today's live bar. 4H keeps its afternoon bar (13:15-15:30), so it passes keepStub=true.
function packBars(ds, k, keepStub) {
  const o = { t: [], h: [], l: [], c: [] }, full = Math.floor(75 / k);
  ds.forEach((d, di) => {
    const lastDay = di === ds.length - 1;
    let cur = null, g = -1;
    const flush = () => { if (cur && (lastDay || keepStub || g < full)) { o.t.push(cur.t); o.h.push(cur.h); o.l.push(cur.l); o.c.push(cur.c); } };
    d.forEach((x) => {
      const gg = Math.floor(x[1] / k);
      if (gg !== g) { flush(); g = gg; cur = { t: x[0], h: x[2], l: x[3], c: x[4] }; }
      else { if (x[2] > cur.h) cur.h = x[2]; if (x[3] < cur.l) cur.l = x[3]; cur.c = x[4]; }
    });
    flush();
  });
  return o;
}

// 1M/3M/6M/12M (21/63/126/252 daily bars): Dow's higher-high-and-higher-low test between the two halves of the
// period. Up = the second half made a higher high AND a higher low than the first half; Down = lower high AND lower
// low; otherwise Side. No swing points are needed, so a short window can never come back empty.
function longTrend(B, H) {
  const k = B.c.length - H;
  if (k < 0) return null;
  const h = B.h.slice(k), l = B.l.slice(k), m = H >> 1;
  const h1 = Math.max(...h.slice(0, m)), h2 = Math.max(...h.slice(m)), l1 = Math.min(...l.slice(0, m)), l2 = Math.min(...l.slice(m));
  return h2 > h1 && l2 > l1 ? "U" : h2 < h1 && l2 < l1 ? "D" : "S";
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
  // One Yahoo call per stock: 5-minute bars give the 1H/15m/5m trends and all the RVol windows.
  const c5 = await get("interval=5m&range=55d");
  const out = {};
  if (c5 && !c5.err) {
    const ts = c5.timestamp || [], q = ((c5.indicators || {}).quote || [{}])[0], cl = q.close || [], vo = q.volume || [];
    const lastT = ts.length ? ts[ts.length - 1] : 0, dayOf = (t) => Math.floor((t + 19800) / 86400), pts = [];
    let yv = 0;
    ts.forEach((t, i) => { if (dayOf(t) !== dayOf(lastT)) return; if (cl[i] != null) pts.push([t, cl[i]]); yv += vo[i] || 0; });
    if (pts.length >= 2) {
      const [lt, lp] = pts[pts.length - 1];
      const back = (min) => {
        const target = lt - min * 60;
        if (pts[0][0] > target + 30) return null;
        for (let i = pts.length - 1; i >= 0; i--) if (pts[i][0] <= target) return (lp / pts[i][1] - 1) * 100;
        return null;
      };
      Object.assign(out, { asof: lt, yv, h4: back(240), h1: back(60), m15: back(15), m5: back(5) });
    }
    const ds = sessBars(c5);
    const k5 = ruleTrend(packBars(ds.slice(-2), 1), WINS.m5), k15 = ruleTrend(packBars(ds.slice(-4), 3), WINS.m15), k60 = ruleTrend(packBars(ds.slice(-12), 12), WINS.h1), k240 = ruleTrend(packBars(ds.slice(-40), 48, true), WINS.h4);
    if (k5) out.t5 = k5.t;
    if (k15) out.t15 = k15.t;
    if (k60) out.t60 = k60.t;
    if (k240) out.t240 = k240.t;
    const w5 = rvWin(c5, 300, [1, 3, 6, 12], 20);
    if (w5) {
      Object.assign(out, { r5: w5.r[1], r15: w5.r[3], r30: w5.r[6], r60: w5.r[12], rd: w5.rd, nd: w5.nd, bt: w5.bt, rb: w5.rb });
      if (w5.r[1] == null) out.e5 = "no matching history (earlier sessions " + w5.nd + ", bar " + w5.bt + ")";
    } else out.e5 = "no completed 5-minute bar";
  } else if (c5) out.e5 = c5.err;
  return Object.keys(out).some((k) => k !== "e5") ? out : null;
}

async function yhist(sym) {
  try {
    const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(sym) + ".NS?interval=1d&range=2y", { headers: { "User-Agent": UA, "Accept": "application/json" } });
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
    // Daily trend (1D) and the 1M/3M/6M/12M trends, from raw daily bars.
    const q = (ind.quote || [{}])[0] || {}, hq = q.high || [], lq = q.low || [], cq = q.close || [], B = { t: [], h: [], l: [], c: [] };
    ts.forEach((t, i) => { if (hq[i] != null && lq[i] != null && cq[i] != null) { B.t.push(t); B.h.push(hq[i]); B.l.push(lq[i]); B.c.push(cq[i]); } });
    const td = ruleTrend(B, WINS.d);
    return {
      m1: back(1), m3: back(3), m6: back(6), m12: back(12),
      td: td ? td.t : null,
      l1: longTrend(B, 21), l3: longTrend(B, 63), l6: longTrend(B, 126), l12: longTrend(B, 252),
    };
  } catch (e) { return null; }
}

const dec = (t) => String(t).replace(/&nbsp;/g, " ").replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (m, n) => String.fromCharCode(+n)).replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const clean = (t) => dec(String(t).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

async function getFund(sym) {
  const r = await fetch("https://www.screener.in/company/" + encodeURIComponent(sym) + "/", { headers: { "User-Agent": UA, "Accept": "text/html" }, redirect: "follow" });
  if (!r.ok) throw new Error("Screener returned " + r.status + " for " + sym);
  const h = await r.text();
  const ul = (h.match(/<ul id="top-ratios">([\s\S]*?)<\/ul>/) || [])[1];
  if (!ul) throw new Error("Could not read the Screener page for " + sym);
  const ratios = [...ul.matchAll(/<li[^>]*>\s*<span class="name">([\s\S]*?)<\/span>([\s\S]*?)<\/li>/g)].map((m) => ({ n: clean(m[1]), v: clean(m[2]) }));
  const list = (cls) => { const b = (h.match(new RegExp('<div class="' + cls + '">([\\s\\S]*?)</div>')) || [])[1] || ""; return [...b.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => clean(m[1])).filter(Boolean).slice(0, 6); };
  const about = clean((h.match(/<div class="sub show-more-box about"[^>]*>([\s\S]*?)<\/div>/) || [])[1] || "").slice(0, 700);
  const qs = (h.match(/<section id="quarters"[\s\S]*?<table[^>]*>([\s\S]*?)<\/table>/) || [])[1] || "";
  const cells = (row) => [...row.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((x) => clean(x[1]).replace(/\s*\+$/, ""));
  const heads = cells((qs.match(/<thead>([\s\S]*?)<\/thead>/) || [])[1] || "");
  const rows = [...((qs.match(/<tbody>([\s\S]*?)<\/tbody>/) || [])[1] || "").matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => cells(m[1])).filter((x) => x.length > 1);
  const keep = (x) => [x[0]].concat(x.slice(1).slice(-6));
  return { name: clean((h.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || ""), ratios, about, pros: list("pros"), cons: list("cons"), quarters: rows.length ? { heads: keep(heads.length ? heads : [""].concat(rows[0].slice(1))), rows: rows.map(keep) } : null, url: r.url };
}

function parseRss(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 20).map((m) => {
    const g = (tag) => { const x = m[1].match(new RegExp("<" + tag + "[^>]*>([\\s\\S]*?)</" + tag + ">")); return x ? dec(x[1]).trim() : ""; };
    const src = g("source") || g("News:Source");
    let t = g("title"), l = g("link");
    if (src && t.endsWith(" - " + src)) t = t.slice(0, -(src.length + 3));
    const u = l.match(/[?&]url=([^&]+)/);
    if (/bing\.com\/news\/apiclick/.test(l) && u) { try { l = decodeURIComponent(u[1]); } catch (_) {} }
    return { t: clean(t), l, d: g("pubDate"), s: clean(src) };
  }).filter((x) => x.t && x.l);
}

async function getNews(sym, name) {
  const gq = (name ? '"' + name + '" OR ' + sym : sym + " NSE stock") + " when:14d";
  const bq = (name ? name + " " + sym : sym + " NSE") + " share";
  const sources = [
    ["Google News", "https://news.google.com/rss/search?q=" + encodeURIComponent(gq) + "&hl=en-IN&gl=IN&ceid=IN:en"],
    ["Bing News", "https://www.bing.com/news/search?q=" + encodeURIComponent(bq) + "&format=rss&mkt=en-IN"],
    ["Yahoo Finance", "https://feeds.finance.yahoo.com/rss/2.0/headline?s=" + encodeURIComponent(sym) + ".NS&region=IN&lang=en-IN"],
  ];
  const why = [];
  for (const [n, u] of sources) {
    try {
      const r = await fetch(u, { headers: { "User-Agent": UA, "Accept": "application/rss+xml,text/xml,*/*", "Accept-Language": "en-IN,en;q=0.9" } });
      if (!r.ok) { why.push(n + " " + r.status); continue; }
      const items = parseRss(await r.text());
      if (items.length) return { items, from: n };
      why.push(n + " no items");
    } catch (e) { why.push(n + " " + String(e.message || e)); }
  }
  throw new Error("No news source answered (" + why.join(", ") + ")");
}

async function ychart(sym, q) {
  try {
    const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(sym) + ".NS?" + q, { headers: { "User-Agent": UA, "Accept": "application/json" } });
    if (!r.ok) return null;
    const c = ((await r.json()).chart || {}).result;
    return c && c[0] ? c[0] : null;
  } catch (e) { return null; }
}

async function getLevels(sym) {
  const [d, h, m] = await Promise.all([ychart(sym, "interval=1d&range=1y"), ychart(sym, "interval=60m&range=1mo"), ychart(sym, "interval=15m&range=10d")]);
  const pack = (c, win) => {
    if (!c) return null;
    const ts = c.timestamp || [], q = ((c.indicators || {}).quote || [{}])[0] || {}, hi = q.high || [], lo = q.low || [], cl = q.close || [];
    const b = { t: [], h: [], l: [], c: [] };
    ts.forEach((t, i) => { if (hi[i] != null && lo[i] != null && cl[i] != null) { b.t.push(t); b.h.push(hi[i]); b.l.push(lo[i]); b.c.push(cl[i]); } });
    const r = dowTrend(b, win);
    return { trend: trendLabel(r.t), hs: r.H.slice(-8), ls: r.L.slice(-8) };
  };
  const out = { d: pack(d, WINS.d), h: pack(h, WINS.h1), m15: pack(m, WINS.m15), pd: null, w52: null };
  if (!out.d && !out.h && !out.m15) throw new Error("Yahoo returned no price history for " + sym);
  if (d) {
    const ts = d.timestamp || [], q = ((d.indicators || {}).quote || [{}])[0], hi = q.high || [], lo = q.low || [], cl = q.close || [];
    const idx = ts.map((t, i) => i).filter((i) => hi[i] != null && lo[i] != null);
    if (idx.length > 2) {
      const day = (t) => Math.floor((t + 19800) / 86400), li = idx[idx.length - 1], pi = day(ts[li]) === day(Date.now() / 1000) ? idx[idx.length - 2] : li;
      out.pd = { h: hi[pi], l: lo[pi], c: cl[pi] };
      out.w52 = { h: Math.max(...idx.map((i) => hi[i])), l: Math.min(...idx.map((i) => lo[i])) };
    }
  }
  return out;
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
    if (p === "/api/fund") {
      const sym = (url.searchParams.get("symbol") || "").trim();
      if (!sym) return new Response(JSON.stringify({ error: "symbol missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 21600, () => getFund(sym));
    }
    if (p === "/api/news") {
      const sym = (url.searchParams.get("symbol") || "").trim(), name = (url.searchParams.get("name") || "").trim();
      if (!sym) return new Response(JSON.stringify({ error: "symbol missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 600, async () => { const n = await getNews(sym, name); return { news: n.items, from: n.from }; });
    }
    if (p === "/api/levels") {
      const sym = (url.searchParams.get("symbol") || "").trim();
      if (!sym) return new Response(JSON.stringify({ error: "symbol missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 300, () => getLevels(sym));
    }
    if (p === "/api/all") return serve(req, ctx, 60, () => buildAll([]));
    return new Response(JSON.stringify({ ok: true, use: ["/api/market", "/api/index?name=NIFTY BANK", "/api/all"], debug: "/api/market?debug=1" }), { headers: CORS });
  },
};
