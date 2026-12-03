// Quant 多因子量化桥接层（SQLite 契约 + Python 内核触发 + 策略路由）
// 职责：
//   1) 在 market_data.db 新增 4 张 quant_mf_* 只增不改表；
//   2) 异步拉起 d:\Projects\Quant 的增量同步与多因子打分脚本并入库；
//   3) 为 stock_engine.mjs 与 radar_trade_plan.mjs 提供策略路由与算法标签元数据。

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { convertAccountSizeFromCny, getMarketCurrency } from './fx_rate.mjs';
import { getMarketStatus, lastCompletedTradingDate } from './market_calendar.mjs';
import { STOCK_EXECUTION_ACTION_META, STOCK_OPPORTUNITY_STAGE_META } from './stock_decision_arbiter.mjs';

const DEFAULT_QUANT_ROOT = process.env.QUANT_ROOT || 'D:\\Projects\\Quant';
const DEFAULT_QUANT_PYTHON = process.env.QUANT_PYTHON || path.join(DEFAULT_QUANT_ROOT, '.venv', 'Scripts', 'python.exe');
const DEFAULT_DASHBOARD_DB = process.env.MARKET_DASHBOARD_DB || path.join(process.cwd(), 'data', 'market_data.db');

const MIN_COVERAGE = Object.freeze({ US: 400, HK: 80 });
const stmtCache = new WeakMap();

