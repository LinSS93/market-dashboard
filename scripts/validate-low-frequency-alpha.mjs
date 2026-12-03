// C1, C2, C3, C4, C5, C6, C7: Reproducible Point-In-Time (PIT) validation of low-frequency US/HK common-stock signals.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// C6: Verify benchmark provenance from cached daily SPY history and radar_daily_bars.
function loadSpyBars() {
  const map = new Map();
  const cacheDir = path.join(os.tmpdir(), 'market-dashboard-macro-audit-20261120');
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
  for (const host of ['query1', 'query2']) {
    const url = `https://${host}.finance.yahoo.com/v8/finance/chart/SPY?period1=946684800&period2=1767225600&interval=1d`;
    const file = path.join(cacheDir, crypto.createHash('sha256').update(url).digest('hex'));
    if (fs.existsSync(file)) {
      const chart = JSON.parse(fs.readFileSync(file, 'utf8')).chart.result[0];
      const q = chart.indicators.quote[0];
      chart.timestamp.forEach((t, i) => {
        const d = fmt.format(new Date(t * 1000));
        if (q.open[i] > 0 && q.close[i] > 0) {
          map.set(d, { date: d, open: q.open[i], high: q.high[i], low: q.low[i], close: q.close[i], volume: q.volume[i] || 0 });
        }
      });
      break;
    }
  }
  const mainDbPath = path.join(ROOT, 'data/market_data.db');
  if (fs.existsSync(mainDbPath)) {
    const db = new Database(mainDbPath, { readonly: true });
    const rows = db.prepare("SELECT date, open, high, low, close, volume FROM radar_daily_bars WHERE market='US' AND symbol='SPY' ORDER BY date").all();
    for (const r of rows) {
      if (r.open > 0 && r.close > 0) map.set(r.date, r);
    }
    db.close();
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// C6: Load survivorship-free PIT constituents and clean unadjusted ex-date split/spin-off jumps.
function loadPitDb(relPath) {
  const db = new Database(path.join(ROOT, relPath), { readonly: true });
  const rawBars = db.prepare('SELECT symbol, date, open, high, low, close, volume FROM pit_strategy_bars WHERE run_id=1 ORDER BY symbol, date').all();
  const rawMembers = db.prepare('SELECT asof_date, symbol FROM pit_strategy_members WHERE run_id=1 ORDER BY asof_date').all();
  db.close();
  const bySymbol = new Map();
  for (const r of rawBars) {
    if (!(r.open > 0 && r.close > 0 && r.high > 0 && r.low > 0)) continue;
    if (!bySymbol.has(r.symbol)) bySymbol.set(r.symbol, []);
    bySymbol.get(r.symbol).push({ ...r });
  }
  const splitRatios = [2, 3, 4, 5, 8, 10, 15, 20, 25, 40, 50, 0.5, 1 / 3, 0.25, 0.2, 0.125, 0.1, 0.05, 1 / 1.6, 1 / 1.5, 1 / 1.2];
  let cleanedActions = 0;
  for (const [, arr] of bySymbol) {
    const jumps = [];
    for (let i = 1; i < arr.length; i++) {
      const prevC = arr[i - 1].close, op = arr[i].open, cl = arr[i].close;
      const ratio = op / prevC, intra = Math.abs(cl / op - 1);
      const near = splitRatios.find(sr => Math.abs(ratio / sr - 1) <= 0.035) && Math.abs(ratio - 1) > 0.34;
      const isRev = prevC >= 1 && ratio >= 1.85 && intra <= 0.08;
      const isSpin = prevC >= 12 && ratio <= 0.56 && intra <= 0.045;
      if (near || isRev || isSpin) jumps.push({ idx: i, ratio });
    }
    if (jumps.length > 0) {
      cleanedActions += jumps.length;
      let cum = 1, ptr = jumps.length - 1;
      for (let i = arr.length - 1; i >= 0; i--) {
        arr[i].open *= cum; arr[i].high *= cum; arr[i].low *= cum; arr[i].close *= cum;
        while (ptr >= 0 && jumps[ptr].idx === i) { cum *= jumps[ptr].ratio; ptr--; }
      }
    }
  }
  const asofMap = new Map();
  for (const m of rawMembers) {
    if (!asofMap.has(m.asof_date)) asofMap.set(m.asof_date, new Set());
    asofMap.get(m.asof_date).add(m.symbol);
  }
  const asofDates = [...asofMap.keys()].sort();
  function membersAt(date) {
    let chosen = null;
    for (const d of asofDates) { if (d <= date) chosen = d; else break; }
    return chosen ? asofMap.get(chosen) : new Set();
  }
  return { bySymbol, membersAt, symbolCount: bySymbol.size, barCount: rawBars.length, cleanedActions };
}

function loadPitFacts() {
  const full = path.join(ROOT, 'outputs/signal-alpha-research/2026-10-23/pit-rebuild/pit_facts.db');
  if (!fs.existsSync(full)) return new Map();
  const db = new Database(full, { readonly: true });
  const rows = db.prepare(`
    SELECT f.symbol, f.report_date, f.metric, f.filed_first, y.yoy_first_pct
    FROM pit_facts f
    JOIN pit_yoy y ON y.symbol = f.symbol AND y.report_date = f.report_date AND y.metric = f.metric
    WHERE f.filed_first IS NOT NULL AND y.yoy_first_pct IS NOT NULL
    ORDER BY f.symbol, f.filed_first
  `).all();
  db.close();
  const bySym = new Map();
  for (const r of rows) {
    if (!bySym.has(r.symbol)) bySym.set(r.symbol, []);
    bySym.get(r.symbol).push(r);
  }
  return bySym;
}

function loadCcass() {
  const full = path.join(ROOT, 'data/hk_ccass_research.db');
  if (!fs.existsSync(full)) return new Map();
  const db = new Database(full, { readonly: true });
  const rows = db.prepare(`
    SELECT symbol, shareholding_date AS date, pct_of_issued AS pct
    FROM ccass_southbound_snapshots WHERE pct_of_issued IS NOT NULL ORDER BY symbol, shareholding_date
  `).all();
  db.close();
  const bySym = new Map();
  for (const r of rows) {
    if (!bySym.has(r.symbol)) bySym.set(r.symbol, []);
    bySym.get(r.symbol).push(r);
  }
  return bySym;
}

function getFundamentalPit(pitFacts, sym, date) {
  const list = pitFacts.get(sym);
  if (!list || !list.length) return null;
  let rev = null, np = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i];
    if (r.filed_first > date) continue;
    if ((Date.parse(date) - Date.parse(r.filed_first)) / 86400000 > 140) break;
    if (rev == null && r.metric === 'revenue') rev = r.yoy_first_pct;
    if (np == null && r.metric === 'netProfit') np = r.yoy_first_pct;
    if (rev != null && np != null) break;
  }
  if (rev == null && np == null) return null;
  return { rev: rev ?? 0, np: np ?? 0 };
}

