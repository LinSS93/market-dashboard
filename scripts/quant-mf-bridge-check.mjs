// 多因子桥接层、策略路由（主策略 vs 兜底）与 MCP 工具回归校验
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  applyQuantMfStrategyDecision,
  formatQuantReasonZh,
  getQuantMfSummary,
  getQuantMfSymbolDecision,
  ingestQuantMfPayload,
  initQuantMfTables,
} from '../src/quant_mf_bridge.mjs';
import { buildRadarTradePlan } from '../src/radar_trade_plan.mjs';
import { registerMcpRoutes } from '../src/mcp_server.mjs';
import { lastCompletedTradingDate } from '../src/market_calendar.mjs';

const dir = mkdtempSync(join(tmpdir(), 'quant-mf-check-'));
const dbPath = join(dir, 'test.db');

try {
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE stock_watchlist (symbol TEXT PRIMARY KEY, market TEXT);
    CREATE TABLE stock_trade_events (id INTEGER PRIMARY KEY, symbol TEXT, market TEXT, event_type TEXT, shares INTEGER, price REAL, date TEXT, voided_at INTEGER);
    CREATE TABLE system_settings (key TEXT PRIMARY KEY, value_json TEXT);
    CREATE TABLE tracker_pairs (id INTEGER PRIMARY KEY, etf TEXT, active INTEGER);
    CREATE TABLE radar_v2_bars (market TEXT, symbol TEXT, date TEXT, open REAL, high REAL, low REAL, close REAL, volume REAL, data_suspect INTEGER DEFAULT 0);
    CREATE TABLE radar_daily_bars (market TEXT, symbol TEXT, date TEXT, open REAL, high REAL, low REAL, close REAL, volume REAL);
    CREATE TABLE stock_kline (market TEXT, symbol TEXT, date TEXT, open REAL, high REAL, low REAL, close REAL, volume REAL);
  `);
  initQuantMfTables(db);
  db.prepare("INSERT INTO system_settings(key, value_json) VALUES('risk_config', ?)").run(JSON.stringify({ accountSize: 720000 }));

  const usDate = lastCompletedTradingDate('US') || '2026-12-01';
  const hkDate = lastCompletedTradingDate('HK') || '2026-12-01';

  // 1. Coverage guard rejects sparse payload unless force=true
  assert.throws(() => ingestQuantMfPayload(db, {
    generated_at_utc: '2026-12-02T17:00:00Z',
    primary_variant: 'M0',
    markets: { US: { asof_date: usDate, n_scored: 10, regime_detail: {}, variants: {}, leaderboard: [], watchlist_eval: [] } },
  }), /有效评分股数不足/);

  const samplePayload = {
    generated_at_utc: '2026-12-02T17:00:00Z',
    primary_variant: 'M0',
    markets: {
      US: {
        asof_date: usDate,
        bench_index: 3247,
        primary_variant: 'M0',
        weight_scheme: 'composite_cat_balanced',
        scheduled_rebalance: true,
        bars_until_rebalance: 0,
        rebalance_every: 20,
        min_hold_bars: 40,
        max_slots: 10,
        entry_rank_cap: 25,
        buffer_rank_cap: 50,
        catastrophe_stop_pct: 0.18,
        n_scored: 460,
        equity: 100000,
        regime_detail: { bench_close: 739.05, bench_ma50: 755.9, bench_ma200: 733.9, vix: 19.2, us5y: 4.89, dxy: 104.7, m0_allow_entry: true, m1_allow_entry: true, m2_allow_entry: true, m2_macro_scale: 1.0 },
        variants: {
          M0: { allow_entry: true, macro_scale: 1.0, sells: [], buys: [{ symbol: 'AAPL', action: 'BUY', reason: 'mf_rank_entry', rank: 1, score: 2.21, close: 330, buy_low: 316.8, buy_high: 338.25, stop_price: 270.6, suggested_weight_pct: 9.6, suggested_shares: 29 }], holds: [] },
          M1: { allow_entry: true, macro_scale: 1.0, sells: [], buys: [{ symbol: 'AAPL', action: 'BUY', reason: 'mf_rank_entry', rank: 1, score: 2.21, close: 330, buy_low: 316.8, buy_high: 338.25, stop_price: 270.6, suggested_weight_pct: 9.6, suggested_shares: 29 }], holds: [] },
          M2: { allow_entry: true, macro_scale: 1.0, sells: [], buys: [{ symbol: 'AAPL', action: 'BUY', reason: 'mf_rank_entry', rank: 1, score: 2.21, close: 330, buy_low: 316.8, buy_high: 338.25, stop_price: 270.6, suggested_weight_pct: 9.6, suggested_shares: 29 }], holds: [] },
        },
        leaderboard: [
          { rank: 1, symbol: 'AAPL', score: 2.21, close: 330, above_ma100: true, rsi6: 60.5, buy_low: 316.8, buy_high: 338.25, stop_price: 270.6, in_watchlist: true, in_position: false },
        ],
        symbol_eval: [
          {
            symbol: 'AAPL', covered: true, in_canonical: true, out_of_index_projected: false,
            in_watchlist: true, in_position: false, in_radar_queue: false, shares: 0,
            rank: 1, score: 2.21, close: 330, above_ma100: true, buy_low: 316.8, buy_high: 338.25,
            stop_price: 270.6, hold_bars: 0, dist_to_stop_pct: null, rsi6_ref: 60.5,
            variants: {
              M0: { action: 'BUY', reason: 'mf_rank_entry', suggested_shares: 29, suggested_weight_pct: 9.6, gate_open: true, macro_scale: 1.0 },
              M1: { action: 'BUY', reason: 'mf_rank_entry', suggested_shares: 29, suggested_weight_pct: 9.6, gate_open: true, macro_scale: 1.0 },
              M2: { action: 'BUY', reason: 'mf_rank_entry', suggested_shares: 29, suggested_weight_pct: 9.6, gate_open: true, macro_scale: 1.0 },
            },
          },
          {
            symbol: 'WTW', covered: true, in_canonical: true, out_of_index_projected: false,
            in_watchlist: false, in_position: false, in_radar_queue: true, shares: 0,
            rank: 188, score: -0.05, close: 310, above_ma100: true, buy_low: 297.6, buy_high: 317.75,
            stop_price: 254.2, hold_bars: 0, dist_to_stop_pct: null, rsi6_ref: 51.0,
            variants: {
              M0: { action: 'WAIT', reason: 'rank_outside_entry(#188>25)', suggested_shares: 0, suggested_weight_pct: 0, gate_open: true, macro_scale: 1.0 },
              M1: { action: 'WAIT', reason: 'rank_outside_entry(#188>25)', suggested_shares: 0, suggested_weight_pct: 0, gate_open: true, macro_scale: 1.0 },
              M2: { action: 'WAIT', reason: 'rank_outside_entry(#188>25)', suggested_shares: 0, suggested_weight_pct: 0, gate_open: true, macro_scale: 1.0 },
            },
          },
          {
            symbol: 'SMALL', covered: false, in_canonical: false, out_of_index_projected: false,
            in_watchlist: false, in_position: false, in_radar_queue: true, shares: 0,
            reason: 'insufficient_factor_coverage', close: 15, rsi6_ref: 45, variants: {},
          },
        ],
        watchlist_eval: [
          {
            symbol: 'AAPL', covered: true, out_of_index_projected: false, in_watchlist: true, in_position: false,
            shares: 0, rank: 1, score: 2.21, close: 330, above_ma100: true, buy_low: 316.8, buy_high: 338.25,
            stop_price: 270.6, hold_bars: 0, dist_to_stop_pct: null, rsi6_ref: 60.5,
            variants: {
              M0: { action: 'BUY', reason: 'mf_rank_entry', suggested_shares: 29, suggested_weight_pct: 9.6, gate_open: true, macro_scale: 1.0 },
              M1: { action: 'BUY', reason: 'mf_rank_entry', suggested_shares: 29, suggested_weight_pct: 9.6, gate_open: true, macro_scale: 1.0 },
              M2: { action: 'BUY', reason: 'mf_rank_entry', suggested_shares: 29, suggested_weight_pct: 9.6, gate_open: true, macro_scale: 1.0 },
            },
          },
        ],
      },
      HK: {
        asof_date: hkDate,
        bench_index: 2934,
        primary_variant: 'M0',
        weight_scheme: 'composite_ew',
        scheduled_rebalance: false,
        bars_until_rebalance: 6,
        rebalance_every: 20,
        min_hold_bars: 20,
        max_slots: 4,
        entry_rank_cap: 8,
        buffer_rank_cap: 10,
        catastrophe_stop_pct: 0.18,
        n_scored: 101,
        equity: 780000,
        regime_detail: { bench_close: 22.96, bench_ma50: 24.14, bench_ma200: 25.33, vix: 21.9, us5y: 4.76, dxy: 104.4, m0_allow_entry: true, m1_allow_entry: false, m2_allow_entry: false, m2_macro_scale: 1.0 },
        variants: {
          M0: { allow_entry: true, macro_scale: 1.0, sells: [{ symbol: '00960', action: 'SELL', reason: 'catastrophe_stop', shares: 5000, close: 3.8, stop_price: 8.41, hold_bars: 338, rank: 100, score: -1.48 }], buys: [], holds: [] },
          M1: { allow_entry: false, macro_scale: 1.0, sells: [{ symbol: '00960', action: 'SELL', reason: 'catastrophe_stop', shares: 5000, close: 3.8, stop_price: 8.41, hold_bars: 338, rank: 100, score: -1.48 }], buys: [], holds: [] },
          M2: { allow_entry: false, macro_scale: 1.0, sells: [{ symbol: '00960', action: 'SELL', reason: 'catastrophe_stop', shares: 5000, close: 3.8, stop_price: 8.41, hold_bars: 338, rank: 100, score: -1.48 }], buys: [], holds: [] },
        },
        leaderboard: [
          { rank: 1, symbol: '00992', score: 2.02, close: 24.3, above_ma100: false, rsi6: 55.1, buy_low: 23.33, buy_high: 24.91, stop_price: 19.93, ccass_pct: 8.11, ccass_d20: -0.54, in_watchlist: false, in_position: false },
        ],
        watchlist_eval: [
          {
            symbol: '00960', covered: true, out_of_index_projected: false, in_watchlist: false, in_position: true,
            shares: 5000, rank: 100, score: -1.48, close: 3.8, above_ma100: false, buy_low: 3.65, buy_high: 3.9,
            stop_price: 8.41, hold_bars: 338, dist_to_stop_pct: -54.8, rsi6_ref: 35.2, ccass_pct: 12.1, ccass_d20: 0.2,
            variants: {
              M0: { action: 'SELL', reason: 'catastrophe_stop(-18%)', suggested_shares: 5000, suggested_weight_pct: 0, gate_open: true, macro_scale: 1.0 },
              M1: { action: 'SELL', reason: 'catastrophe_stop(-18%)', suggested_shares: 5000, suggested_weight_pct: 0, gate_open: false, macro_scale: 1.0 },
              M2: { action: 'SELL', reason: 'catastrophe_stop(-18%)', suggested_shares: 5000, suggested_weight_pct: 0, gate_open: false, macro_scale: 1.0 },
            },
          },
        ],
      },
    },
  };

  // 2. Idempotent ingest
  const r1 = ingestQuantMfPayload(db, samplePayload);
  const r2 = ingestQuantMfPayload(db, samplePayload);
  assert.equal(r1.ok, true);
  assert.equal(r2.ingested.US.runId, r1.ingested.US.runId);

  // 3. Summary & lookup (including full-section quant_mf_symbol_eval + radar coverage)
  const sum = getQuantMfSummary(db);
  assert.equal(sum.markets.US.nScored, 460);
  assert.equal(sum.markets.US.radarEvalCoverage.total, 2);
  assert.equal(sum.markets.US.radarEvalCoverage.covered, 1);
  assert.equal(sum.markets.US.leaderboard[0].variants.M0.action, 'BUY');
  assert.equal(sum.markets.US.leaderboard[0].variants.M0.reasonZh, '多因子排名前列，满足入场条件');
  assert.equal(sum.markets.HK.variants.M1.allow_entry, false);

  const aaplEval = getQuantMfSymbolDecision(db, 'US', 'AAPL');
  assert.equal(aaplEval.covered, true);
  assert.equal(aaplEval.variants.M0.action, 'BUY');

  const wtwEval = getQuantMfSymbolDecision(db, 'US', 'WTW');
  assert.equal(wtwEval.covered, true);
  assert.equal(wtwEval.inRadarQueue, true);
  assert.equal(wtwEval.rank, 188);
  assert.match(wtwEval.variants.M0.reasonZh, /入场门槛外/);

  const smallEval = getQuantMfSymbolDecision(db, 'US', 'SMALL');
  assert.equal(smallEval.covered, false);
  assert.equal(smallEval.reasonZh, '缺 SEC 财报因子（有效因子不足 3/6）');
  assert.equal(formatQuantReasonZh('below_min_dollar_vol20'), '近 20 日成交额低于流动性门槛');

  // 4. Strategy router: covered M0 primary vs uncovered fallback vs ETF fallback
  const dCovered = applyQuantMfStrategyDecision({
    db, decision: { zones: {} }, analysis: { symbol: 'AAPL', currentPrice: 330 },
    market: 'US', symUpper: 'AAPL', position: { shares: 0 }, liveQuote: { price: 330 },
    riskConfig: { accountSize: 720000 }, commonEquityOk: true, isLeveragedPair: false,
  });
  assert.equal(dCovered.algorithm.isFallback, false);
  assert.equal(dCovered.algorithm.id, 'quant-mf-us-m0');
  assert.equal(dCovered.executionAction, 'OPEN');
  assert.equal(dCovered.quantMf.variants.M1.action, 'BUY');

  const dSell = applyQuantMfStrategyDecision({
    db, decision: { zones: {} }, analysis: { symbol: '00960', currentPrice: 3.8 },
    market: 'HK', symUpper: '00960', position: { shares: 5000 }, liveQuote: { price: 3.8 },
    riskConfig: { accountSize: 720000 }, commonEquityOk: true, isLeveragedPair: false,
  });
  assert.equal(dSell.algorithm.isFallback, false);
  assert.equal(dSell.executionAction, 'CLOSE');
  assert.equal(dSell.recommendedShares, 5000);

  const dFallback = applyQuantMfStrategyDecision({
    db, decision: { executionAction: 'NONE', zones: {} }, analysis: { symbol: '688825', currentPrice: 20 },
    market: 'CN', symUpper: '688825', position: { shares: 0 }, liveQuote: { price: 20 },
    riskConfig: { accountSize: 720000 }, commonEquityOk: false, isLeveragedPair: false,
  });
  assert.equal(dFallback.algorithm.isFallback, true);
  assert.equal(dFallback.algorithm.id, 'legacy-arbiter-v6');

  // 5. Radar trade plan uses Quant primary when covered (canonical non-leaderboard WTW & leaderboard AAPL)
  const rtp = buildRadarTradePlan(db, { market: 'US', symbol: 'AAPL', liveQuote: { price: 330, quoteTs: Date.now() } });
  assert.equal(rtp.available, true);
  assert.equal(rtp.algorithm.id, 'quant-mf-us-m0');
  assert.equal(rtp.buyLow, 316.8);
  assert.equal(rtp.stopLoss, 270.6);

  const rtpWtw = buildRadarTradePlan(db, { market: 'US', symbol: 'WTW', liveQuote: { price: 310, quoteTs: Date.now() } });
  assert.equal(rtpWtw.available, true);
  assert.equal(rtpWtw.algorithm.id, 'quant-mf-us-m0');
  assert.equal(rtpWtw.quantMf.rank, 188);

  // 6. MCP routes expose quant_mf_*
  let mcpBody = null;
  await registerMcpRoutes(
    { method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    { writeHead() {}, end(raw) { mcpBody = JSON.parse(raw); } },
    '/mcp', new URL('http://localhost/mcp'),
    async () => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    {
      getWatchlist: () => [], getLatestAnalysis: () => ({}), getStockPositions: () => [],
      getStockSignalAudit: () => [], getAlertAudit: () => [], getRadarTopCandidates: () => [],
      getRadarCandidateDetail: () => null, getRadarRunHistory: () => [], getRadarScanStats: () => ({}),
      listRadarDossiers: () => [], getRadarDossierDetail: () => null, listRadarOpportunities: () => [],
      listRadarResearchQueue: () => ({ items: [] }),
      getRsi6State: () => ({}), getRsi6Events: () => ({}), getRsi6SymbolDetail: () => ({}),
      getQuantMfSummary: () => getQuantMfSummary(db),
    },
  );
  const toolNames = mcpBody.result.tools.map(t => t.name);
  assert.ok(toolNames.includes('quant_mf_summary'));
  assert.ok(toolNames.includes('quant_mf_signals'));
  assert.ok(toolNames.includes('quant_mf_leaderboard'));
  assert.ok(toolNames.includes('rsi6_state'));

  db.close();
  console.log('[PASS] quant-mf-bridge-check passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