export function initQuantMfTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS quant_mf_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      market TEXT NOT NULL,
      asof_date TEXT NOT NULL,
      primary_variant TEXT NOT NULL DEFAULT 'M0',
      weight_scheme TEXT,
      bench_index INTEGER,
      scheduled_rebalance INTEGER NOT NULL DEFAULT 0,
      bars_until_rebalance INTEGER NOT NULL DEFAULT 0,
      rebalance_every INTEGER NOT NULL DEFAULT 20,
      min_hold_bars INTEGER NOT NULL DEFAULT 40,
      max_slots INTEGER NOT NULL DEFAULT 10,
      entry_rank_cap INTEGER NOT NULL DEFAULT 25,
      buffer_rank_cap INTEGER NOT NULL DEFAULT 50,
      catastrophe_stop_pct REAL NOT NULL DEFAULT 0.18,
      n_scored INTEGER NOT NULL DEFAULT 0,
      equity REAL,
      m0_allow_entry INTEGER NOT NULL DEFAULT 1,
      m1_allow_entry INTEGER NOT NULL DEFAULT 1,
      m2_allow_entry INTEGER NOT NULL DEFAULT 1,
      m2_macro_scale REAL NOT NULL DEFAULT 1.0,
      regime_json TEXT NOT NULL,
      variants_json TEXT NOT NULL,
      generated_at_utc TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(market, asof_date)
    );
    CREATE INDEX IF NOT EXISTS idx_quant_mf_runs_mkt_date ON quant_mf_runs(market, asof_date DESC);

    CREATE TABLE IF NOT EXISTS quant_mf_signals (
      run_id INTEGER NOT NULL,
      market TEXT NOT NULL,
      symbol TEXT NOT NULL,
      variant TEXT NOT NULL,
      action TEXT NOT NULL,
      reason TEXT,
      rank INTEGER,
      score REAL,
      close REAL,
      buy_low REAL,
      buy_high REAL,
      stop_price REAL,
      suggested_weight_pct REAL,
      suggested_shares INTEGER,
      shares INTEGER,
      hold_bars INTEGER,
      dist_to_stop_pct REAL,
      PRIMARY KEY(run_id, variant, action, symbol)
    );

    CREATE TABLE IF NOT EXISTS quant_mf_leaderboard (
      run_id INTEGER NOT NULL,
      market TEXT NOT NULL,
      rank INTEGER NOT NULL,
      symbol TEXT NOT NULL,
      score REAL NOT NULL,
      close REAL,
      above_ma100 INTEGER NOT NULL DEFAULT 0,
      rsi6_ref REAL,
      buy_low REAL,
      buy_high REAL,
      stop_price REAL,
      ccass_pct REAL,
      ccass_d20 REAL,
      in_watchlist INTEGER NOT NULL DEFAULT 0,
      in_position INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(run_id, symbol)
    );

    CREATE TABLE IF NOT EXISTS quant_mf_watchlist_eval (
      run_id INTEGER NOT NULL,
      market TEXT NOT NULL,
      symbol TEXT NOT NULL,
      covered INTEGER NOT NULL DEFAULT 0,
      out_of_index_projected INTEGER NOT NULL DEFAULT 0,
      in_watchlist INTEGER NOT NULL DEFAULT 0,
      in_position INTEGER NOT NULL DEFAULT 0,
      shares INTEGER NOT NULL DEFAULT 0,
      rank INTEGER,
      score REAL,
      close REAL,
      above_ma100 INTEGER NOT NULL DEFAULT 0,
      buy_low REAL,
      buy_high REAL,
      stop_price REAL,
      hold_bars INTEGER NOT NULL DEFAULT 0,
      dist_to_stop_pct REAL,
      rsi6_ref REAL,
      ccass_pct REAL,
      ccass_d20 REAL,
      variants_json TEXT NOT NULL DEFAULT '{}',
      reason TEXT,
      PRIMARY KEY(run_id, symbol)
    );

    CREATE TABLE IF NOT EXISTS quant_mf_symbol_eval (
      run_id INTEGER NOT NULL,
      market TEXT NOT NULL,
      symbol TEXT NOT NULL,
      covered INTEGER NOT NULL DEFAULT 0,
      in_canonical INTEGER NOT NULL DEFAULT 0,
      out_of_index_projected INTEGER NOT NULL DEFAULT 0,
      in_watchlist INTEGER NOT NULL DEFAULT 0,
      in_position INTEGER NOT NULL DEFAULT 0,
      in_radar_queue INTEGER NOT NULL DEFAULT 0,
      shares INTEGER NOT NULL DEFAULT 0,
      rank INTEGER,
      score REAL,
      close REAL,
      above_ma100 INTEGER NOT NULL DEFAULT 0,
      buy_low REAL,
      buy_high REAL,
      stop_price REAL,
      hold_bars INTEGER NOT NULL DEFAULT 0,
      dist_to_stop_pct REAL,
      rsi6_ref REAL,
      ccass_pct REAL,
      ccass_d20 REAL,
      variants_json TEXT NOT NULL DEFAULT '{}',
      reason TEXT,
      PRIMARY KEY(run_id, symbol)
    );
  `);
}

export function formatQuantReasonZh(reason, barsUntilRebalance = null) {
  const r = String(reason || '').trim();
  if (!r) return '多因子评估正常';
  if (r === 'mf_rank_entry') return '多因子排名前列，满足入场条件';
  if (r === 'mf_rank_entry_projected') return '扩展标的多因子投影达标，满足入场条件';
  if (r.startsWith('catastrophe_stop')) return '触发 -18% 灾难止损线';
  if (r.startsWith('rank_buffer_exit')) return `排名跌出缓冲线 ${r.match(/\(([^)]+)\)/)?.[1] || ''}`.trim();
  if (r.startsWith('min_hold_lock')) return `最短持仓期锁定中 ${r.match(/\(([^)]+)\)/)?.[1] || ''}`.trim();
  if (r.startsWith('within_buffer')) return `排名维持缓冲线内 ${r.match(/\(([^)]+)\)/)?.[1] || ''}`.trim();
  if (r.startsWith('regime_gate_closed')) return '大盘门控关闭（跌破 MA50 与 MA200）';
  if (r.startsWith('qualified_wait_rebalance')) {
    const d = r.match(/in_(\d+)d/)?.[1] ?? barsUntilRebalance;
    return d != null ? `已达标，等待 ${d} 日后调仓买入` : '已达标，等待调仓日买入';
  }
  if (r.startsWith('below_ma100_wait_rebalance')) return '排名达标但未站稳 MA100';
  if (r.startsWith('non_rebalance_day')) return `非调仓日观察 (${r.match(/#(\d+)/)?.[0] || ''})`.replace(/\(\)/, '');
  if (r.startsWith('rank_outside_entry')) return `排名在入场门槛外 (${r.match(/\(([^)]+)\)/)?.[1] || ''})`.replace(/\(\)/, '');
  if (r === 'below_ma100') return '收盘尚未站稳 MA100';
  if (r === 'slot_or_daily_buy_cap_reached') return '槽位或当日买入上限已满';
  if (r === 'no_price_history') return '暂无日 K 线数据';
  if (r === 'insufficient_history_or_halted') return '上市不足 200 交易日或停牌';
  if (r === 'invalid_quote') return '行情数据异常';
  if (r === 'below_min_dollar_vol20') return '近 20 日成交额低于流动性门槛';
  if (r === 'insufficient_factor_coverage') return '缺 SEC 财报因子（有效因子不足 3/6）';
  if (r === 'not_in_universe') return '未纳入多因子覆盖池';
  return r;
}

function readStmts(db) {
  const key = 'ro';
  let entry = stmtCache.get(db);
  if (entry?.[key]) return entry[key];
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(r => r.name));
  if (!tables.has('quant_mf_runs')) return null;
  const hasSymEval = tables.has('quant_mf_symbol_eval');
  const ro = {
    latestRun: db.prepare('SELECT * FROM quant_mf_runs WHERE market=? ORDER BY asof_date DESC, id DESC LIMIT 1'),
    getSignalsByRun: db.prepare('SELECT * FROM quant_mf_signals WHERE run_id=? ORDER BY variant ASC, action DESC, rank ASC, symbol ASC'),
    getLeaderboardByRun: db.prepare('SELECT * FROM quant_mf_leaderboard WHERE run_id=? ORDER BY rank ASC'),
    getWatchEvalByRun: db.prepare('SELECT * FROM quant_mf_watchlist_eval WHERE run_id=? ORDER BY in_position DESC, COALESCE(rank, 999999) ASC, symbol ASC'),
    getWatchEvalSymbol: db.prepare('SELECT * FROM quant_mf_watchlist_eval WHERE run_id=? AND symbol=?'),
    getLeaderboardSymbol: db.prepare('SELECT * FROM quant_mf_leaderboard WHERE run_id=? AND symbol=?'),
    getSymbolEval: hasSymEval ? db.prepare('SELECT * FROM quant_mf_symbol_eval WHERE run_id=? AND symbol=?') : null,
    getSymbolEvalByRun: hasSymEval ? db.prepare('SELECT * FROM quant_mf_symbol_eval WHERE run_id=?') : null,
  };
  if (!entry) { entry = {}; stmtCache.set(db, entry); }
  entry[key] = ro;
  return ro;
}

function writeStmts(db) {
  let entry = stmtCache.get(db);
  if (entry?.rw) return entry.rw;
  initQuantMfTables(db);
  const rw = {
    upsertRun: db.prepare(`
        INSERT INTO quant_mf_runs (
          market, asof_date, primary_variant, weight_scheme, bench_index,
          scheduled_rebalance, bars_until_rebalance, rebalance_every, min_hold_bars,
          max_slots, entry_rank_cap, buffer_rank_cap, catastrophe_stop_pct,
          n_scored, equity, m0_allow_entry, m1_allow_entry, m2_allow_entry, m2_macro_scale,
          regime_json, variants_json, generated_at_utc, updated_at
        ) VALUES (
          @market, @asof_date, @primary_variant, @weight_scheme, @bench_index,
          @scheduled_rebalance, @bars_until_rebalance, @rebalance_every, @min_hold_bars,
          @max_slots, @entry_rank_cap, @buffer_rank_cap, @catastrophe_stop_pct,
          @n_scored, @equity, @m0_allow_entry, @m1_allow_entry, @m2_allow_entry, @m2_macro_scale,
          @regime_json, @variants_json, @generated_at_utc, @updated_at
        )
        ON CONFLICT(market, asof_date) DO UPDATE SET
          primary_variant=excluded.primary_variant,
          weight_scheme=excluded.weight_scheme,
          bench_index=excluded.bench_index,
          scheduled_rebalance=excluded.scheduled_rebalance,
          bars_until_rebalance=excluded.bars_until_rebalance,
          rebalance_every=excluded.rebalance_every,
          min_hold_bars=excluded.min_hold_bars,
          max_slots=excluded.max_slots,
          entry_rank_cap=excluded.entry_rank_cap,
          buffer_rank_cap=excluded.buffer_rank_cap,
          catastrophe_stop_pct=excluded.catastrophe_stop_pct,
          n_scored=excluded.n_scored,
          equity=excluded.equity,
          m0_allow_entry=excluded.m0_allow_entry,
          m1_allow_entry=excluded.m1_allow_entry,
          m2_allow_entry=excluded.m2_allow_entry,
          m2_macro_scale=excluded.m2_macro_scale,
          regime_json=excluded.regime_json,
          variants_json=excluded.variants_json,
          generated_at_utc=excluded.generated_at_utc,
          updated_at=excluded.updated_at
      `),
    getRunByKey: db.prepare('SELECT id FROM quant_mf_runs WHERE market=? AND asof_date=?'),
    delSignals: db.prepare('DELETE FROM quant_mf_signals WHERE run_id=?'),
    insSignal: db.prepare(`
        INSERT OR REPLACE INTO quant_mf_signals (
          run_id, market, symbol, variant, action, reason, rank, score, close,
          buy_low, buy_high, stop_price, suggested_weight_pct, suggested_shares,
          shares, hold_bars, dist_to_stop_pct
        ) VALUES (
          @run_id, @market, @symbol, @variant, @action, @reason, @rank, @score, @close,
          @buy_low, @buy_high, @stop_price, @suggested_weight_pct, @suggested_shares,
          @shares, @hold_bars, @dist_to_stop_pct
        )
      `),
    delLeaderboard: db.prepare('DELETE FROM quant_mf_leaderboard WHERE run_id=?'),
    insLeaderboard: db.prepare(`
        INSERT OR REPLACE INTO quant_mf_leaderboard (
          run_id, market, rank, symbol, score, close, above_ma100, rsi6_ref,
          buy_low, buy_high, stop_price, ccass_pct, ccass_d20, in_watchlist, in_position
        ) VALUES (
          @run_id, @market, @rank, @symbol, @score, @close, @above_ma100, @rsi6_ref,
          @buy_low, @buy_high, @stop_price, @ccass_pct, @ccass_d20, @in_watchlist, @in_position
        )
      `),
    delWatchEval: db.prepare('DELETE FROM quant_mf_watchlist_eval WHERE run_id=?'),
    insWatchEval: db.prepare(`
        INSERT OR REPLACE INTO quant_mf_watchlist_eval (
          run_id, market, symbol, covered, out_of_index_projected, in_watchlist, in_position,
          shares, rank, score, close, above_ma100, buy_low, buy_high, stop_price,
          hold_bars, dist_to_stop_pct, rsi6_ref, ccass_pct, ccass_d20, variants_json, reason
        ) VALUES (
          @run_id, @market, @symbol, @covered, @out_of_index_projected, @in_watchlist, @in_position,
          @shares, @rank, @score, @close, @above_ma100, @buy_low, @buy_high, @stop_price,
          @hold_bars, @dist_to_stop_pct, @rsi6_ref, @ccass_pct, @ccass_d20, @variants_json, @reason
        )
      `),
    delSymEval: db.prepare('DELETE FROM quant_mf_symbol_eval WHERE run_id=?'),
    insSymEval: db.prepare(`
        INSERT OR REPLACE INTO quant_mf_symbol_eval (
          run_id, market, symbol, covered, in_canonical, out_of_index_projected,
          in_watchlist, in_position, in_radar_queue, shares, rank, score, close,
          above_ma100, buy_low, buy_high, stop_price, hold_bars, dist_to_stop_pct,
          rsi6_ref, ccass_pct, ccass_d20, variants_json, reason
        ) VALUES (
          @run_id, @market, @symbol, @covered, @in_canonical, @out_of_index_projected,
          @in_watchlist, @in_position, @in_radar_queue, @shares, @rank, @score, @close,
          @above_ma100, @buy_low, @buy_high, @stop_price, @hold_bars, @dist_to_stop_pct,
          @rsi6_ref, @ccass_pct, @ccass_d20, @variants_json, @reason
        )
      `),
  };
  if (!entry) { entry = {}; stmtCache.set(db, entry); }
  if (entry.ro && !entry.ro.getSymbolEval) delete entry.ro;
  entry.rw = rw;
  return rw;
}

export function ingestQuantMfPayload(db, payload, { force = false } = {}) {
  const s = writeStmts(db);
  const marketsObj = payload?.markets || {};
  const generatedAt = String(payload?.generated_at_utc || new Date().toISOString());
  const now = Date.now();
  const ingested = {};

  const tx = db.transaction(() => {
    for (const [mktKey, res] of Object.entries(marketsObj)) {
      const mkt = String(mktKey || '').toUpperCase();
      if (!['US', 'HK'].includes(mkt) || !res) continue;
      const nScored = Number(res.n_scored || 0);
      if (!force && nScored < (MIN_COVERAGE[mkt] || 50)) {
        throw new Error(`[quant_mf] ${mkt} 有效评分股数不足 (${nScored} < ${MIN_COVERAGE[mkt]})，拒绝覆盖`);
      }
      const rd = res.regime_detail || {};
      s.upsertRun.run({
        market: mkt,
        asof_date: String(res.asof_date),
        primary_variant: String(res.primary_variant || payload?.primary_variant || 'M0'),
        weight_scheme: String(res.weight_scheme || ''),
        bench_index: Number.isFinite(Number(res.bench_index)) ? Number(res.bench_index) : null,
        scheduled_rebalance: res.scheduled_rebalance ? 1 : 0,
        bars_until_rebalance: Number(res.bars_until_rebalance || 0),
        rebalance_every: Number(res.rebalance_every || 20),
        min_hold_bars: Number(res.min_hold_bars || (mkt === 'US' ? 40 : 20)),
        max_slots: Number(res.max_slots || (mkt === 'US' ? 10 : 4)),
        entry_rank_cap: Number(res.entry_rank_cap || (mkt === 'US' ? 25 : 8)),
        buffer_rank_cap: Number(res.buffer_rank_cap || (mkt === 'US' ? 50 : 10)),
        catastrophe_stop_pct: Number(res.catastrophe_stop_pct || 0.18),
        n_scored: nScored,
        equity: Number.isFinite(Number(res.equity)) ? Number(res.equity) : null,
        m0_allow_entry: rd.m0_allow_entry === false ? 0 : 1,
        m1_allow_entry: rd.m1_allow_entry ? 1 : 0,
        m2_allow_entry: rd.m2_allow_entry ? 1 : 0,
        m2_macro_scale: Number.isFinite(Number(rd.m2_macro_scale)) ? Number(rd.m2_macro_scale) : 1.0,
        regime_json: JSON.stringify(rd),
        variants_json: JSON.stringify(res.variants || {}),
        generated_at_utc: generatedAt,
        updated_at: now,
      });

      const runId = s.getRunByKey.get(mkt, String(res.asof_date))?.id;
      if (!runId) continue;

      s.delSignals.run(runId);
      for (const [vname, vobj] of Object.entries(res.variants || {})) {
        for (const item of [...(vobj.sells || []), ...(vobj.buys || []), ...(vobj.holds || [])]) {
          s.insSignal.run({
            run_id: runId,
            market: mkt,
            symbol: String(item.symbol).toUpperCase(),
            variant: vname,
            action: String(item.action),
            reason: item.reason || null,
            rank: item.rank ?? null,
            score: item.score ?? null,
            close: item.close ?? null,
            buy_low: item.buy_low ?? null,
            buy_high: item.buy_high ?? null,
            stop_price: item.stop_price ?? null,
            suggested_weight_pct: item.suggested_weight_pct ?? null,
            suggested_shares: item.suggested_shares ?? null,
            shares: item.shares ?? null,
            hold_bars: item.hold_bars ?? null,
            dist_to_stop_pct: item.dist_to_stop_pct ?? null,
          });
        }
      }

      s.delLeaderboard.run(runId);
      for (const row of (res.leaderboard || [])) {
        s.insLeaderboard.run({
          run_id: runId,
          market: mkt,
          rank: Number(row.rank),
          symbol: String(row.symbol).toUpperCase(),
          score: Number(row.score),
          close: row.close ?? null,
          above_ma100: row.above_ma100 ? 1 : 0,
          rsi6_ref: row.rsi6 ?? null,
          buy_low: row.buy_low ?? null,
          buy_high: row.buy_high ?? null,
          stop_price: row.stop_price ?? null,
          ccass_pct: row.ccass_pct ?? null,
          ccass_d20: row.ccass_d20 ?? null,
          in_watchlist: row.in_watchlist ? 1 : 0,
          in_position: row.in_position ? 1 : 0,
        });
      }

      s.delWatchEval.run(runId);
      for (const row of (res.watchlist_eval || [])) {
        s.insWatchEval.run({
          run_id: runId,
          market: mkt,
          symbol: String(row.symbol).toUpperCase(),
          covered: row.covered ? 1 : 0,
          out_of_index_projected: row.out_of_index_projected ? 1 : 0,
          in_watchlist: row.in_watchlist ? 1 : 0,
          in_position: row.in_position ? 1 : 0,
          shares: Number(row.shares || 0),
          rank: row.rank ?? null,
          score: row.score ?? null,
          close: row.close ?? null,
          above_ma100: row.above_ma100 ? 1 : 0,
          buy_low: row.buy_low ?? null,
          buy_high: row.buy_high ?? null,
          stop_price: row.stop_price ?? null,
          hold_bars: Number(row.hold_bars || 0),
          dist_to_stop_pct: row.dist_to_stop_pct ?? null,
          rsi6_ref: row.rsi6_ref ?? null,
          ccass_pct: row.ccass_pct ?? null,
          ccass_d20: row.ccass_d20 ?? null,
          variants_json: JSON.stringify(row.variants || {}),
          reason: row.reason || null,
        });
      }
      const symEvalMap = new Map();
      const rawSymEval = Array.isArray(res.symbol_eval) && res.symbol_eval.length
        ? res.symbol_eval
        : (res.watchlist_eval || []);
      for (const row of rawSymEval) {
        const symU = String(row.symbol).toUpperCase();
        symEvalMap.set(symU, {
          symbol: symU,
          covered: row.covered !== false,
          in_canonical: row.in_canonical != null ? Boolean(row.in_canonical) : !row.out_of_index_projected,
          out_of_index_projected: Boolean(row.out_of_index_projected),
          in_watchlist: Boolean(row.in_watchlist),
          in_position: Boolean(row.in_position),
          in_radar_queue: Boolean(row.in_radar_queue),
          shares: Number(row.shares || 0),
          rank: row.rank ?? null,
          score: row.score ?? null,
          close: row.close ?? null,
          above_ma100: Boolean(row.above_ma100),
          buy_low: row.buy_low ?? null,
          buy_high: row.buy_high ?? null,
          stop_price: row.stop_price ?? null,
          hold_bars: Number(row.hold_bars || 0),
          dist_to_stop_pct: row.dist_to_stop_pct ?? null,
          rsi6_ref: row.rsi6_ref ?? null,
          ccass_pct: row.ccass_pct ?? null,
          ccass_d20: row.ccass_d20 ?? null,
          variants: row.variants || {},
          reason: row.reason || null,
        });
      }
      if (!Array.isArray(res.symbol_eval) || !res.symbol_eval.length) {
        for (const lb of (res.leaderboard || [])) {
          const symU = String(lb.symbol).toUpperCase();
          if (!symEvalMap.has(symU)) {
            symEvalMap.set(symU, {
              symbol: symU,
              covered: true,
              in_canonical: true,
              out_of_index_projected: false,
              in_watchlist: Boolean(lb.in_watchlist),
              in_position: Boolean(lb.in_position),
              in_radar_queue: false,
              shares: 0,
              rank: lb.rank ?? null,
              score: lb.score ?? null,
              close: lb.close ?? null,
              above_ma100: Boolean(lb.above_ma100),
              buy_low: lb.buy_low ?? null,
              buy_high: lb.buy_high ?? null,
              stop_price: lb.stop_price ?? null,
              hold_bars: 0,
              dist_to_stop_pct: null,
              rsi6_ref: lb.rsi6 ?? null,
              ccass_pct: lb.ccass_pct ?? null,
              ccass_d20: lb.ccass_d20 ?? null,
              variants: lb.variants || {},
              reason: null,
            });
          }
        }
      }
      s.delSymEval.run(runId);
      for (const row of symEvalMap.values()) {
        s.insSymEval.run({
          run_id: runId,
          market: mkt,
          symbol: row.symbol,
          covered: row.covered ? 1 : 0,
          in_canonical: row.in_canonical ? 1 : 0,
          out_of_index_projected: row.out_of_index_projected ? 1 : 0,
          in_watchlist: row.in_watchlist ? 1 : 0,
          in_position: row.in_position ? 1 : 0,
          in_radar_queue: row.in_radar_queue ? 1 : 0,
          shares: row.shares,
          rank: row.rank,
          score: row.score,
          close: row.close,
          above_ma100: row.above_ma100 ? 1 : 0,
          buy_low: row.buy_low,
          buy_high: row.buy_high,
          stop_price: row.stop_price,
          hold_bars: row.hold_bars,
          dist_to_stop_pct: row.dist_to_stop_pct,
          rsi6_ref: row.rsi6_ref,
          ccass_pct: row.ccass_pct,
          ccass_d20: row.ccass_d20,
          variants_json: JSON.stringify(row.variants || {}),
          reason: row.reason,
        });
      }
      ingested[mkt] = { runId, asofDate: res.asof_date, nScored, nSymbolEval: symEvalMap.size };
    }
  });
  tx();
  return { ok: true, ingested };
}

function execPython(pythonExe, scriptArgs, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExe, scriptArgs, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString(); });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`Python exited ${code} (${scriptArgs[0]}): ${stderr.slice(-500) || stdout.slice(-500)}`));
    });
  });
}