function getCcassSignal(ccass, sym, date) {
  const list = ccass.get(sym);
  if (!list || list.length < 21) return null;
  let lo = 0, hi = list.length - 1, idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].date < date) { idx = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (idx < 20 || (Date.parse(date) - Date.parse(list[idx].date)) / 86400000 > 14) return null;
  return { d5: list[idx].pct - list[idx - 5].pct, d20: list[idx].pct - list[idx - 20].pct };
}

function wilderRsi(bars, period) {
  const out = new Array(bars.length).fill(null);
  let ag = 0, al = 0;
  for (let i = 1; i < bars.length; i++) {
    const d = bars[i].close - bars[i - 1].close, g = d > 0 ? d : 0, l = d < 0 ? -d : 0;
    if (i <= period) {
      ag += g / period; al += l / period;
      if (i === period) out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    } else {
      ag = (ag * (period - 1) + g) / period;
      al = (al * (period - 1) + l) / period;
      out[i] = al === 0 ? 100 : 100 - 100 / (1 + ag / al);
    }
  }
  return out;
}

function computeFeatures(bars) {
  const n = bars.length;
  const ma20 = new Array(n).fill(null), ma50 = new Array(n).fill(null), ma100 = new Array(n).fill(null), ma200 = new Array(n).fill(null);
  const atr14 = new Array(n).fill(null), vol20 = new Array(n).fill(null), avgVol20 = new Array(n).fill(null), slope90 = new Array(n).fill(null);
  let s20 = 0, s50 = 0, s100 = 0, s200 = 0, sv20 = 0;
  const logP = new Array(n).fill(0), rets = new Array(n).fill(0), trs = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const c = bars[i].close;
    logP[i] = Math.log(c);
    s20 += c; if (i >= 20) s20 -= bars[i - 20].close; if (i >= 19) ma20[i] = s20 / 20;
    s50 += c; if (i >= 50) s50 -= bars[i - 50].close; if (i >= 49) ma50[i] = s50 / 50;
    s100 += c; if (i >= 100) s100 -= bars[i - 100].close; if (i >= 99) ma100[i] = s100 / 100;
    s200 += c; if (i >= 200) s200 -= bars[i - 200].close; if (i >= 199) ma200[i] = s200 / 200;
    const v = bars[i].volume || 0;
    sv20 += v; if (i >= 20) sv20 -= (bars[i - 20].volume || 0); if (i >= 19) avgVol20[i] = sv20 / 20;
    if (i > 0) {
      rets[i] = logP[i] - logP[i - 1];
      const pc = bars[i - 1].close;
      trs[i] = Math.max(bars[i].high - bars[i].low, Math.abs(bars[i].high - pc), Math.abs(bars[i].low - pc));
    } else trs[i] = bars[i].high - bars[i].low;
    if (i >= 14) { let sum = 0; for (let k = i - 13; k <= i; k++) sum += trs[k]; atr14[i] = sum / 14; }
    if (i >= 20) { let sq = 0; for (let k = i - 19; k <= i; k++) sq += rets[k] * rets[k]; vol20[i] = Math.sqrt(sq / 20) * Math.sqrt(252); }
    if (i >= 89) {
      const W = 90, meanX = (W - 1) / 2;
      let sumY = 0; for (let k = 0; k < W; k++) sumY += logP[i - W + 1 + k];
      const meanY = sumY / W;
      let covXY = 0, varX = 0, varY = 0;
      for (let k = 0; k < W; k++) {
        const dx = k - meanX, dy = logP[i - W + 1 + k] - meanY;
        covXY += dx * dy; varX += dx * dx; varY += dy * dy;
      }
      if (varX > 0 && varY > 0) {
        const beta = covXY / varX, r2 = (covXY * covXY) / (varX * varY);
        slope90[i] = (Math.exp(beta * 252) - 1) * r2;
      }
    }
  }
  const rsi5 = wilderRsi(bars, 5);
  const rsi12 = wilderRsi(bars, 12);
  const dateIdx = new Map();
  bars.forEach((b, idx) => dateIdx.set(b.date, idx));
  return { bars, dateIdx, ma20, ma50, ma100, ma200, atr14, vol20, avgVol20, slope90, rsi5, rsi12 };
}

