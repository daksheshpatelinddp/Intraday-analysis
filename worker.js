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
    if (!vix && !SECRE.test(n) && !((adv || 0) + (dec || 0) + (unc || 0) > 0)) return;
    const chg = num(x.percentChange) != null ? num(x.percentChange) : pc ? (ltp / pc - 1) * 100 : null;
    indices.push({ n, ltp, chg, fo: op > 0 ? (ltp / op - 1) * 100 : null, adv, dec, unc, vix, key: x.key || "" });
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
  const bs = Math.floor((last - 33300) / 14400) * 14400 + 33300; // current 4-hour candle (9:15 or 13:15) up to now, vs the same stretch on earlier days
  const f4 = (m) => { let t = 0; for (let td = bs; td <= last; td += step) { const v = m.get(td); if (v == null) return null; t += v; } return t; }, v4 = f4(tb), a4 = avg(f4);
  return { r, r4: v4 != null && a4 > 0 ? v4 / a4 : null, rd: vd != null && ad > 0 ? vd / ad : null, nd: prev.length, bt: String(Math.floor(last / 3600)).padStart(2, "0") + ":" + String(Math.floor((last % 3600) / 60)).padStart(2, "0"), rb: today * 86400 + last - IST + step };
}

// ===== Trend = Dow swings (higher highs + higher lows, or lower highs + lower lows) of the 10 SMA line, and price on the right side of it =====
const sma = (a, n) => a.map((_, i) => (i < n - 1 ? null : a.slice(i - n + 1, i + 1).reduce((t, v) => t + v, 0) / n));
function resample(ts, cl, mins) {
  const out = []; let key = null;
  ts.forEach((t, i) => {
    if (cl[i] == null) return;
    const s = t + 19800, k = Math.floor(s / 86400) * 1000 + Math.floor(((s % 86400) - 33300) / (mins * 60));
    if (k === key) out[out.length - 1] = cl[i]; else { out.push(cl[i]); key = k; }
  });
  return out;
}
function cfgOf(url) { // trend settings from the pages: SMA length (0 = off), direction look-back, OR/AND, candles used for the Dow structure
  const g = (k) => url.searchParams.get(k), num = (k, d, lo, hi) => { const v = parseInt(g(k), 10); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  return { len: num("len", 20, 0, 200), k: num("k", 3, 1, 20), mode: g("mode") === "and" ? "and" : "or", win: g("win") === "10" ? 10 : 20 };
}
// Dow structure drawn on candles: inside bars are ignored, an engulfing candle replaces the previous one, then the polyline of lows/highs is read for HH+HL or LH+LL.
function dwTrend(cs) {
  const P = [];
  for (const c of cs) {
    let skip = false;
    while (P.length) {
      const a = P[P.length - 1];
      if (c.h <= a.h && c.l >= a.l) { skip = true; break; }
      if (c.h > a.h && c.l < a.l) { P.pop(); continue; }
      break;
    }
    if (!skip) P.push(c);
  }
  if (P.length < 2) return 0;
  const pts = [{ k: "L", v: P[0].l }];
  for (let i = 1; i < P.length; i++) pts.push(P[i].h > P[i - 1].h ? { k: "H", v: P[i].h } : { k: "L", v: P[i].l });
  const H = [], L = [];
  pts.forEach((p, i) => { const nx = pts[i + 1]; if (p.k === "H" && (!nx || nx.k === "L")) H.push(p.v); if (p.k === "L" && (!nx || nx.k === "H")) L.push(p.v); });
  const h = H.slice(-2), l = L.slice(-2);
  if (h.length === 2 && l.length === 2) return h[1] > h[0] && l[1] > l[0] ? 1 : h[1] < h[0] && l[1] < l[0] ? -1 : 0;
  let ups = 0; for (let i = 1; i < P.length; i++) if (P[i].h > P[i - 1].h) ups++;
  return ups === P.length - 1 ? 1 : ups === 0 ? -1 : 0;
}
// cs = FINISHED candles {h,l,c}, oldest first. Structure from the last `win` candles; SMA direction from all candles.
function candleTrend(cs, cfg, win) {
  if (!cs || cs.length < 3) return null;
  const st = dwTrend(cs.slice(-(win || cfg.win))), n = cfg.len, k = cfg.k;
  if (!(n > 0)) return st;
  const cl = cs.map((x) => x.c), av = (a) => a.reduce((p, q) => p + q, 0) / a.length, have = cl.length >= n + k;
  const sm = have ? av(cl.slice(-n)) : null, sp = have ? av(cl.slice(cl.length - n - k, cl.length - k)) : null, ris = have && sm > sp, fal = have && sm < sp;
  if (cfg.mode === "and") return st > 0 && ris ? 1 : st < 0 && fal ? -1 : 0;
  if (st !== 0) return st; // OR: the candle structure decides when it has a direction, otherwise the SMA direction does
  return ris ? 1 : fal ? -1 : 0;
}
const barsOf = (c) => { const ts = c.timestamp || [], q = ((c.indicators || {}).quote || [{}])[0], out = []; ts.forEach((t, i) => { if (q.close && q.close[i] != null && q.high[i] != null && q.low[i] != null) out.push({ t, o: q.open && q.open[i] != null ? q.open[i] : q.close[i], h: q.high[i], l: q.low[i], c: q.close[i] }); }); return out; };
const dayClose = (t) => Math.floor((t + 19800) / 86400) * 86400 - 19800 + 55800;
const mkC = (bars, secs) => bars.map((b) => ({ o: b.o, h: b.h, l: b.l, c: b.c, e: Math.min(b.t + secs, dayClose(b.t)) }));
function streakOf(cs, intraday) { // consecutive green (+) or red (-) candles ending at the last finished candle
  if (!cs.length) return null;
  const dayOf = (x) => Math.floor((x.e - 1 + 19800) / 86400), last = cs[cs.length - 1], arr = intraday ? cs.filter((x) => dayOf(x) === dayOf(last)) : cs;
  let n = 0, dir = 0;
  for (let i = arr.length - 1; i >= 0; i--) { const d = arr[i].c > arr[i].o ? 1 : arr[i].c < arr[i].o ? -1 : 0; if (!d) break; if (!dir) dir = d; if (d !== dir) break; n++; }
  return dir * n;
}
const finC = (cs) => { const now = Date.now() / 1000; return cs.filter((x) => x.e <= now); };
function aggC(bars, mins) { // 1m/5m/15m bars -> candles of `mins` minutes aligned to the 9:15 open
  const out = []; let key = null;
  bars.forEach((b) => {
    const s = b.t + 19800, dy = Math.floor(s / 86400), bk = Math.floor(((s % 86400) - 33300) / (mins * 60)), k = dy * 1000 + bk;
    if (k === key) { const o = out[out.length - 1]; o.h = Math.max(o.h, b.h); o.l = Math.min(o.l, b.l); o.c = b.c; }
    else { out.push({ o: b.o, h: b.h, l: b.l, c: b.c, e: Math.min(dy * 86400 - 19800 + 33300 + bk * mins * 60 + mins * 60, dayClose(b.t)) }); key = k; }
  });
  return out;
}
function maTrend(cl, win, cfg) {
  const { type, len, px: pxRule } = cfg || { type: "sma", len: 10, px: true };
  const c = (cl || []).filter((x) => x != null);
  if (c.length < len + 20) return null;
  const m = (type === "ema" ? ema(c, len) : sma(c, len)).slice(len - 1), seg = win ? m.slice(-win) : m;
  if (seg.length < 8) return null;
  const { H, L } = swings(seg, seg, seg.map((_, i) => i), 2), h = H.slice(-2).map((x) => x[1]), l = L.slice(-2).map((x) => x[1]);
  let t;
  if (h.length === 2 && l.length === 2) t = h[1] > h[0] && l[1] > l[0] ? 1 : h[1] < h[0] && l[1] < l[0] ? -1 : 0;
  else { const r = (seg[seg.length - 1] / seg[0] - 1) * 100, dead = win ? 0.5 : 0.05; t = r > dead ? 1 : r < -dead ? -1 : 0; } // no pullbacks on the average: judge by its slope
  if (!pxRule) return t;
  const px = c[c.length - 1], ma = seg[seg.length - 1];
  return t === 1 && px > ma ? 1 : t === -1 && px < ma ? -1 : 0; // price must be above the average for up, below for down
}
async function yahoo(sym, cfg) {
  const ct = (cs, win) => candleTrend(finC(cs), cfg, win);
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
  // One Yahoo call per stock: 5-minute bars give the 3H/1H/15m/5m trends and all the RVol windows.
  const [c5, c1] = await Promise.all([get("interval=5m&range=55d"), get("interval=1m&range=5d")]);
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
      Object.assign(out, { asof: lt, yv, h3: back(180), h1: back(60), m15: back(15), m5: back(5) });
    }
    const b5 = barsOf(c5);
    out.t5 = ct(aggC(b5, 5)); out.t15 = ct(aggC(b5, 15)); out.s15 = streakOf(finC(aggC(b5, 15)), true); out.t60 = ct(aggC(b5, 60)); out.t240 = ct(aggC(b5, 240));
    const tb = todayBars(c5);
    if (tb.length >= 3 && (tb[0].t + 19800) % 86400 === 33300 && tb[2].t + 300 <= Date.now() / 1000) { out.orbH = Math.max(...tb.slice(0, 3).map((x) => x.h)); out.orbL = Math.min(...tb.slice(0, 3).map((x) => x.l)); }
    const w5 = rvWin(c5, 300, [1, 3, 6, 12], 20);
    if (w5) {
      Object.assign(out, { r5: w5.r[1], r15: w5.r[3], r30: w5.r[6], r60: w5.r[12], r4: w5.r4, rd: w5.rd, nd: w5.nd, bt: w5.bt, rb: w5.rb });
      if (w5.r[1] == null) out.e5 = "no matching history (earlier sessions " + w5.nd + ", bar " + w5.bt + ")";
    } else out.e5 = "no completed 5-minute bar";
  } else if (c5) out.e5 = c5.err;
  if (c1 && !c1.err) { const b1 = barsOf(c1); out.t1 = ct(aggC(b1, 1)); out.t3 = ct(aggC(b1, 3)); const w1 = rvWin(c1, 60, [1, 3], 20); if (w1) { out.r1 = w1.r[1]; out.r3 = w1.r[3]; } }
  return Object.keys(out).some((k) => k !== "e5") ? out : null;
}