export async function runQuantMfPipeline({
  db,
  markets = ['US', 'HK'],
  syncBars = true,
  syncMacro = true,
  syncSec = false,
  forceRebalance = false,
  quantRoot = DEFAULT_QUANT_ROOT,
  quantPython = DEFAULT_QUANT_PYTHON,
  dashboardDbPath = DEFAULT_DASHBOARD_DB,
} = {}) {
  if (!existsSync(quantPython)) {
    throw new Error(`Quant Python 不存在: ${quantPython}`);
  }
  const mktList = markets.map(m => String(m).toUpperCase()).filter(m => m === 'US' || m === 'HK');
  if (!mktList.length) throw new Error('markets 必须包含 US 或 HK');

  // Export active Opportunity Radar queue targets so Quant sync/scoring covers outside-watchlist candidates cleanly
  const extraTargetsPath = path.join(quantRoot, 'reports', 'live_signals', 'extra_targets.json');
  try {
    const extraTargets = { US: [], HK: [] };
    if (db) {
      const { readResearchQueue } = await import('./radar_queue_read.mjs');
      for (const mkt of mktList) {
        const q = readResearchQueue(db, { market: mkt, limit: 200 });
        if (q?.ok && Array.isArray(q.data?.items)) {
          extraTargets[mkt] = [...new Set(q.data.items.map(it => String(it.symbol || '').trim().toUpperCase()).filter(Boolean))];
        }
      }
    }
    mkdirSync(path.dirname(extraTargetsPath), { recursive: true });
    writeFileSync(extraTargetsPath, JSON.stringify(extraTargets, null, 2), 'utf8');
  } catch {
    // Non-fatal: Python falls back to read-only radar_v2_dossiers query
  }

  if (syncBars) {
    const mktArg = mktList.length === 2 ? 'ALL' : mktList[0];
    await execPython(quantPython, [
      path.join(quantRoot, 'scripts', 'sync_live_bars.py'),
      '--market', mktArg,
      '--dashboard-db', dashboardDbPath,
      '--extra-symbols-file', extraTargetsPath,
    ], quantRoot);
  }
  if (syncMacro) {
    await execPython(quantPython, [
      path.join(quantRoot, 'scripts', 'build_macro_data.py'),
      '--incremental',
    ], quantRoot);
  }
  if (syncSec) {
    await execPython(quantPython, [
      path.join(quantRoot, 'scripts', 'build_sec_fundamentals.py'),
      '--incremental', '--max-age-days', '7',
      '--extra-symbols-db', dashboardDbPath,
      '--extra-symbols-file', extraTargetsPath,
    ], quantRoot);
  } else if (mktList.includes('US') && syncBars) {
    await execPython(quantPython, [
      path.join(quantRoot, 'scripts', 'build_sec_fundamentals.py'),
      '--only-missing',
      '--extra-symbols-db', dashboardDbPath,
      '--extra-symbols-file', extraTargetsPath,
    ], quantRoot);
  }

  const outJson = path.join(quantRoot, 'reports', 'live_signals', 'latest_unified.json');
  const ccassDb = path.join(path.dirname(dashboardDbPath), 'hk_ccass_research.db');
  const ccassFwdDb = path.join(path.dirname(dashboardDbPath), 'research', 'signal-alpha', 'ccass-forward', 'ccass-forward.db');
  const runArgs = [
    path.join(quantRoot, 'scripts', 'run_live_multifactor_signals.py'),
    '--variant', 'M0',
    '--markets', mktList.join(','),
    '--dashboard-db', dashboardDbPath,
    '--extra-symbols-file', extraTargetsPath,
    '--ccass-db', ccassDb,
    '--ccass-forward-db', ccassFwdDb,
    '--output-json', outJson,
  ];
  if (forceRebalance) runArgs.push('--force-rebalance');
  await execPython(quantPython, runArgs, quantRoot);

  const payload = JSON.parse(readFileSync(outJson, 'utf8'));
  const result = ingestQuantMfPayload(db, payload);
  return { ok: true, ...result, outJson, payload };
}