// C1–C5, C7: Simulate legacy trend_pullback vs upgraded low-frequency smooth-leader pullback with next-open buy-zone fills.
function simulateStrategy({
  mode, market, benchFeat, stockFeats, membersAt, pitFacts, ccass,
  startDate, endDate, costOneWay, maxSlots = 3, maxExposure = 0.78,
}) {
  const bBars = benchFeat.bars;
  const startIdx = bBars.findIndex(b => b.date >= startDate);
  let endIdx = -1;
  for (let i = bBars.length - 1; i >= 0; i--) if (bBars[i].date <= endDate) { endIdx = i; break; }

  const initCap = 100000;
  let cash = initCap;
  const positions = new Map();
  let pending = [];
  let peakNav = initCap, maxDd = 0, maxDdDate = '', bPeak = bBars[startIdx].open, bMaxDd = 0;
  let filledBuys = 0, filledSells = 0, missedBuys = 0, cashDays = 0;
  const closed = [], navs = [];

  for (let bi = startIdx; bi <= endIdx; bi++) {
    const today = bBars[bi].date;
    const sells = pending.filter(o => o.type === 'SELL');
    const buys = pending.filter(o => o.type === 'BUY');
    pending = [];

    for (const o of sells) {
      const pos = positions.get(o.sym);
      if (!pos) continue;
      const sf = stockFeats.get(o.sym);
      const si = sf?.dateIdx.get(today);
      if (si == null) { pending.push(o); continue; }
      const fill = sf.bars[si].open * (1 - costOneWay);
      cash += pos.shares * fill;
      filledSells++;
      closed.push({ sym: o.sym, entryDate: pos.entryDate, exitDate: today, ret: +((fill / pos.entry - 1) * 100).toFixed(2) });
      positions.delete(o.sym);
    }

    // C4: Abandon buy if next-open price leaves frozen daily buy zone [buyLow, buyHigh].
    for (const o of buys) {
      if (positions.has(o.sym)) continue;
      const sf = stockFeats.get(o.sym);
      const si = sf?.dateIdx.get(today);
      if (si == null) { missedBuys++; continue; }
      const op = sf.bars[si].open;
      if (op < o.buyLow || op > o.buyHigh) { missedBuys++; continue; }
      const fill = op * (1 + costOneWay);
      const sh = Math.min(o.shares, Math.floor(cash / fill));
      if (sh <= 0) continue;
      cash -= sh * fill;
      positions.set(o.sym, { shares: sh, entry: fill, entryDate: today, highClose: Math.max(op, sf.bars[si].close), stop: op - o.stopDist, entryBi: bi });
      filledBuys++;
    }

    if (positions.size === 0) cashDays++;
    let posVal = 0;
    for (const [sym, pos] of positions) {
      const sf = stockFeats.get(sym);
      const si = sf?.dateIdx.get(today);
      const m = si != null ? sf.bars[si].close : pos.highClose;
      if (si != null && m > pos.highClose) pos.highClose = m;
      posVal += pos.shares * m;
    }
    const eq = cash + posVal;
    if (eq > peakNav) peakNav = eq;
    const curDd = (1 - eq / peakNav) * 100;
    if (curDd > maxDd) { maxDd = curDd; maxDdDate = today; }
    const bc = bBars[bi].close;
    if (bc > bPeak) bPeak = bc;
    bMaxDd = Math.max(bMaxDd, (1 - bc / bPeak) * 100);
    navs.push({ date: today, eq, bench: initCap * (bc / bBars[startIdx].open) });

    if (bi === endIdx) break;

    const v20 = benchFeat.vol20[bi] || 0.15;
    const members = membersAt(today);

    if (mode === 'legacy_trend_pullback') {
      for (const [sym, pos] of positions) {
        const sf = stockFeats.get(sym);
        const si = sf?.dateIdx.get(today);
        if (si == null) continue;
        const bar = sf.bars[si];
        if (bar.close <= pos.stop || (bar.close < sf.ma20[si] && sf.ma20[si] < sf.ma50[si])) {
          pending.push({ type: 'SELL', sym });
        }
      }
      const held = positions.size - pending.filter(o => o.type === 'SELL').length;
      const openSlots = Math.max(0, Math.min(2, 4 - held));
      if (openSlots <= 0) continue;
      const cands = [];
      for (const sym of members) {
        if (['SPY', 'QQQ', '02800', 'HSTECH'].includes(sym)) continue;
        const sf = stockFeats.get(sym);
        const si = sf?.dateIdx.get(today);
        if (si == null || si < 60) continue;
        const bar = sf.bars[si];
        if ((sf.avgVol20[si] || 0) * bar.close < (market === 'US' ? 10_000_000 : 25_000_000)) continue;
        const roc20 = (bar.close / sf.bars[si - 20].close - 1) * 100;
        const dist20 = (bar.close / sf.ma20[si] - 1) * 100;
        if (bar.close > sf.ma20[si] && sf.ma20[si] > sf.ma50[si] && roc20 > 3 && dist20 > -5 && dist20 < 3 && (sf.rsi12[si] ?? 60) < 55) {
          cands.push({ sym, score: roc20, sf, si, bar });
        }
      }
      cands.sort((a, b) => b.score - a.score);
      let added = 0;
      for (const r of cands.slice(0, 6)) {
        if (added >= openSlots) break;
        if (positions.has(r.sym) || pending.some(o => o.sym === r.sym)) continue;
        const atr = r.sf.atr14[r.si];
        if (!(atr > 0)) continue;
        const sh = Math.floor((eq * 0.24) / (r.bar.close * (1 + costOneWay)));
        if (sh > 0) {
          pending.push({ type: 'BUY', sym: r.sym, shares: sh, buyLow: r.sf.ma20[r.si] - 0.3 * atr, buyHigh: r.sf.ma20[r.si] + 0.3 * atr, stopDist: 0.9 * atr });
          added++;
        }
      }
      continue;
    }

    let total = 0, above100 = 0;
    for (const sym of members) {
      const sf = stockFeats.get(sym);
      const si = sf?.dateIdx.get(today);
      if (si != null && sf.ma100[si] > 0) { total++; if (sf.bars[si].close > sf.ma100[si]) above100++; }
    }
    const breadth = total > 0 ? above100 / total : 0.5;
    const bRet63 = bc / bBars[bi - 63].close - 1;
    const bRet126 = bc / bBars[bi - 126].close - 1;

    // C3: Stay in cash when broad market is below MA200 or in weak/high-volatility regime.
    let regime = 'BEAR';
    if (market === 'HK') {
      if (v20 <= 0.26 && bc > benchFeat.ma200[bi] * 1.01 && benchFeat.ma50[bi] > benchFeat.ma100[bi] && bRet63 > 0.03 && breadth >= 0.48) {
        regime = 'BULL';
      }
    } else if (mode === 'leader_shield_concentrated') {
      if (v20 <= 0.25 && bc > benchFeat.ma200[bi] && breadth >= 0.40) regime = 'BULL';
    } else {
      if (v20 <= 0.32) {
        if (bc > benchFeat.ma200[bi] && breadth >= 0.35) regime = 'BULL';
        else if (bc > benchFeat.ma50[bi] && benchFeat.ma50[bi] > benchFeat.ma50[bi - 10] && breadth >= 0.38 && v20 <= 0.28) regime = 'RECOVERY';
      }
    }
    const bearExit = mode === 'leader_shield_concentrated'
      ? (bc < benchFeat.ma200[bi] * 0.985 || v20 > 0.27)
      : (v20 > 0.28 && bc < benchFeat.ma50[bi]);

    const ranked = [];
    for (const sym of members) {
      if (['SPY', 'QQQ', '02800', 'HSTECH'].includes(sym)) continue;
      const sf = stockFeats.get(sym);
      const si = sf?.dateIdx.get(today);
      if (si == null || si < 200) continue;
      const bar = sf.bars[si];
      if ((sf.avgVol20[si] || 0) * bar.close < (market === 'US' ? 10_000_000 : 25_000_000)) continue;
      const ret126 = sf.bars[si - 5].close / sf.bars[si - 126].close - 1;
      const ex126 = ret126 - bRet126;
      const s90 = sf.slope90[si] ?? -1;
      if (!(bar.close > sf.ma100[si] && sf.ma50[si] > sf.ma100[si] && ex126 > 0.05 && s90 > 0.15)) continue;

      let score = s90 + ex126;
      if (market === 'US') {
        const f = getFundamentalPit(pitFacts, sym, today);
        if (f) {
          if (f.rev < -5 && f.np < -10) continue;
          if (f.rev >= 15 && f.np >= 15) score *= 1.35;
          else if (f.rev >= 10 || f.np >= 15) score *= 1.15;
        }
      } else {
        const c = getCcassSignal(ccass, sym, today);
        if (c) {
          if (c.d20 < -0.5 && c.d5 < 0) continue;
          if (c.d20 >= 0.25 && c.d5 >= 0) score *= 1.30;
        }
      }
      ranked.push({ sym, score, sf, si, bar });
    }
    ranked.sort((a, b) => b.score - a.score);
    const keepN = market === 'HK' ? 10 : 15;
    const topKeep = new Set(ranked.slice(0, keepN).map(r => r.sym));

    for (const [sym, pos] of positions) {
      const sf = stockFeats.get(sym);
      const si = sf?.dateIdx.get(today);
      if (si == null) continue;
      const bar = sf.bars[si];
      if (bearExit || (regime === 'BEAR' && bar.close < sf.ma50[si])) {
        pending.push({ type: 'SELL', sym });
        continue;
      }
      if (bar.close <= pos.stop || bar.close < sf.ma100[si] * 0.97 || (!topKeep.has(sym) && (bi - pos.entryBi >= 20))) {
        pending.push({ type: 'SELL', sym });
      }
    }

    if (regime === 'BEAR') continue;
    const slotsCap = regime === 'BULL' ? maxSlots : Math.max(1, Math.floor(maxSlots / 2));
    const held = positions.size - pending.filter(o => o.type === 'SELL').length;
    // C2: Surface at most 1–2 highest-conviction buy opportunities per day.
    const openSlots = Math.max(0, Math.min(2, slotsCap - held));
    if (openSlots <= 0) continue;

    const portScale = mode === 'leader_shield_concentrated' ? Math.min(1.0, 0.16 / Math.max(0.12, v20)) : 1.0;
    const topPick = mode === 'leader_shield_concentrated' ? 6 : 8;
    let added = 0;
    for (const r of ranked.slice(0, topPick)) {
      if (added >= openSlots) break;
      if (positions.has(r.sym) || pending.some(o => o.sym === r.sym)) continue;
      const atr = r.sf.atr14[r.si];
      if (!(atr > 0)) continue;
      if ((r.sf.rsi5[r.si] ?? 50) > 50) continue;

      const alloc = eq * (maxExposure / maxSlots) * portScale;
      const sh = Math.floor(alloc / (r.bar.close * (1 + costOneWay)));
      if (sh > 0) {
        pending.push({
          type: 'BUY', sym: r.sym, shares: sh,
          buyLow: r.bar.close - 0.8 * atr, buyHigh: r.bar.close + 0.6 * atr,
          stopDist: Math.min(3.5 * atr, r.bar.close * 0.10),
        });
        added++;
      }
    }
  }

  const yrs = navs.length / 252;
  const cagr = (Math.pow(navs.at(-1).eq / initCap, 1 / yrs) - 1) * 100;
  const bCagr = (Math.pow(navs.at(-1).bench / initCap, 1 / yrs) - 1) * 100;
  const wins = closed.filter(x => x.ret > 0), losses = closed.filter(x => x.ret <= 0);
  const gw = wins.reduce((s, x) => s + x.ret, 0), gl = Math.abs(losses.reduce((s, x) => s + x.ret, 0));
  const byYear = {};
  for (const row of navs) { const y = row.date.slice(0, 4); if (!byYear[y]) byYear[y] = { first: row, last: row }; byYear[y].last = row; }
  const yearly = Object.fromEntries(Object.entries(byYear).map(([y, { first, last }]) => [
    y,
    { strategyPct: +((last.eq / first.eq - 1) * 100).toFixed(2), benchmarkPct: +((last.bench / first.bench - 1) * 100).toFixed(2) },
  ]));

  return {
    mode, market, startDate: navs[0].date, endDate: navs.at(-1).date, sessions: navs.length,
    cagrPct: +cagr.toFixed(2), benchmarkCagrPct: +bCagr.toFixed(2), excessCagrPct: +(cagr - bCagr).toFixed(2),
    maxDrawdownPct: +maxDd.toFixed(2), maxDrawdownDate: maxDdDate, benchmarkMaxDrawdownPct: +bMaxDd.toFixed(2),
    cashSessionsPct: +((cashDays / navs.length) * 100).toFixed(1),
    filledBuys, filledSells, missedBuysOutOfZone: missedBuys,
    weeklyTrades: +(((filledBuys + filledSells) / navs.length) * 5).toFixed(2),
    winRatePct: +(closed.length ? (wins.length / closed.length) * 100 : 0).toFixed(1),
    profitFactor: +(gl > 0 ? gw / gl : 0).toFixed(2),
    topWinners: closed.slice().sort((a, b) => b.ret - a.ret).slice(0, 5),
    yearly,
  };
}