async function yhist(sym, cfg) {
  const ct = (cs, win) => candleTrend(finC(cs), cfg, win);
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
    const dcs = mkC(barsOf(c[0]), 86400);
    return { m1: back(1), m3: back(3), m6: back(6), m12: back(12), td: ct(dcs), sd: streakOf(finC(dcs), false), tm1: ct(dcs, 21), tm3: ct(dcs, 63), tm6: ct(dcs, 126), tm12: ct(dcs, 252) };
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
    const r = await fetch("https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(sym) + (sym[0] === "^" ? "" : ".NS") + "?" + q, { headers: { "User-Agent": UA, "Accept": "application/json" } });
    if (!r.ok) return null;
    const c = ((await r.json()).chart || {}).result;
    return c && c[0] ? c[0] : null;
  } catch (e) { return null; }
}

function swings(hi, lo, ts, N) {
  const H = [], L = [];
  for (let i = N; i < ts.length - N; i++) {
    let ph = hi[i] != null, pl = lo[i] != null;
    for (let k = 1; k <= N && (ph || pl); k++) {
      if (hi[i - k] == null || hi[i + k] == null || hi[i] <= hi[i - k] || hi[i] < hi[i + k]) ph = false;
      if (lo[i - k] == null || lo[i + k] == null || lo[i] >= lo[i - k] || lo[i] > lo[i + k]) pl = false;
    }
    if (ph) H.push([ts[i], hi[i]]);
    if (pl) L.push([ts[i], lo[i]]);
  }
  return { H, L };
}