function daysBetweenIso(a, b) {
  const ta = Date.parse(String(a).slice(0, 10) + 'T00:00:00Z');
  const tb = Date.parse(String(b).slice(0, 10) + 'T00:00:00Z');
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 999;
  return Math.round((tb - ta) / 86400000);
}

function parseJsonSafe(str, fallback) {
  try { return JSON.parse(str); } catch { return fallback; }
}

function loadSymbolNameMap(db) {
  const byKey = new Map();
  const put = (market, symbol, rawName) => {
    const mkt = String(market || '').trim().toUpperCase();
    const sym = String(symbol || '').trim().toUpperCase();
    const name = String(rawName || '').trim();
    if (!mkt || !sym || !name || sym === name) return;
    const key = `${mkt}:${sym}`;
    if (!byKey.has(key)) byKey.set(key, name);
    if (mkt === 'HK' && /^\d+$/.test(sym)) {
      const pad5 = sym.padStart(5, '0');
      const key5 = `${mkt}:${pad5}`;
      if (!byKey.has(key5)) byKey.set(key5, name);
    }
  };
  try {
    const rows = db.prepare(`SELECT market, symbol, name FROM radar_universe_members WHERE name IS NOT NULL AND TRIM(name) != ''`).all();
    for (const r of rows) put(r.market, r.symbol, r.name);
  } catch {}
  try {
    const rows = db.prepare(`SELECT market, symbol, label FROM stock_watchlist WHERE label IS NOT NULL AND TRIM(label) != ''`).all();
    for (const r of rows) put(r.market, r.symbol, r.label);
  } catch {}
  return byKey;
}