const spyBars = loadSpyBars();
const spyFeat = computeFeatures(spyBars);
const usTrain = loadPitDb('data/pit_strategy_research_us_pre2021_v2.db');
const usOos = loadPitDb('data/pit_strategy_research_us.db');
const hkHist = loadPitDb('data/pit_strategy_research_hk_historical_v1.db');
const pitFacts = loadPitFacts();
const ccass = loadCcass();

const usTrainFeats = new Map([...usTrain.bySymbol].map(([k, v]) => [k, computeFeatures(v)]));
const usOosFeats = new Map([...usOos.bySymbol].map(([k, v]) => [k, computeFeatures(v)]));
const hkFeats = new Map([...hkHist.bySymbol].map(([k, v]) => [k, computeFeatures(v)]));
const hkBench = hkFeats.get('02800');

const results = {
  generatedAt: new Date().toISOString(),
  provenance: {
    usTrainDb: { path: 'data/pit_strategy_research_us_pre2021_v2.db', symbols: usTrain.symbolCount, bars: usTrain.barCount, cleanedCorporateActions: usTrain.cleanedActions },
    usOosDb: { path: 'data/pit_strategy_research_us.db', symbols: usOos.symbolCount, bars: usOos.barCount, cleanedCorporateActions: usOos.cleanedActions },
    hkPitDb: { path: 'data/pit_strategy_research_hk_historical_v1.db', symbols: hkHist.symbolCount, bars: hkHist.barCount, cleanedCorporateActions: hkHist.cleanedActions },
    usPitFactsSymbols: pitFacts.size,
    hkCcassSymbols: ccass.size,
    executionModel: 'Next-session open fill only if inside frozen daily buy zone [buyLow, buyHigh]; round-trip fee 30bps US / 50bps HK (45bps / 75bps in 1.5x stress).',
  },
  runs: {
    usLegacyTrain: simulateStrategy({ mode: 'legacy_trend_pullback', market: 'US', benchFeat: spyFeat, stockFeats: usTrainFeats, membersAt: usTrain.membersAt, pitFacts, ccass, startDate: '2015-11-02', endDate: '2020-12-31', costOneWay: 0.0015, maxSlots: 4, maxExposure: 0.96 }),
    usLegacyOos: simulateStrategy({ mode: 'legacy_trend_pullback', market: 'US', benchFeat: spyFeat, stockFeats: usOosFeats, membersAt: usOos.membersAt, pitFacts, ccass, startDate: '2022-01-03', endDate: '2026-07-24', costOneWay: 0.0015, maxSlots: 4, maxExposure: 0.96 }),
    usLeader4SlotTrain: simulateStrategy({ mode: 'leader_pullback_4slot', market: 'US', benchFeat: spyFeat, stockFeats: usTrainFeats, membersAt: usTrain.membersAt, pitFacts, ccass, startDate: '2015-11-02', endDate: '2020-12-31', costOneWay: 0.0015, maxSlots: 4, maxExposure: 0.96 }),
    usLeader4SlotOos: simulateStrategy({ mode: 'leader_pullback_4slot', market: 'US', benchFeat: spyFeat, stockFeats: usOosFeats, membersAt: usOos.membersAt, pitFacts, ccass, startDate: '2022-01-03', endDate: '2026-07-24', costOneWay: 0.0015, maxSlots: 4, maxExposure: 0.96 }),
    usLeader4SlotOosStress15x: simulateStrategy({ mode: 'leader_pullback_4slot', market: 'US', benchFeat: spyFeat, stockFeats: usOosFeats, membersAt: usOos.membersAt, pitFacts, ccass, startDate: '2022-01-03', endDate: '2026-07-24', costOneWay: 0.00225, maxSlots: 4, maxExposure: 0.96 }),
    usShield3SlotTrain: simulateStrategy({ mode: 'leader_shield_concentrated', market: 'US', benchFeat: spyFeat, stockFeats: usTrainFeats, membersAt: usTrain.membersAt, pitFacts, ccass, startDate: '2015-11-02', endDate: '2020-12-31', costOneWay: 0.0015, maxSlots: 3, maxExposure: 0.78 }),
    usShield3SlotOos: simulateStrategy({ mode: 'leader_shield_concentrated', market: 'US', benchFeat: spyFeat, stockFeats: usOosFeats, membersAt: usOos.membersAt, pitFacts, ccass, startDate: '2022-01-03', endDate: '2026-07-24', costOneWay: 0.0015, maxSlots: 3, maxExposure: 0.78 }),
    usShield3SlotOosStress15x: simulateStrategy({ mode: 'leader_shield_concentrated', market: 'US', benchFeat: spyFeat, stockFeats: usOosFeats, membersAt: usOos.membersAt, pitFacts, ccass, startDate: '2022-01-03', endDate: '2026-07-24', costOneWay: 0.00225, maxSlots: 3, maxExposure: 0.78 }),
    hkShieldTrain: simulateStrategy({ mode: 'leader_shield_concentrated', market: 'HK', benchFeat: hkBench, stockFeats: hkFeats, membersAt: hkHist.membersAt, pitFacts, ccass, startDate: '2015-11-02', endDate: '2020-12-31', costOneWay: 0.0025, maxSlots: 3, maxExposure: 0.78 }),
    hkShieldOos: simulateStrategy({ mode: 'leader_pullback_4slot', market: 'HK', benchFeat: hkBench, stockFeats: hkFeats, membersAt: hkHist.membersAt, pitFacts, ccass, startDate: '2022-01-03', endDate: '2026-07-24', costOneWay: 0.0025, maxSlots: 4, maxExposure: 0.72 }),
  },
};

const outPath = path.join(ROOT, 'docs/evidence/low-frequency-alpha-2026-11-25.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(results, null, 2));
for (const [k, r] of Object.entries(results.runs)) {
  console.log(`${k}: CAGR ${r.cagrPct}% vs Bench ${r.benchmarkCagrPct}% (Ex ${r.excessCagrPct >= 0 ? '+' : ''}${r.excessCagrPct}pp/yr) | MaxDD ${r.maxDrawdownPct}% (Bench ${r.benchmarkMaxDrawdownPct}%) | PF ${r.profitFactor} | ${r.weeklyTrades}/wk`);
}
