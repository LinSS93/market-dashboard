// C9: MCP 只读接口与 RSI6 扫描查询闭环回归校验
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { registerMcpRoutes } from '../src/mcp_server.mjs';
import {
  loadPersistedOversoldBuckets,
  getRsi6State,
  getRsi6Events,
  getRsi6SymbolDetail,
} from '../rsi6/scanner.mjs';

const dir = mkdtempSync(join(tmpdir(), 'mcp-rsi6-check-'));
const dbPath = join(dir, 'rsi6-live-scanner.db');

function isoDaysAgo(baseDate, offset) {
  const d = new Date(`${baseDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - offset);
  return d.toISOString().slice(0, 10);
}

async function callMcp(method, params, deps) {
  let status = 0;
  let body = null;
  await registerMcpRoutes(
    { method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    {
      writeHead(code) { status = code; },
      end(raw) { body = raw ? JSON.parse(raw) : null; },
    },
    '/mcp',
    new URL('http://localhost/mcp'),
    async () => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    deps,
  );
  return { status, body };
}

try {
  const db = new Database(dbPath);
  db.exec(`
    CREATE TABLE rsi6_scanner_symbols (
      market TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT,
      market_cap REAL, listing_date TEXT,
      active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL,
      history_attempt_at INTEGER, retry_after INTEGER, history_error TEXT,
      PRIMARY KEY (market, symbol)
    );
    CREATE TABLE rsi6_scanner_daily_bars (
      market TEXT NOT NULL, symbol TEXT NOT NULL, date TEXT NOT NULL, close REAL NOT NULL, volume REAL,
      source TEXT NOT NULL, fetched_at INTEGER NOT NULL,
      PRIMARY KEY (market, symbol, date)
    );
    CREATE TABLE rsi6_scanner_state (
      market TEXT NOT NULL, symbol TEXT NOT NULL, is_oversold INTEGER NOT NULL DEFAULT 0,
      last_rsi6 REAL, last_price REAL, last_price_date TEXT, last_quote_time TEXT,
      last_scan_at INTEGER NOT NULL, PRIMARY KEY (market, symbol)
    );
    CREATE TABLE rsi6_scanner_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE rsi6_scanner_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      market TEXT NOT NULL, symbol TEXT NOT NULL, name TEXT,
      event TEXT NOT NULL, rsi6 REAL, price REAL, as_of_date TEXT,
      threshold REAL, emitted_at INTEGER NOT NULL
    );
  `);

  const now = Date.now();
  db.prepare(`INSERT INTO rsi6_scanner_settings(key,value,updated_at) VALUES('threshold','20',?)`).run(now);
  const insSym = db.prepare(`INSERT INTO rsi6_scanner_symbols(market,symbol,name,market_cap,listing_date,active,updated_at) VALUES(?,?,?,?,?,1,?)`);
  insSym.run('US', 'SNDK', '闪迪', 210_000_000_000, '2018-01-01', now);
  insSym.run('US', 'AAPL', '苹果', 4_000_000_000_000, '1980-12-12', now);
  insSym.run('HK', '00700', '腾讯控股', 4_200_000_000_000, '2004-06-16', now);

  const insBar = db.prepare(`INSERT INTO rsi6_scanner_daily_bars(market,symbol,date,close,volume,source,fetched_at) VALUES(?,?,?,?,?,?,?)`);
  for (let i = 64; i >= 0; i--) {
    const dt = isoDaysAgo('2026-11-27', i);
    const sndkClose = i === 0 ? 77.65 : (i <= 5 ? 100 - (5 - i) * 3 : 100);
    insBar.run('US', 'SNDK', dt, sndkClose, 5_000_000, 'tencent_fqkline', now);
    insBar.run('US', 'AAPL', dt, 350 + (i % 4), 25_000_000, 'tencent_fqkline', now);
    insBar.run('HK', '00700', dt, i === 0 ? 410 : 425, 18_000_000, 'tencent_fqkline', now);
  }

  const insState = db.prepare(`INSERT INTO rsi6_scanner_state(market,symbol,is_oversold,last_rsi6,last_price,last_price_date,last_quote_time,last_scan_at) VALUES(?,?,?,?,?,?,?,?)`);
  insState.run('US', 'SNDK', 1, 8.23, 77.65, '2026-11-27', '2026-11-27 22:45:00', now - 10_000);
  insState.run('US', 'AAPL', 0, 63.47, 353, '2026-11-27', '2026-11-27 22:45:00', now - 10_000);
  insState.run('HK', '00700', 1, 14.5, 410, '2026-11-27', '2026-11-27 16:08:00', now - 3_600_000);

  const insEv = db.prepare(`INSERT INTO rsi6_scanner_events(market,symbol,name,event,rsi6,price,as_of_date,threshold,emitted_at) VALUES(?,?,?,?,?,?,?,?,?)`);
  insEv.run('US', 'SNDK', '闪迪', 'crossed_below', 8.23, 77.65, '2026-11-27', 20, now - 5_000);
  insEv.run('HK', '00700', '腾讯控股', 'recovered_above', 21.3, 418, '2026-11-26', 20, now - 86_400_000);

  const persisted = loadPersistedOversoldBuckets(db, { markets: ['US', 'HK'], threshold: 20 });
  assert.equal(persisted.buckets.US.items.length, 1);
  assert.equal(persisted.buckets.US.items[0].symbol, 'SNDK');
  assert.ok(persisted.buckets.US.items[0].avgDollarVolume20 > 20_000_000);
  assert.equal(persisted.buckets.HK.items.length, 1);
  assert.equal(persisted.buckets.HK.items[0].symbol, '00700');
  db.close();

  const deps = {
    getWatchlist: () => [],
    getLatestAnalysis: () => ({}),
    getStockPositions: () => [],
    getStockSignalAudit: () => [],
    getAlertAudit: () => [],
    getRadarTopCandidates: async () => [],
    getRadarCandidateDetail: async () => null,
    getRadarRunHistory: async () => [],
    getRadarScanStats: async () => [],
    listRadarDossiers: async () => [],
    getRadarDossierDetail: async () => null,
    listRadarOpportunities: async () => [],
    listRadarResearchQueue: async () => [],
    getRsi6State: args => getRsi6State({ ...args, cacheDbPath: dbPath }),
    getRsi6Events: args => getRsi6Events({ ...args, cacheDbPath: dbPath }),
    getRsi6SymbolDetail: args => getRsi6SymbolDetail({ ...args, cacheDbPath: dbPath }),
  };

  const listResp = await callMcp('tools/list', {}, deps);
  assert.equal(listResp.status, 200);
  const toolNames = listResp.body.result.tools.map(t => t.name);
  assert.equal(toolNames.length, 19, 'MCP exposes 19 read-only tools');
  assert.ok(toolNames.includes('rsi6_state'));
  assert.ok(toolNames.includes('rsi6_events'));
  assert.ok(toolNames.includes('rsi6_symbol_detail'));
  assert.ok(toolNames.includes('quant_mf_summary'));
  assert.ok(toolNames.includes('quant_mf_signals'));
  assert.ok(toolNames.includes('quant_mf_leaderboard'));

  const stateAll = await callMcp('tools/call', { name: 'rsi6_state', arguments: {} }, deps);
  const stateAllJson = JSON.parse(stateAll.body.result.content[0].text);
  assert.equal(stateAll.body.result.isError, false);
  assert.equal(stateAllJson.totalOversold, 2);
  assert.deepEqual(stateAllJson.currentOversold.map(x => x.symbol), ['SNDK', '00700']);

  const stateDeep = await callMcp('tools/call', { name: 'rsi6_state', arguments: { market: 'HK', max_rsi6: 15 } }, deps);
  const stateDeepJson = JSON.parse(stateDeep.body.result.content[0].text);
  assert.equal(stateDeepJson.currentOversold.length, 1);
  assert.equal(stateDeepJson.currentOversold[0].symbol, '00700');

  const eventsResp = await callMcp('tools/call', { name: 'rsi6_events', arguments: { event: 'crossed_below' } }, deps);
  const eventsJson = JSON.parse(eventsResp.body.result.content[0].text);
  assert.equal(eventsJson.count, 1);
  assert.equal(eventsJson.events[0].symbol, 'SNDK');

  const hkDetail = await callMcp('tools/call', { name: 'rsi6_symbol_detail', arguments: { symbol: '700' } }, deps);
  const hkDetailJson = JSON.parse(hkDetail.body.result.content[0].text);
  assert.equal(hkDetail.body.result.isError, false);
  assert.equal(hkDetailJson.found, true);
  assert.equal(hkDetailJson.market, 'HK');
  assert.equal(hkDetailJson.symbol, '00700');
  assert.equal(hkDetailJson.recentBars.length, 10);

  const invalidMkt = await callMcp('tools/call', { name: 'rsi6_state', arguments: { market: 'CN' } }, deps);
  assert.equal(invalidMkt.body.result.isError, true);

  console.log('[PASS] mcp-rsi6-check (19 tools, persisted buckets, state/events/detail, validation)');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