function lookupSymbolName(nameMap, market, symbol) {
  const mkt = String(market || '').trim().toUpperCase();
  const sym = String(symbol || '').trim().toUpperCase();
  if (!mkt || !sym) return null;
  return nameMap.get(`${mkt}:${sym}`)
    || (mkt === 'HK' && /^\d+$/.test(sym) ? nameMap.get(`${mkt}:${sym.padStart(5, '0')}`) : null)
    || null;
}

export function getQuantMfSummary(db, now = Date.now()) {
  const s = readStmts(db);
  if (!s) {
    return {
      ok: true,
      primaryVariant: 'M0',
      quantConfigured: existsSync(DEFAULT_QUANT_PYTHON),
      markets: { US: null, HK: null },
    };
  }
  const nameMap = loadSymbolNameMap(db);
  const markets = {};
  for (const mkt of ['US', 'HK']) {
    const run = s.latestRun.get(mkt);
    if (!run) {
      markets[mkt] = null;
      continue;
    }
    const lastTrading = lastCompletedTradingDate(mkt, now);
    const staleDays = Math.max(0, daysBetweenIso(run.asof_date, lastTrading));
    const regimeDetail = parseJsonSafe(run.regime_json, {});
    const rawVariants = parseJsonSafe(run.variants_json, {});
    const addReasonZh = (list) => (list || []).map((item) => ({
      ...item,
      name: item?.name || lookupSymbolName(nameMap, mkt, item?.symbol),
      reasonZh: item?.reason ? formatQuantReasonZh(item.reason, run.bars_until_rebalance) : null,
    }));
    const variants = {};
    for (const [vk, vobj] of Object.entries(rawVariants)) {
      variants[vk] = {
        ...vobj,
        sells: addReasonZh(vobj?.sells),
        buys: addReasonZh(vobj?.buys),
        holds: addReasonZh(vobj?.holds),
      };
    }
    const symEvalRows = s.getSymbolEvalByRun ? s.getSymbolEvalByRun.all(run.id) : [];
    const evalMap = new Map();
    let radarCovered = 0;
    let radarTotal = 0;
    for (const row of symEvalRows) {
      evalMap.set(row.symbol, row);
      if (row.in_radar_queue) {
        radarTotal += 1;
        if (row.covered) radarCovered += 1;
      }
    }
    const enrichVariants = (rawVars) => {
      const out = {};
      for (const [k, v] of Object.entries(rawVars || {})) {
        out[k] = { ...v, reasonZh: formatQuantReasonZh(v?.reason, run.bars_until_rebalance) };
      }
      return out;
    };
    const leaderboard = s.getLeaderboardByRun.all(run.id).map(r => {
      const ev = evalMap.get(r.symbol);
      const rowVars = ev ? enrichVariants(parseJsonSafe(ev.variants_json, {})) : {};
      return {
        ...r,
        name: r.name || lookupSymbolName(nameMap, mkt, r.symbol),
        above_ma100: Boolean(r.above_ma100),
        in_watchlist: Boolean(r.in_watchlist),
        in_position: Boolean(r.in_position),
        in_radar_queue: Boolean(ev?.in_radar_queue),
        variants: rowVars,
      };
    });
    const watchlistEval = s.getWatchEvalByRun.all(run.id).map(r => ({
      ...r,
      name: r.name || lookupSymbolName(nameMap, mkt, r.symbol),
      covered: Boolean(r.covered),
      out_of_index_projected: Boolean(r.out_of_index_projected),
      in_watchlist: Boolean(r.in_watchlist),
      in_position: Boolean(r.in_position),
      above_ma100: Boolean(r.above_ma100),
      reasonZh: r.reason ? formatQuantReasonZh(r.reason, run.bars_until_rebalance) : null,
      variants: enrichVariants(parseJsonSafe(r.variants_json, {})),
    }));
    markets[mkt] = {
      runId: run.id,
      market: mkt,
      marketRole: mkt === 'US' ? '主力实战' : '观察池/辅助参考',
      asofDate: run.asof_date,
      lastCompletedTradingDate: lastTrading,
      staleDays,
      fresh: staleDays <= 10,
      primaryVariant: run.primary_variant,
      weightScheme: run.weight_scheme,
      scheduledRebalance: Boolean(run.scheduled_rebalance),
      barsUntilRebalance: run.bars_until_rebalance,
      rebalanceEvery: run.rebalance_every,
      minHoldBars: run.min_hold_bars,
      maxSlots: run.max_slots,
      entryRankCap: run.entry_rank_cap,
      bufferRankCap: run.buffer_rank_cap,
      catastropheStopPct: run.catastrophe_stop_pct,
      nScored: run.n_scored,
      nSymbolEval: symEvalRows.length,
      radarEvalCoverage: { total: radarTotal, covered: radarCovered },
      equity: run.equity,
      regimeDetail,
      variants,
      leaderboard,
      watchlistEval,
      generatedAtUtc: run.generated_at_utc,
      updatedAt: run.updated_at,
    };
  }
  return {
    ok: true,
    primaryVariant: 'M0',
    quantConfigured: existsSync(DEFAULT_QUANT_PYTHON),
    markets,
  };
}