function trendOf(H, L) {
  const h = H.slice(-3).map((x) => x[1]), l = L.slice(-3).map((x) => x[1]);
  if (h.length < 2 || l.length < 2) return "Not enough swings";
  const up = (a) => a.every((v, i) => i === 0 || v > a[i - 1]), dn = (a) => a.every((v, i) => i === 0 || v < a[i - 1]);
  if (up(h) && up(l)) return "Uptrend (higher highs, higher lows)";
  if (dn(h) && dn(l)) return "Downtrend (lower highs, lower lows)";
  return "Sideways or mixed";
}

async function getLevels(sym) {
  const [d, h, m, m5] = await Promise.all([ychart(sym, "interval=1d&range=1y"), ychart(sym, "interval=60m&range=1mo"), ychart(sym, "interval=15m&range=10d"), ychart(sym, "interval=5m&range=5d")]);
  const now = Date.now() / 1000;
  const fin = (t, secs) => Math.min(t + secs, Math.floor((t + 19800) / 86400) * 86400 - 19800 + 55800) <= now; // candle has finished (never later than the 15:30 close)
  const pack = (c, secs) => {
    if (!c) return null;
    let ts = c.timestamp || [], q = ((c.indicators || {}).quote || [{}])[0], hi = q.high || [], lo = q.low || [], n = ts.length;
    if (n && !fin(ts[n - 1], secs)) n--; // drop the candle that is still forming
    ts = ts.slice(0, n); hi = hi.slice(0, n); lo = lo.slice(0, n);
    const { H, L } = swings(hi, lo, ts, 3);
    return { trend: trendOf(H, L), hs: H.slice(-8), ls: L.slice(-8), upto: n ? Math.min(ts[n - 1] + secs, Math.floor((ts[n - 1] + 19800) / 86400) * 86400 - 19800 + 55800) : null };
  };
  const out = { d: pack(d, 86400), h: pack(h, 3600), m15: pack(m, 900), m5: pack(m5, 300), pd: null, w52: null };
  if (!out.d && !out.h && !out.m15 && !out.m5) throw new Error("Yahoo returned no price history for " + sym);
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

const SECRE = /^NIFTY (PSU BANK|REALTY|CONSUMER DURABLES|FMCG|COMMODITIES|INFRASTRUCTURE|HEALTHCARE|(INDIA )?CONSUMPTION|SERVICES? SECTOR|METAL|PRIVATE BANK|AUTO|PHARMA|ENERGY|IT|OIL|PSE|MEDIA|(INDIA )?DEFENCE)/i;
// ===== Our strategy scan =====
const ema = (a, n) => { const k = 2 / (n + 1); let e = null; return a.map((v) => (e = e == null ? v : v * k + e * (1 - k))); };
function todayBars(c) {
  const ts = c.timestamp || [], q = ((c.indicators || {}).quote || [{}])[0], day = (t) => Math.floor((t + 19800) / 86400), out = [];
  if (!ts.length || day(ts[ts.length - 1]) !== day(Date.now() / 1000)) return out;
  ts.forEach((t, i) => { if (day(t) === day(ts[ts.length - 1]) && q.close[i] != null && q.high[i] != null) out.push({ t, h: q.high[i], l: q.low[i], c: q.close[i] }); });
  return out;
}
function orbSignal(b, dir, nOrb) {
  if (b.length < nOrb + 2 || (b[0].t + 19800) % 86400 !== 33300) return null;
  const orb = b.slice(0, nOrb), H = Math.max(...orb.map((x) => x.h)), L = Math.min(...orb.map((x) => x.l));
  let sig = null;
  for (let i = nOrb; i < b.length - 1; i++) {
    const A = b[i], B = b[i + 1];
    if (dir > 0 && A.c > H && B.h > A.h) sig = { entry: A.h, sl: B.l, t: B.t, a: A.t };
    if (dir < 0 && A.c < L && B.l < A.l) sig = { entry: A.l, sl: B.h, t: B.t, a: A.t };
  }
  return { orbH: H, orbL: L, sig };
}
function rvAt(c, t) { // volume of the 15-minute candle starting at t vs the average of the same candle on up to 20 earlier days
  const ts = c.timestamp || [], v = ((c.indicators || {}).quote || [{}])[0].volume || [], day = (x) => Math.floor((x + 19800) / 86400), tod = (x) => (x + 19800) % 86400;
  let cur = null; const prev = [];
  ts.forEach((x, i) => { if (v[i] == null) return; if (x === t) cur = v[i]; else if (tod(x) === tod(t) && day(x) < day(t)) prev.push([day(x), v[i]]); });
  prev.sort((p, q) => q[0] - p[0]);
  const a = prev.slice(0, 20).map((x) => x[1]);
  return cur != null && a.length >= 3 ? cur / (a.reduce((s, x) => s + x, 0) / a.length) : null;
}
async function dow(sym, c15, cfg) {
  const [d, h] = await Promise.all([ychart(sym, "interval=1d&range=1y"), ychart(sym, "interval=60m&range=1mo")]);
  const pack = (c, secs) => {
    if (!c) return null;
    const ts = c.timestamp || [], q = ((c.indicators || {}).quote || [{}])[0], { H, L } = swings(q.high || [], q.low || [], ts, 3);
    return { t: candleTrend(finC(mkC(barsOf(c), secs)), cfg), H: H.slice(-8), L: L.slice(-8) };
  };
  return { d: pack(d, 86400), h: pack(h, 3600), m: pack(c15, 900) };
}
function targets(dir, entry, sl, dw) {
  const risk = Math.abs(entry - sl), lv = [];
  [dw.d, dw.h, dw.m].forEach((p) => { if (p) (dir > 0 ? p.H : p.L).forEach((x) => { if (dir > 0 ? x[1] > entry : x[1] < entry) lv.push(x[1]); }); });
  lv.sort((a, b) => (dir > 0 ? a - b : b - a));
  const u = []; lv.forEach((x) => { if (!u.length || Math.abs(x - u[u.length - 1]) / entry > 0.003) u.push(x); });
  const rr = (x) => (risk > 0 ? Math.abs(x - entry) / risk : null);
  if (u.length) return { src: "Dow levels", t: u.slice(0, 3).map((x) => ({ p: x, rr: rr(x) })) };
  return { src: "Risk:reward", t: [1, 2, 3].map((r) => ({ p: entry + dir * risk * r, rr: r })) };
}
async function checkOne(sym, dir, cfg) {
  const c = await ychart(sym, "interval=15m&range=55d");
  if (!c) return { err: "no Yahoo data" };
  const o = orbSignal(todayBars(c), dir, 1), w = rvWin(c, 900, [1], 20); // strategy runs on 15-minute candles; opening range = first 15-minute candle
  const rv = o && o.sig ? rvAt(c, o.sig.a) : w ? w.r[1] : null, out = { rv, rd: w ? w.rd : null, orbH: o && o.orbH, orbL: o && o.orbL, sig: o && o.sig };
  if (o && o.sig && rv != null && rv >= 2) {
    const dw = await dow(sym, c, cfg);
    out.tf = { m15: dw.m && dw.m.t, h1: dw.h && dw.h.t, h4: candleTrend(finC(aggC(barsOf(c), 240)), cfg), d1: dw.d && dw.d.t };
    out.trendOk = [dw.m, dw.h, dw.d].every((p) => p && p.t === dir) && out.tf.h4 === dir;
    out.tg = targets(dir, o.sig.entry, o.sig.sl, dw);
  }
  return out;
}
async function buildStrategy(log) {
  const live = await getLive(await getCookies(), log), S = live.stocks;
  const SEC20 = [["PSU Bank",/^NIFTY PSU BANK$/i],["Realty",/^NIFTY REALTY$/i],["Cons. Durables",/^NIFTY CONSUMER DURABLES$/i],["FMCG",/^NIFTY FMCG$/i],["Commodities",/^NIFTY COMMODITIES$/i],["Infra",/^NIFTY INFRASTRUCTURE$/i],["Healthcare",/^NIFTY HEALTHCARE( INDEX)?$/i],["Consumption",/^NIFTY (INDIA )?CONSUMPTION$/i],["Services",/^NIFTY SERVICES? SECTOR$/i],["Metal",/^NIFTY METAL$/i],["Private Bank",/^NIFTY PRIVATE BANK$/i],["Auto",/^NIFTY AUTO$/i],["Pharma",/^NIFTY PHARMA$/i],["Energy",/^NIFTY ENERGY$/i],["IT",/^NIFTY IT$/i],["Oil & Gas",/^NIFTY OIL (&|AND) GAS$/i],["PSE",/^NIFTY PSE$/i],["Media",/^NIFTY MEDIA$/i],["Defence",/^NIFTY (INDIA )?DEFENCE$/i]];
  const miss = [], list = [];
  SEC20.forEach(([lbl, re]) => { const f = live.indices.find((i) => !i.vix && re.test(i.n)); if (f) list.push({ ...f, lbl }); else miss.push(lbl); });
  const secs = list.map((i) => ({ n: i.n, lbl: i.lbl, chg: i.chg, fo: i.fo, adv: i.adv, dec: i.dec })).sort((a, b) => (b.fo || 0) - (a.fo || 0));
  const bull = secs.filter((x) => x.fo > 0).length, bear = secs.filter((x) => x.fo < 0).length, call = bull >= 10 ? 1 : bear >= 10 ? -1 : 0;
  const pick = (d, n) => S.filter((s) => s.fo != null && s.chg * d > 0 && s.fo * d > 0 && s.vol >= 200000).sort((a, b) => Math.abs(b.fo) - Math.abs(a.fo)).slice(0, n).map((s) => ({ dir: d, sym: s.sym, sec: s.sec, ltp: s.ltp, chg: s.chg, fo: s.fo, vol: s.vol }));
  const cands = [...pick(1, 12), ...pick(-1, 12)]; // always both sides; sector count is sentiment only
  return { ts: new Date().toISOString(), call, bull, bear, n: secs.length, miss, secs, cands, names: live.indices.map((i) => i.n) };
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
        let isym = "";
        if (!stocks.length) { // NSE sometimes wants its short symbol (e.g. NIFTY PVT BANK) instead of the display name
          try {
            const row = findRows(await nse("/api/allIndices", ck, log, "Index names")).find((x) => String(x.index || "").toUpperCase() === name.toUpperCase());
            isym = row ? String(row.indexSymbol || "") : "";
            if (isym && isym.toUpperCase() !== name.toUpperCase()) stocks = mapRows(findRows(await nse(MW + encodeURIComponent(isym), ck, log, isym)), st, oiMap(oi), {});
          } catch (e) { log.push({ name: "Short symbol", status: "error", head: String(e.message || e) }); }
        }
        if (!stocks.length) { // last resort: NSE constituent file, trying the name patterns NSE uses
          const sl = (s) => String(s).toLowerCase().replace(/^nifty\s*/, "").replace(/[^a-z0-9]/g, ""), n0 = sl(name);
          const cand = [...new Set([n0, n0.replace(/(index|sector)$/, ""), n0.replace(/^india/, ""), n0.replace(/^india/, "").replace(/(index|sector)$/, ""), isym ? sl(isym) : "", n0.replace("private", "pvt"), n0.replace("infrastructure", "infra"), n0.replace("services", "serv")].filter(Boolean))].slice(0, 8);
          for (const slug of cand) {
            try {
              const r = await fetch("https://nsearchives.nseindia.com/content/indices/ind_nifty" + slug + "list.csv", { headers: { "User-Agent": UA, "Accept": "*/*" } });
              log.push({ name: "Constituent file " + slug, status: r.status });
              if (!r.ok) continue;
              const C = csv(await r.text()), hs = C.length ? C[0].findIndex((x) => /^symbol/i.test(x)) : -1;
              const want = new Set(hs >= 0 ? C.slice(1).map((x) => x[hs]).filter(Boolean) : []);
              if (want.size) { stocks = (await getLive(ck, log)).stocks.filter((x) => want.has(x.sym)); if (stocks.length) break; }
            } catch (e) { log.push({ name: "Constituent file " + slug, status: "error", head: String(e.message || e) }); }
          }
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
        await Promise.all(syms.map(async (s) => { data[s] = await yahoo(s, cfgOf(url)); }));
        if (!Object.values(data).some(Boolean)) throw new Error("Yahoo returned no data (blocked or market data unavailable)");
        return { ts: new Date().toISOString(), data };
      });
    }
    if (p === "/api/history") {
      const syms = (url.searchParams.get("symbols") || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 40);
      if (!syms.length) return new Response(JSON.stringify({ error: "symbols missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 3600, async () => {
        const data = {};
        await Promise.all(syms.map(async (x) => { data[x] = await yhist(x, cfgOf(url)); }));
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
      return serve(req, ctx, 60, () => getLevels(sym));
    }
    if (p === "/api/bars") {
      const sym = (url.searchParams.get("symbol") || "").toUpperCase().replace(/[^A-Z0-9&_^-]/g, ""), iv = ["1m", "5m", "15m", "1d"].includes(url.searchParams.get("iv")) ? url.searchParams.get("iv") : "15m", RNG = { "1m": "interval=1m&range=5d", "5m": "interval=5m&range=60d", "15m": "interval=15m&range=60d", "1d": "interval=1d&range=2y" }, TTL = { "1m": 60, "5m": 120, "15m": 300, "1d": 900 };
      if (!sym) return new Response(JSON.stringify({ error: "symbol missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, TTL[iv], async () => {
        const c = await ychart(sym, RNG[iv]);
        if (!c) throw new Error("No Yahoo data for " + sym);
        const q = ((c.indicators || {}).quote || [{}])[0];
        return { sym, iv, t: c.timestamp || [], o: q.open || [], h: q.high || [], l: q.low || [], c: q.close || [], v: q.volume || [] };
      });
    }
    if (p === "/api/strategy") return serve(req, ctx, 20, () => buildStrategy([]));
    if (p === "/api/strategy/check") {
      const syms = (url.searchParams.get("symbols") || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 8), dir = url.searchParams.get("dir") === "-1" ? -1 : 1;
      if (!syms.length) return new Response(JSON.stringify({ error: "symbols missing" }), { status: 400, headers: CORS });
      return serve(req, ctx, 45, async () => { const data = {}; await Promise.all(syms.map(async (x) => { data[x] = await checkOne(x, dir, cfgOf(url)); })); return { ts: new Date().toISOString(), data }; });
    }
    if (p === "/api/all") return serve(req, ctx, 60, () => buildAll([]));
    return new Response(JSON.stringify({ ok: true, use: ["/api/market", "/api/index?name=NIFTY BANK", "/api/all"], debug: "/api/market?debug=1" }), { headers: CORS });
  },
};