export function getQuantMfSymbolDecision(db, market, symbol, { maxStaleDays = 10, now = Date.now() } = {}) {
  const mkt = String(market || '').toUpperCase();
  const sym = String(symbol || '').trim().toUpperCase();
  if (!['US', 'HK'].includes(mkt) || !sym) return null;
  const s = readStmts(db);
  if (!s) return null;
  const run = s.latestRun.get(mkt);
  if (!run) return null;

  const lastTrading = lastCompletedTradingDate(mkt, now);
  const staleDays = Math.max(0, daysBetweenIso(run.asof_date, lastTrading));
  if (staleDays > maxStaleDays) return null;

  const row = (s.getSymbolEval && s.getSymbolEval.get(run.id, sym))
    || s.getWatchEvalSymbol.get(run.id, sym);
  if (!row) return null;

  const regimeDetail = parseJsonSafe(run.regime_json, {});
  const rawVars = parseJsonSafe(row.variants_json, {});
  const variants = {};
  for (const [k, v] of Object.entries(rawVars)) {
    variants[k] = { ...v, reasonZh: formatQuantReasonZh(v?.reason, run.bars_until_rebalance) };
  }

  return {
    market: mkt,
    symbol: sym,
    covered: Boolean(row.covered),
    inCanonical: row.in_canonical != null ? Boolean(row.in_canonical) : !row.out_of_index_projected,
    outOfIndexProjected: Boolean(row.out_of_index_projected),
    inWatchlist: Boolean(row.in_watchlist),
    inPosition: Boolean(row.in_position),
    inRadarQueue: Boolean(row.in_radar_queue),
    shares: Number(row.shares || 0),
    asofDate: run.asof_date,
    staleDays,
    nScored: run.n_scored,
    rank: row.rank,
    score: row.score,
    close: row.close,
    aboveMa100: Boolean(row.above_ma100),
    buyLow: row.buy_low,
    buyHigh: row.buy_high,
    stopPrice: row.stop_price,
    holdBars: Number(row.hold_bars || 0),
    distToStopPct: row.dist_to_stop_pct,
    rsi6Ref: row.rsi6_ref,
    ccassPct: row.ccass_pct,
    ccassD20: row.ccass_d20,
    scheduledRebalance: Boolean(run.scheduled_rebalance),
    barsUntilRebalance: run.bars_until_rebalance,
    rebalanceEvery: run.rebalance_every,
    minHoldBars: run.min_hold_bars,
    maxSlots: run.max_slots,
    entryRankCap: run.entry_rank_cap,
    bufferRankCap: run.buffer_rank_cap,
    catastropheStopPct: run.catastrophe_stop_pct,
    weightScheme: run.weight_scheme,
    regimeDetail,
    variants,
    reason: row.reason || null,
    reasonZh: row.reason ? formatQuantReasonZh(row.reason, run.bars_until_rebalance) : null,
  };
}

export function buildQuantAlgorithmMeta(market, symbol, quantEval, fallbackReason = '') {
  const mkt = String(market || '').toUpperCase();
  if (quantEval && quantEval.covered) {
    const isUs = mkt === 'US';
    return {
      id: isUs ? 'quant-mf-us-m0' : 'quant-mf-hk-m0',
      label: isUs
        ? '美股 6 因子低频多因子 (Quant-MF-US · M0主策略)'
        : '港股 3 因子正交观察池 (Quant-MF-HK · M0主策略)',
      shortLabel: isUs ? 'Quant-MF-US (M0)' : 'Quant-MF-HK (观察池)',
      isFallback: false,
      marketRole: isUs ? '主力实战' : '观察池/辅助参考',
      primaryVariant: 'M0',
      weightScheme: quantEval.weightScheme,
      asofDate: quantEval.asofDate,
      rank: quantEval.rank,
      nScored: quantEval.nScored,
      score: quantEval.score,
      outOfIndexProjected: Boolean(quantEval.outOfIndexProjected),
      scheduledRebalance: Boolean(quantEval.scheduledRebalance),
      barsUntilRebalance: quantEval.barsUntilRebalance,
      reason: quantEval.outOfIndexProjected ? '扩展股（按标准截面参数投影评分）' : '已纳入多因子标准截面',
    };
  }
  const readableFallback = fallbackReason
    ? formatQuantReasonZh(fallbackReason)
    : (quantEval?.reason ? formatQuantReasonZh(quantEval.reason) : '非港美核心普通股或暂无多因子快照');
  return {
    id: 'legacy-arbiter-v6',
    label: '旧版技术仲裁 (Legacy-Arbiter-v6 · 兜底)',
    shortLabel: '旧版技术仲裁 (兜底)',
    isFallback: true,
    marketRole: '兜底算法',
    primaryVariant: null,
    reason: readableFallback,
  };
}

export function applyQuantMfStrategyDecision({
  db,
  decision,
  analysis,
  market,
  symUpper,
  position,
  liveQuote,
  riskConfig,
  commonEquityOk,
  isLeveragedPair,
  now = Date.now(),
}) {
  const mkt = String(market || '').toUpperCase();
  if (!['US', 'HK'].includes(mkt) || !commonEquityOk || isLeveragedPair) {
    const why = isLeveragedPair
      ? '2 倍杠杆 ETF 留在 ETF 追踪页处理'
      : !['US', 'HK'].includes(mkt)
        ? '多因子主策略仅覆盖港美普通股'
        : '非港美普通股';
    return {
      ...decision,
      algorithm: buildQuantAlgorithmMeta(mkt, symUpper, null, why),
      quantMf: null,
    };
  }

  let quantEval = null;
  try {
    quantEval = getQuantMfSymbolDecision(db, mkt, symUpper, { now });
  } catch {
    quantEval = null;
  }

  if (!quantEval || !quantEval.covered) {
    return {
      ...decision,
      algorithm: buildQuantAlgorithmMeta(mkt, symUpper, quantEval, quantEval?.reason || '暂无有效多因子截面快照'),
      quantMf: quantEval,
    };
  }

  const m0 = quantEval.variants?.M0 || { action: 'WAIT', reason: 'no_variant_data' };
  const heldShares = Math.max(0, Number(position?.shares || 0));
  const hasPos = heldShares > 0;
  const quotePx = Number(liveQuote?.price);
  const hasLive = Number.isFinite(quotePx) && quotePx > 0;
  const refPx = hasLive ? quotePx : Number(quantEval.close || analysis?.currentPrice || 0);
  const inBuyZone = Number.isFinite(refPx) && quantEval.buyLow != null && quantEval.buyHigh != null
    && refPx >= quantEval.buyLow && refPx <= quantEval.buyHigh;

  const accountSizeLocal = convertAccountSizeFromCny(Number(riskConfig?.accountSize) || 200000, mkt);
  const slotAlloc = (accountSizeLocal * 0.96) / Math.max(1, Number(quantEval.maxSlots || (mkt === 'US' ? 10 : 4)));
  const lot = mkt === 'HK' ? 100 : 1;
  const rawShares = refPx > 0 ? Math.floor(slotAlloc / refPx) : 0;
  const m0Shares = lot > 1 ? Math.floor(rawShares / lot) * lot : rawShares;

  let opportunityStage = 'NO_SETUP';
  let executionAction = hasPos ? 'HOLD' : 'NONE';
  let actionable = false;
  let tranchePct = 0;
  let recommendedShares = 0;
  let summary = '';
  let decisionCode = 'QUANT_MF_WAIT';

  if (m0.action === 'SELL' && hasPos) {
    opportunityStage = 'RISK_OFF';
    executionAction = 'CLOSE';
    actionable = true;
    tranchePct = 100;
    recommendedShares = heldShares;
    decisionCode = String(m0.reason || '').includes('catastrophe_stop') ? 'QUANT_MF_CATASTROPHE_STOP' : 'QUANT_MF_BUFFER_EXIT';
    summary = String(m0.reason || '').includes('catastrophe_stop')
      ? `Quant-MF (M0) 触发 -18% 灾难止损（止损位 ${quantEval.stopPrice}），建议全仓卖出控制回撤。`
      : `Quant-MF (M0) 调仓日排名 #${quantEval.rank} 跌出前 ${quantEval.bufferRankCap} 缓冲线（已持有 ${quantEval.holdBars} 日），建议调仓清仓。`;
  } else if (m0.action === 'HOLD' || hasPos) {
    opportunityStage = 'NO_SETUP';
    executionAction = 'HOLD';
    actionable = false;
    decisionCode = 'QUANT_MF_HOLD';
    summary = `Quant-MF (M0) 持有观察：排名 #${quantEval.rank}/${quantEval.nScored}，距 -18% 止损位 ${quantEval.stopPrice}（${quantEval.distToStopPct != null ? `${quantEval.distToStopPct >= 0 ? '+' : ''}${quantEval.distToStopPct}%` : '—'}），距下次调仓 ${quantEval.barsUntilRebalance} 交易日。`;
  } else if (m0.action === 'BUY') {
    const session = getMarketStatus(mkt, now);
    if (session.open && hasLive && !inBuyZone) {
      opportunityStage = 'BLOCKED';
      executionAction = 'NONE';
      actionable = false;
      decisionCode = 'QUANT_MF_OUT_OF_BUY_ZONE';
      summary = `Quant-MF (M0) 触发买点（排名 #${quantEval.rank}），但当前价 ${refPx} 已离开买区 [${quantEval.buyLow}, ${quantEval.buyHigh}]，按纪律放弃追单。`;
    } else {
      opportunityStage = 'READY';
      executionAction = 'OPEN';
      actionable = true;
      tranchePct = Number(((0.96 / Math.max(1, quantEval.maxSlots)) * 100).toFixed(1));
      recommendedShares = m0Shares;
      decisionCode = 'QUANT_MF_ENTRY';
      summary = `Quant-MF (M0) 排名前 ${quantEval.entryRankCap}（#${quantEval.rank}/${quantEval.nScored}，得分 ${quantEval.score?.toFixed(2)}）且站稳 MA100，T+1 买区 [${quantEval.buyLow}, ${quantEval.buyHigh}]，-18% 止损 ${quantEval.stopPrice}。`;
    }
  } else {
    const rsn = String(m0.reason || '');
    if (rsn.startsWith('qualified_wait_rebalance')) {
      opportunityStage = 'AWAIT_CONFIRMATION';
      summary = `Quant-MF (M0) 已达标（排名 #${quantEval.rank} 且站稳 MA100），等待 ${quantEval.barsUntilRebalance} 个交易日后的计划调仓日执行。`;
    } else if (rsn.startsWith('below_ma100')) {
      opportunityStage = 'AWAIT_CONFIRMATION';
      summary = `Quant-MF (M0) 因子排名 #${quantEval.rank}，但收盘尚未站稳 MA100，等待趋势确认。`;
    } else {
      opportunityStage = 'NO_SETUP';
      summary = `Quant-MF (M0) 排名 #${quantEval.rank}/${quantEval.nScored}（${quantEval.aboveMa100 ? '站稳 MA100' : '低于 MA100'}），当前非入场窗口（距调仓 ${quantEval.barsUntilRebalance} 交易日）。`;
    }
  }

  const meta = executionAction === 'NONE'
    ? STOCK_OPPORTUNITY_STAGE_META[opportunityStage]
    : STOCK_EXECUTION_ACTION_META[executionAction];

  const algoMeta = buildQuantAlgorithmMeta(mkt, symUpper, quantEval);

  return {
    ...decision,
    opportunityStage,
    executionAction,
    actionable,
    notifyEligible: executionAction === 'OPEN' || executionAction === 'CLOSE',
    tranchePct,
    trancheBasis: executionAction === 'CLOSE' ? '当前持仓' : `M0 单槽位 (${(100 / Math.max(1, quantEval.maxSlots)).toFixed(0)}%)`,
    recommendedShares,
    sharesBasis: recommendedShares > 0 ? `M0 槽位配置 · 账户 ${Math.round(accountSizeLocal).toLocaleString()} ${getMarketCurrency(mkt)} / ${quantEval.maxSlots} 槽` : null,
    label: meta.label,
    tone: meta.tone,
    urgency: meta.urgency,
    summary,
    decisionCode,
    stateSource: 'quant_multifactor_m0',
    zones: {
      ...(decision.zones || {}),
      entryReference: quantEval.close,
      buyLow: quantEval.buyLow,
      buyHigh: quantEval.buyHigh,
      invalidation: quantEval.stopPrice,
      reassessment: null,
      inBuyZone,
    },
    directionAssessment: {
      status: quantEval.score >= 0 ? 'bullish' : 'bearish',
      label: `因子 #${quantEval.rank}/${quantEval.nScored} (${quantEval.score >= 0 ? '+' : ''}${Number(quantEval.score).toFixed(2)})`,
      tone: quantEval.rank <= quantEval.entryRankCap ? 'bull' : (quantEval.rank > quantEval.bufferRankCap ? 'bear' : 'neutral'),
      score: quantEval.score,
      reason: `M0 合成得分 ${Number(quantEval.score).toFixed(3)}`,
    },
    timingAssessment: {
      status: quantEval.aboveMa100 ? 'ready' : 'confirming',
      label: quantEval.aboveMa100 ? '站稳 MA100' : '低于 MA100',
      tone: quantEval.aboveMa100 ? 'bull' : 'watch',
      reason: quantEval.scheduledRebalance ? '今日为计划调仓日' : `距下次调仓 ${quantEval.barsUntilRebalance} 个交易日`,
    },
    riskAssessment: {
      status: executionAction === 'CLOSE' ? 'exit' : 'ok',
      label: executionAction === 'CLOSE' ? '触发风控卖出' : `-18% 止损 ${quantEval.stopPrice}`,
      tone: executionAction === 'CLOSE' ? 'bear' : 'neutral',
      reason: `灾难止损位 ${quantEval.stopPrice}`,
    },
    algorithm: algoMeta,
    quantMf: quantEval,
  };
}
