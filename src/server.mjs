import { serveMacro } from './macro_board.mjs';
// 稳定前端服务器：从磁盘提供看板页面 + echarts。
// 职责：
//  1) 股票监控看板：完整本地化，所有 /stock* 请求交由 ./stock_engine.mjs 处理
//     （watchlist/positions 走 SQLite，snapshot/analysis/extended 走腾讯/雅虎，不再依赖 3456 幽灵后端）。
//  2) 大额期权异动：服务端用 curl 子进程抓取 CBOE 免费延迟期权链（node 直连外网被沙箱拦截，
//     故走 curl 子进程），计算 vol/OI 突增 + 大额名义金额，提供给看板。
import http from 'http';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'node:url';
import { RadarQueryProcess } from './radar_query_process.mjs';
import { getRadarDb as initializeRadarDb } from './radar_schema.mjs';
import { exec, execSync } from 'child_process';
import { Worker } from 'node:worker_threads';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const DashboardActions = require('../app/action-taxonomy.cjs');

// 异步 exec（非阻塞），用于空头数据等慢速抓取场景，避免 execSync 冻结 Node 事件循环
function execAsync(cmd, opts = {}) {
  return new Promise((resolve, reject) => {
    exec(cmd, opts, (err, stdout) => { if (err) reject(err); else resolve(stdout); });
  });
}
import { stockHandler, initStockEngine, getWatchlist, getLatestAnalysis, getStockPositions, getStockSignalAudit, getAlertAudit, recordRuntimeMetric, getRuntimeMetrics, getSystemSetting, setSystemSetting, transitionsOnly, createDatabaseBackup, getBackupStatus, verifyDatabaseBackup, restoreDatabaseBackup, getMarketStateFor, getHistoricalAnalysisForDate, getEarningsPolicy, executeRadarDirectBuy, SIGNAL_ENGINE_VERSION } from './stock_engine.mjs';
import { buildRadarTradePlan } from './radar_trade_plan.mjs';
import { getTrackerPositions, recordTrackerSignalAudit, getTrackerSignalAudit, recordTrackerFxDaily, recordTrackerUnderlyingClose, getTrackerDailyContext, recordTrackerPremiumDaily, getTrackerPremiumBands, recordTrackerIntradayHistory, getTrackerIntradayHistory, pruneTrackerIntradayHistory, importLegacyTrackerHistory, importTrackerFxRows, getTrackerFxCoverage, getTrackerNavAudit, getTrackerCalibrationStatus, getPremiumDistribution, importTrackerPairs, migrateLegacyTrackerPairs, getTrackerPairs, addTrackerPair, updateTrackerPairCost, autoVerifyTrackerProducts, getProductEntryStatus, deleteTrackerPair, reorderTrackerPairs, getTrackerNavAnchor, getTrackerCloseOnDate, getTrackerFxCloseOnDate } from './tracker_engine.mjs';
import { getPersonalCalibration, minimumEconomicShares, setKrwPerUsd } from './personal_calibration.mjs';
import { fetchQuote, fetchFxPair, probeQuote } from './quote.mjs'; // 共享行情层：与 /stock 看板共用进程内缓存，避免同标的重复抓取
import { getFxRates } from './fx_rate.mjs';
import { evaluateTrackerSignal, providerIsoDate } from './tracker_signal.mjs';
import { getAllMarketStatus, lastCompletedTradingDate } from './market_calendar.mjs';
import { getNewsArticles, getNewsStatus, refreshNewsSources, scheduleNewsIngestion } from './news_ingest.mjs';
import { getAllGroups } from './grouping.mjs';
import { runWeeklyReportIfDue } from './radar_weekly_report.mjs';
import { produceScreenerDossiersForRun, backfillScreenerForRecentRuns, isScreenerEnabledForMarket } from './radar_screener_producer.mjs';
import { refreshAllBenchmarkBars } from './radar_benchmark_bars.mjs';
// 机会雷达只运行 V2；历史财务归档只由显式迁移命令处理。
import { scheduleRadar, startAutoAssetAuditLoop, getSchedulerState as getRadarSchedulerState } from './radar_scheduler.mjs';
import {
  runScan as runRadarScan,
  getScanRuntimeStatus as getRadarScanRuntimeStatus,
  reconcileNonTradingDayScanJobs,
} from './radar_scanner.mjs';
import { getTopCandidates as getRadarTopCandidates, getCandidateDetail as getRadarCandidateDetail, getRunHistory as getRadarRunHistory, listDossiers as listRadarDossiers, getDossierDetail as getRadarDossierDetail, listOpportunities as listRadarOpportunities, getDossiersBySymbol as getRadarDossiersBySymbol, getV2Kline as getRadarKline, dismissSymbol as dismissRadarSymbol, restoreSymbol as restoreRadarSymbol, listDismissedSymbols as listRadarDismissedSymbols, setAssetAudit as setRadarAssetAudit } from './radar_query_api.mjs';
import { produceEventDossiers, linkObservationsForMarket, linkObservationsForRun, reconcilePendingRuns } from './radar_dossier_producer.mjs';
import { produceEventFacts } from './radar_event_facts_producer.mjs';
import { getRadarDb } from './radar_schema.mjs';
import { forwardReview } from './stock_engine.mjs';
import { produceTrendForRunIfEnabledAsync, fullTrendReconcileAsync, isTrendEnabledForMarket } from './radar_trend_producer.mjs';
import { produceFundamentalDossiers, isFundamentalEnabledForMarket } from './radar_fundamental_producer.mjs';
import { getV2FinancialHistory } from './radar_financial_store.mjs';
import { backfillPendingDossierOutcomes, updateMaturedDossierOutcomes, backfillMissingDossierOutcomes, processDueDossierReviews } from './radar_dossier_outcomes.mjs';
import { processDossierEvaluations } from './radar_dossier_evaluator.mjs';
import { enqueueBackgroundTask, enqueueMaintenanceTask, enqueueAnalyticsTask, enqueueIngestionTask, getBackgroundTaskStatus } from './background_tasks.mjs';
import { refreshEarningsCalendar, getNextEarnings, getAllUpcomingEarnings, getEarningsCalendarStatus, startEarningsCalendarScheduler, summarizeEarningsProximity } from './earnings_calendar.mjs';
import { startTrackerOfficialNavScheduler, getTrackerOfficialNav, getTrackerOfficialNavRecent, runTrackerCalibration, calibrateTrackerManualNav } from './hkex_li_nav.mjs';
import { refreshFxRates, getFxStatus } from './fx_rate.mjs';
import { getIndexBarSnapshot } from './market_index_bar.mjs';
import { buildStockDataHealth } from './stock_data_health.mjs';
import {
  maybeAlert, checkStockAlerts,
  loadAlertLog, loadAlertState,
  saveAlertState, saveAlertSettings,
  saveLegacyAlertSettings,
  setControlSettingsGetter, setPersistControlSettingsFn,
  registerAlertRoutes,
  getAlertSettings, setAlertSettings,
  feishuIntegrationStatus,
  pushFeishu,
  etfAlertPrimed,
  sendRadarDigest,
} from './alert_engine.mjs';
import { registerMcpRoutes } from './mcp_server.mjs';
import { startRsi6, serveRsi6, getRsi6State, getRsi6Events, getRsi6SymbolDetail } from '../rsi6/scanner.mjs';
import { getQuantMfSummary, ingestQuantMfPayload, runQuantMfPipeline } from './quant_mf_bridge.mjs';
import { startQuantScheduler } from './quant_scheduler.mjs';
// 兼容直接导入 server.mjs 的测试/开发入口。正式入口会在业务模块求值前加载运行时配置；
// 此处调用保持幂等，但不再承担正式启动顺序保证。
import { applyRadarRuntimeConfig } from './radar_runtime_config.mjs';
applyRadarRuntimeConfig();

const FRONT_PORT = 8080;
const FRONT_HOST = String(process.env.DASHBOARD_HOST || '127.0.0.1').trim() || '127.0.0.1';
const APP_DIR = path.join(process.cwd(), 'app');

// The dashboard is intentionally unauthenticated on the trusted LAN.  Keep
// same-origin protection for state-changing browser requests; this is CSRF
// protection, not a login/session mechanism.
function isStateChangingMethod(method) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(String(method || '').toUpperCase());
}

function isSameOriginRequest(req) {
  const origin = String(req?.headers?.origin || '').trim();
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === String(req?.headers?.host || '') && (parsed.protocol === 'https:' || parsed.protocol === 'http:');
  } catch {
    return false;
  }
}

// Apply schema changes once in the owner process before the read-only child opens it.
initializeRadarDb();
const radarReadOptions={dbPath:fileURLToPath(new URL('./data/market_data.db',import.meta.url))};
const radarQueries = new RadarQueryProcess(radarReadOptions);
// Status must not wait behind a cold queue query; two bounded processes at most.
const radarStatusQueries = new RadarQueryProcess(radarReadOptions);
const invalidateRadarQueries=()=>{radarQueries.invalidate();radarStatusQueries.invalidate();};
const getRadarScanStats = () => radarStatusQueries.query('stats');
const listRadarResearchQueue = (options) => radarQueries.query('queue',{...options,discovery:true,_fxSnapshot:getFxRates()});
const getRadarDigestData = (market) => radarQueries.query('digest',{market,discovery:true});
process.once('exit',()=>{radarQueries.close();radarStatusQueries.close();});

// MCP 只读接口依赖注入：暴露给 mcp_server.mjs 的查询函数（全部只读，复用进程内缓存）。
const mcpDeps = {
  getWatchlist,
  getLatestAnalysis,
  getStockPositions,
  getStockSignalAudit,
  getAlertAudit,
  getRadarTopCandidates,
  getRadarCandidateDetail,
  getRadarRunHistory,
  getRadarScanStats,
  listRadarDossiers,
  getRadarDossierDetail,
  listRadarOpportunities,
  listRadarResearchQueue,
  getRsi6State,
  getRsi6Events,
  getRsi6SymbolDetail,
  getQuantMfSummary: () => getQuantMfSummary(getRadarDb()),
};
const LOGS_DIR = path.join(process.cwd(), 'logs');
// Bounded in-memory diagnostics; no per-stage SQLite writes.
const eventLoopDelay = monitorEventLoopDelay({resolution: 20});
eventLoopDelay.enable();
let eventLoopSample = null, trackerStageSample = null;
setInterval(()=>{
  eventLoopSample = {at:Date.now(),windowMs:10000,p95Ms:eventLoopDelay.percentile(95)/1e6,maxMs:eventLoopDelay.max/1e6};
  eventLoopDelay.reset();
},10000).unref();
const PERF_LOG_FILE = path.join(LOGS_DIR, 'perf.log'); // 慢请求(>=500ms)实时日志，便于实时排查

// /health version information: Git metadata is refreshed asynchronously only.
// Deployment metadata is preferred on a host without an authoritative .git checkout.
// It records the source revision and deployment time; local development falls back to .git.
let _healthGit = { hash:null, branch:null, dirty:null, commitTs:null };
let _healthGitRefreshInFlight = false;

// 启动时同步初始化 git 版本信息（确保 /health 首次请求就有值，不依赖异步 Promise resolve）
// 仅执行一次；之后 refreshHealthGitMetadata 会异步刷新（保持现有逻辑）
try {
  const _cwd = process.cwd();
  if (fs.existsSync(path.join(_cwd, '.git'))) {
    const _hash = execSync('git rev-parse --short HEAD', { cwd: _cwd, timeout: 2000 }).toString().trim();
    const _branch = execSync('git rev-parse --abbrev-ref HEAD', { cwd: _cwd, timeout: 2000 }).toString().trim();
    const _status = execSync('git status --porcelain', { cwd: _cwd, timeout: 2000 }).toString().trim();
    const _iso = execSync('git log -1 --format=%cI', { cwd: _cwd, timeout: 2000 }).toString().trim();
    const _commitTs = Date.parse(_iso);
    _healthGit = {
      hash: _hash || null,
      branch: _branch || null,
      dirty: _status.length > 0,
      commitTs: Number.isFinite(_commitTs) ? _commitTs : null,
    };
  }
} catch { /* 本地无 .git 或命令失败，保持 null，后续异步刷新兜底 */ }

function refreshHealthGitMetadata() {
  if (_healthGitRefreshInFlight) return;
  const cwd = process.cwd();
  // Prefer deployment metadata when it is present; otherwise read local Git metadata.
  const deployInfoPath = path.join(cwd, '.deploy-info.json');
  if (fs.existsSync(deployInfoPath)) {
    try {
      const raw = fs.readFileSync(deployInfoPath, 'utf8');
      // 去除可能的 UTF-8 BOM（PowerShell Out-File -Encoding UTF8 会添加，JSON.parse 无法处理）
      const info = JSON.parse(raw.replace(/^\uFEFF/, ''));
      _healthGit = {
        hash: info.hash || null,
        branch: info.branch || null,
        dirty: info.dirty || false,
        commitTs: Number.isFinite(info.commitTs) ? info.commitTs : null,
      };
      return;
    } catch {
      // 解析失败则继续回退到 .git
    }
  }
  // 回退：本地 .git 目录（开发环境）
  if (!fs.existsSync(path.join(cwd, '.git'))) return;
  _healthGitRefreshInFlight = true;
  Promise.all([
    execAsync('git rev-parse --short HEAD', { cwd, timeout:1000 }),
    execAsync('git rev-parse --abbrev-ref HEAD', { cwd, timeout:1000 }),
    execAsync('git status --porcelain', { cwd, timeout:1000 }),
    execAsync('git log -1 --format=%cI', { cwd, timeout:1000 }),
  ]).then(([hash, branch, status, iso]) => {
    const commitTs = Date.parse(String(iso).trim());
    _healthGit = {
      hash:String(hash).trim() || null,
      branch:String(branch).trim() || null,
      dirty:String(status).trim().length > 0,
      commitTs:Number.isFinite(commitTs) ? commitTs : null,
    };
  }).catch(() => {}).finally(() => { _healthGitRefreshInFlight = false; });
}
function getHealthPayload() {
  refreshHealthGitMetadata();
  return {
    ok: true,
    service: 'market-dashboard',
    port: FRONT_PORT,
    git: _healthGit,
    node: process.version,
    uptime: Math.floor(process.uptime() * 1000),
    ts: Date.now(),
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// ---------- 控制中心（controlSettings 为 alert/radar/news 共享；alert/radar-alert 函数已拆到 ./alert_engine.mjs） ----------
const ETF_TIERS = DashboardActions.tiers;
const STOCK_TIERS = ['OPEN', 'ADD', 'REDUCE', 'CLOSE'];
const ALL_TIERS = [...new Set([...ETF_TIERS, ...STOCK_TIERS])];
const DEFAULT_CONTROL_SETTINGS = {
  enabled:true,
  webhookEnabled:true,
  modules:{
    stock:{enabled:true,tiers:STOCK_TIERS.slice()},
    etf:{enabled:true,tiers:['PROBE','ADD','TRIM','EXIT']},
    // 机会雷达通知档位：risk=风险待核验, confirmed=多通道优先研究, new=新变化待验证。
    radar_v2:{enabled:false,tiers:['risk','confirmed','new']},
  },
};
const DEFAULT_ALERT_SETTINGS = {
  etfTiers: ['PROBE', 'ADD', 'TRIM', 'EXIT'],
  stockTiers: STOCK_TIERS.slice(),
  feishu: true,
};
const RADAR_TIERS = ['risk', 'confirmed', 'new'];
function normalizeRadarTiers(tiers) {
  const set = new Set(Array.isArray(tiers) ? tiers : []);
  return RADAR_TIERS.filter(t => set.has(t));
}
function normalizeStockTiers(tiers) {
  const legacy = { PROBE:'OPEN', TRIM:'REDUCE', EXIT:'CLOSE' };
  const allowed = new Set(STOCK_TIERS);
  const values = Array.isArray(tiers) ? tiers : STOCK_TIERS;
  return [...new Set(values.map(value => legacy[String(value || '').toUpperCase()] || String(value || '').toUpperCase()).filter(value => allowed.has(value)))];
}
function normalizeControlSettings(value={}, fallback=DEFAULT_CONTROL_SETTINGS) {
  const modules=value?.modules||{}, base=fallback?.modules||DEFAULT_CONTROL_SETTINGS.modules;
  return {
    enabled:typeof value.enabled==='boolean'?value.enabled:fallback.enabled!==false,
    webhookEnabled:typeof value.webhookEnabled==='boolean'?value.webhookEnabled:fallback.webhookEnabled!==false,
    modules:{
      stock:{enabled:typeof modules.stock?.enabled==='boolean'?modules.stock.enabled:base.stock?.enabled!==false,tiers:normalizeStockTiers(modules.stock?.tiers||base.stock?.tiers||DEFAULT_ALERT_SETTINGS.stockTiers)},
      etf:{enabled:typeof modules.etf?.enabled==='boolean'?modules.etf.enabled:base.etf?.enabled!==false,tiers:DashboardActions.normalizeTiers(modules.etf?.tiers||base.etf?.tiers||DEFAULT_ALERT_SETTINGS.etfTiers)},
      radar_v2:{enabled:typeof modules.radar_v2?.enabled==='boolean'?modules.radar_v2.enabled:base.radar_v2?.enabled!==false,tiers:normalizeRadarTiers(modules.radar_v2?.tiers||base.radar_v2?.tiers||RADAR_TIERS)},
    },
  };
}
const savedControl=getSystemSetting('control_center',null);
let controlSettings=normalizeControlSettings(savedControl.value||{
  webhookEnabled:getAlertSettings().feishu,
  modules:{stock:{tiers:getAlertSettings().stockTiers},etf:{tiers:getAlertSettings().etfTiers}},
});
let controlUpdatedAt=savedControl.updated_at||Date.now();
function syncLegacyAlertSettings() {
  setAlertSettings({
    stockTiers:controlSettings.modules.stock.tiers.slice(),
    etfTiers:controlSettings.modules.etf.tiers.slice(),
    feishu:controlSettings.webhookEnabled,
  });
  saveLegacyAlertSettings();
}
function persistControlSettings(next) {
  controlSettings=normalizeControlSettings(next,controlSettings);
  controlUpdatedAt=setSystemSetting('control_center',controlSettings).updated_at;
  syncLegacyAlertSettings();
  return controlSettings;
}
if(!savedControl.value)setSystemSetting('control_center',controlSettings);
syncLegacyAlertSettings();
let indexBarCache = null;              // { payload, ts } - 顶部大盘指数条端点缓存（5s TTL）

// ---------- 本地持久化存储 ----------
// 股票自选股/持仓现在由 ./stock_engine.mjs 统一管理（SQLite stock_watchlist / stock_positions），
// 本文件不再持有独立副本；期权异动扫描与信号提醒通过 getWatchlist()/getLatestAnalysis() 读取引擎数据。

// C4 配置化：tracker seed pair 从内联硬编码提取为顶部常量，便于维护。
//   首次启动且 tracker_pairs 表为空时使用；用户通过 UI 增删 pair 后持久化到 DB，不再回退到 seed。
const DEFAULT_SEED_TRACKER_PAIRS = Object.freeze([
  { etf: "07709", etf_market: "HK", underlying: "000660", underlying_market: "KR", fx_pair: "fx_skrwhkd", leverage: 2, label: "南方两倍做多海力士 / SK海力士", active: 1 },
  { etf: "07747", etf_market: "HK", underlying: "005930", underlying_market: "KR", fx_pair: "fx_skrwhkd", leverage: 2, label: "南方两倍做多三星 / 三星电子", active: 1 },
]);

// ---------- HTTP 工具 ----------
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e6) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', () => resolve(''));
  });
}
// ---------- 2x ETF 追踪看板（自建数据层，不再依赖 3456 幽灵后端） ----------
// 数据源（与 /stock 看板共用 fetchQuote 行情层）：
//   HK / US / CN → 新浪主源（hq.sinajs.cn）+ 腾讯备份（qt.gtimg.cn）
//   KR           → Naver 主源 + 腾讯备份
//   汇率         → 新浪外汇（hq.sinajs.cn），KRWHKD 缺失时用 USDKRW × USDHKD 交叉
// 溢价算法：用「正股自昨收的涨跌幅 × 杠杆」推算当前公允 NAV，再与 ETF 市价比，得到溢价 %（贴近券商口径）。
const TRK_PAIRS_FILE = path.join(APP_DIR, 'tracker_pairs.json');
const TRK_HISTORY_FILE = path.join(APP_DIR, 'tracker_history.json');
const TRK_TTL = 15000;

let trackerPairs = [];
const trkCache = new Map();    // id -> 最新 record

function loadTrackerStore() {
  try { const a = JSON.parse(fs.readFileSync(TRK_PAIRS_FILE, 'utf8')); migrateLegacyTrackerPairs(Array.isArray(a)?a:[]); } catch { migrateLegacyTrackerPairs([]); }
  autoVerifyTrackerProducts();
  trackerPairs = getTrackerPairs();
  // One-time import keeps existing visual history, then SQLite becomes the sole
  // writer. The JSON file is deliberately left untouched as a recoverable source.
  try { importLegacyTrackerHistory(JSON.parse(fs.readFileSync(TRK_HISTORY_FILE, 'utf8'))); } catch { importLegacyTrackerHistory({}); }
  pruneTrackerIntradayHistory(14);
}

async function curlText(url, opts = {}) {
  const t = opts.timeout || 12;
  const out = await execAsync(`curl -s -m ${t} -A "Mozilla/5.0" "${url}"`,
    { encoding: 'buffer', maxBuffer: 32 * 1024 * 1024, timeout: t * 1000 + 4000 });
  return out.toString('utf8');
}
async function backfillKnownTrackerFx(){
  const mapping={fx_skrwhkd:'KRWHKD=X'},pairs=[...new Set(trackerPairs.map(x=>x.fx_pair).filter(Boolean))],result=[];
  const covMap=new Map(getTrackerFxCoverage().map(x=>[x.fx_pair,x.count]));
  for(const fxPair of pairs){const symbol=mapping[fxPair];if(!symbol){result.push({fx_pair:fxPair,status:'unsupported'});continue;}try{
    const range=(covMap.get(fxPair)||0)>=100?'1mo':'2y';
    const raw=await curlText(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`,{timeout:20}),j=JSON.parse(raw),r=j?.chart?.result?.[0],times=r?.timestamp||[],closes=r?.indicators?.quote?.[0]?.close||[];
    const rows=times.map((ts,i)=>({date:new Date(Number(ts)*1000).toISOString().slice(0,10),close:Number(closes[i])})).filter(x=>x.close>0),count=importTrackerFxRows(fxPair,rows,'Yahoo historical');result.push({fx_pair:fxPair,status:'ok',count,range});
  }catch(e){result.push({fx_pair:fxPair,status:'error',error:e.message});}}
  console.log('[tracker-fx] historical backfill '+JSON.stringify(result));return result;
}

// ETF 报价：委托共享行情层 fetchQuote（与 /stock 看板共用进程内缓存，避免 07709/000660 等被重复抓取）
async function fetchEtf(market, code) {
  const q = await fetchQuote(market, code);
  if (!q || q.price == null) return null;
  const prev = (q.prevClose != null && isFinite(q.prevClose)) ? q.prevClose : q.price;
  return { price:q.price,prev,name:q.name||'',providerTime:q.providerTime||null,providerLagMinutes:q.providerLagMinutes??null,volume:q.volume??null,source:q.source||'Tencent Delayed',stale:!!q.stale||(getMarketStateFor(String(market).toUpperCase()).state==='open'&&q.providerLagMinutes>3),isRealtime:!!q.isRealtime };
}

async function fetchUnderlying(market, code) {
  // 统一走共享行情层 fetchQuote（港股/美股/韩股均支持），与 /stock 看板共用缓存，避开 Yahoo 限流
  const q = await fetchQuote(market, code);
  if (!q || q.price == null) return null;
  const prev = (q.prevClose != null && isFinite(q.prevClose)) ? q.prevClose : q.price;
  return { price:q.price,prev,name:q.name||'',cur:'',providerTime:q.providerTime||null,providerLagMinutes:q.providerLagMinutes??null,volume:q.volume??null,source:q.source||'Tencent Delayed',stale:!!q.stale||(getMarketStateFor(String(market).toUpperCase()).state==='open'&&q.providerLagMinutes>3),isRealtime:!!q.isRealtime };
}

function needsFx(pair) {
  const etfMarket = String(pair.etf_market || '').toUpperCase();
  const undMarket = String(pair.underlying_market || '').toUpperCase();
  return !!pair.fx_pair || (!!etfMarket && !!undMarket && etfMarket !== undMarket);
}

async function fetchPairFx(pair) {
  if (!needsFx(pair)) return { price: 1, prevClose: 1, source: null };
  const fxPair = pair.fx_pair || null;
  if (fxPair) {
    const direct = await fetchFxPair(fxPair);
    if (direct && isFinite(direct.price) && direct.price > 0 && isFinite(direct.prevClose) && direct.prevClose > 0) {
      return { price: direct.price, prevClose: direct.prevClose, source: fxPair };
    }
  }

  // 07709/07747 这类 HK ETF / KR 正股：若直接 KRW/HKD 源不可用，用 USDKRW 与 USDHKD 交叉计算。
  const etfMarket = String(pair.etf_market || '').toUpperCase();
  const undMarket = String(pair.underlying_market || '').toUpperCase();
  if (etfMarket === 'HK' && undMarket === 'KR') {
    const [usdkrw, usdhkd] = await Promise.all([fetchFxPair('fx_susdkrw'), fetchFxPair('fx_susdhkd')]);
    if (usdkrw && usdhkd
        && isFinite(usdkrw.price) && usdkrw.price > 0
        && isFinite(usdkrw.prevClose) && usdkrw.prevClose > 0
        && isFinite(usdhkd.price) && usdhkd.price > 0
        && isFinite(usdhkd.prevClose) && usdhkd.prevClose > 0) {
      return {
        price: usdhkd.price / usdkrw.price,
        prevClose: usdhkd.prevClose / usdkrw.prevClose,
        source: 'derived:fx_susdkrw+fx_susdhkd',
      };
    }
  }
  return null;
}

// ===== computePair 子函数（拆分自原 290 行超长函数） =====

// 1. 并行抓取 ETF / 正股 / 汇率
async function fetchPairData(pair) {
  const [etf, und, fx] = await Promise.all([
    fetchEtf(pair.etf_market, pair.etf),
    pair.underlying ? fetchUnderlying(pair.underlying_market, pair.underlying).catch(() => null) : Promise.resolve(null),
    fetchPairFx(pair)
  ]);
  return { etf, und, fx };
}

// 2. 推算 NAV + 溢价率
// 口径优先级：
//   1) 官方收盘 NAV（港交所披露易 tracker_official_nav）：命中即直接采用官方 NAV 与官方溢价，
//      navQuality='official' / navMethod='official_close'，premiumSource='official'。
//   2) 模型推算（官方未命中）：这是**以 ETF 市价为锚**的推算，不是官方净值。
//      单会话 nav = etf.prev × (1 + lev × undRet)，navMethod='single_session_price_anchor'；
//      多会话 nav = etfBaseClose × Πfactor，navMethod='daily_reset_with_fx'。
//      anchorPremium 记录锚点日 ETF 市价相对同日官方 NAV 的偏离（无官方值时 null），
//      用来量化"市价锚 vs 官方净值"带来的系统性误差。
function computeNav(pair, etf, und, fx, dailyContextPrebuilt = null, marketCtx = {}) {
  const etfMarket = String(pair.etf_market || 'HK').toUpperCase();
  const undMarket = pair.underlying_market ? String(pair.underlying_market).toUpperCase() : null;
  const etfPrice = etf ? etf.price : null;
  const undPrice = und ? und.price : null;
  let nav = null, premium = null, undRet = null, rawNav = null, rawPremium = null, calibrationDriftPct = 0;
  let navQuality = 'unavailable', navMethod = 'none', navSessions = 0, navAnchorDate = null;
  let underlyingStale = false, anchorPremium = null, anchorNav = null, premiumSource = 'none';
  // C1/C6: 统一使用市场本地交易日（修复美股跨北京时间午夜误切至次日）
  const quoteDate = providerIsoDate(etf?.providerTime, etfMarket);
  const underlyingIsoDate = providerIsoDate(und?.providerTime, undMarket);
  // C1/C6: 休市锁价保护：两地均已休市时优先采用交易所常规收盘正股与同日 FX 收盘，避免 Nextrade 盘后价或夜间 FX 波动制造假溢价
  let effectiveUndPrice = undPrice;
  let effectiveFxPrice = fx ? fx.price : null;
  if (marketCtx.etfOpen === false && marketCtx.undOpen === false && quoteDate) {
    if (pair.underlying && underlyingIsoDate === quoteDate) {
      const benchUnd = getTrackerCloseOnDate(pair.underlying, quoteDate, undMarket);
      if (benchUnd > 0) effectiveUndPrice = benchUnd;
    }
    if (pair.fx_pair) {
      const benchFx = getTrackerFxCloseOnDate(pair.fx_pair, quoteDate);
      if (benchFx > 0) effectiveFxPrice = benchFx;
    }
  }
  // 正股实时收益：官方 NAV 分支同样要提供给上游做极端波动判断，与 NAV 口径无关
  if (etf && und && fx && isFinite(und.prev) && und.prev > 0 && Number.isFinite(effectiveUndPrice)
      && isFinite(effectiveFxPrice) && effectiveFxPrice > 0 && isFinite(fx.prevClose) && fx.prevClose > 0) {
    undRet = (effectiveUndPrice * effectiveFxPrice) / (und.prev * fx.prevClose) - 1;
  }
  // 官方 NAV 优先：仅当 ETF 报价日期与官方披露日期同日时命中（盘中不命中，继续走模型）
  const official = quoteDate ? getTrackerOfficialNav(pair.id, quoteDate) : null;
  if (official && Number(official.nav) > 0) {
    nav = Number(official.nav);
    rawNav = nav;
    navQuality = 'official'; navMethod = 'official_close'; navSessions = 1; navAnchorDate = String(official.date);
    premiumSource = 'official';
    const officialPremium = Number(official.premium);
    premium = Number.isFinite(officialPremium) ? officialPremium
      : (etfPrice != null ? (etfPrice - nav) / nav * 100 : null);
    rawPremium = premium;
    return { etfPrice, undPrice: effectiveUndPrice, nav, rawNav, premium, rawPremium, calibrationDriftPct: 0, undRet, navQuality, navMethod, navSessions, navAnchorDate, underlyingStale, anchorPremium, anchorNav, premiumSource, anchorSource: 'official' };
  }
  // 官方 NAV 锚点（固定时段基准重置 + 多日复利 + 因果日均漂移补偿）
  let anchorSource = 'none';
  const resolveAnchor = () => {
    const stored = getTrackerNavAnchor(pair.id, quoteDate);
    if (stored && Number(stored.anchor_nav) > 0 && Number(stored.anchor_und) > 0 && Number(stored.anchor_fx) > 0) {
      const etfClose = Number(stored.anchor_etf_close);
      return {
        date: String(stored.anchor_date), nav: Number(stored.anchor_nav),
        und: Number(stored.anchor_und), fx: Number(stored.anchor_fx),
        etfClose: etfClose > 0 ? etfClose : null,
        driftPct: Number.isFinite(Number(stored.drift_pct)) ? Number(stored.drift_pct) : null,
      };
    }
    for (const row of getTrackerOfficialNavRecent(pair.id, 12)) {
      const date = String(row.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !quoteDate || date >= quoteDate) continue;
      const undClose = getTrackerCloseOnDate(pair.underlying, date, undMarket);
      if (!(undClose > 0)) continue;
      const fxClose = pair.fx_pair ? getTrackerFxCloseOnDate(pair.fx_pair, date) : 1;
      if (!(fxClose > 0)) continue;
      return { date, nav: Number(row.nav), und: undClose, fx: fxClose, etfClose: getTrackerCloseOnDate(pair.etf, date, etfMarket), driftPct: null };
    }
    return null;
  };
  if (etf && und && fx && quoteDate && Number.isFinite(effectiveUndPrice) && effectiveUndPrice > 0
      && isFinite(effectiveFxPrice) && effectiveFxPrice > 0) {
    const lev = Number(pair.leverage) || 2;
    let anchor = resolveAnchor();
    if (anchor && etf.prev > 0 && anchor.etfClose > 0) {
      const gapDays = (Date.parse(`${quoteDate}T00:00:00Z`) - Date.parse(`${anchor.date}T00:00:00Z`)) / 86400000;
      if (gapDays <= 5 && Math.abs(etf.prev / anchor.etfClose - 1) > 0.35) {
        anchor = null;
        anchorSource = 'split_guarded';
      }
    }
    if (anchor) {
      const dailyContext = dailyContextPrebuilt !== null
        ? dailyContextPrebuilt
        : getTrackerDailyContext(pair.etf, pair.underlying, pair.fx_pair, etf?.providerTime, effectiveUndPrice, effectiveFxPrice,
            und?.providerTime, { etfMarket, underlyingMarket: undMarket });
      underlyingStale = !!dailyContext.underlyingStale;
      const intermediate = (dailyContext?.underlyingRows || [])
        .filter(r => r.date > anchor.date && r.date < quoteDate && Number(r.close) > 0);
      const steps = [
        { date: anchor.date, close: anchor.und, fx: anchor.fx },
        ...intermediate.map(r => ({
          date: r.date,
          close: Number(r.close),
          fx: pair.fx_pair ? (Number(dailyContext?.fxByDate?.[r.date]) || getTrackerFxCloseOnDate(pair.fx_pair, r.date) || anchor.fx) : 1,
        })),
        { date: quoteDate, close: effectiveUndPrice, fx: effectiveFxPrice },
      ];
      let factor = 1;
      for (let i = 1; i < steps.length; i++) {
        const prevStep = steps[i - 1], curStep = steps[i];
        if (prevStep.close > 0 && curStep.close > 0 && prevStep.fx > 0 && curStep.fx > 0) {
          factor *= Math.max(0.01, 1 + lev * (curStep.close / prevStep.close - 1)) * (curStep.fx / prevStep.fx);
        }
      }
      navSessions = Math.max(1, steps.length - 1);
      const dailyDrift = Number.isFinite(anchor.driftPct) && anchor.driftPct !== 0
        ? anchor.driftPct / 100
        : (Number(pair.annual_cost_pct) > 0 ? Number(pair.annual_cost_pct) / 100 / 252 : 0);
      calibrationDriftPct = +(dailyDrift * 100).toFixed(4);
      rawNav = anchor.nav * factor;
      nav = rawNav / Math.pow(1 + dailyDrift, navSessions);
      navQuality = 'aligned'; navMethod = 'official_nav_anchor';
      navAnchorDate = anchor.date; anchorNav = anchor.nav; anchorSource = 'official';
      anchorPremium = anchor.etfClose > 0 ? (anchor.etfClose / anchor.nav - 1) * 100 : null;
      premiumSource = 'model';
      if (underlyingIsoDate && quoteDate !== underlyingIsoDate) {
        navQuality = 'date_mismatch'; navMethod = 'cross_market_stale_date'; underlyingStale = true;
      }
      if (rawNav > 0 && etfPrice != null) rawPremium = (etfPrice - rawNav) / rawNav * 100;
      if (nav > 0 && etfPrice != null) premium = (etfPrice - nav) / nav * 100;
      return { etfPrice, undPrice: effectiveUndPrice, nav, rawNav, premium, rawPremium, calibrationDriftPct, undRet, navQuality, navMethod, navSessions, navAnchorDate, underlyingStale, anchorPremium, anchorNav, premiumSource, anchorSource };
    }
  }
  if (etf && und && fx
      && isFinite(etf.prev) && etf.prev > 0
      && isFinite(und.prev) && und.prev > 0
      && isFinite(effectiveFxPrice) && effectiveFxPrice > 0
      && isFinite(fx.prevClose) && fx.prevClose > 0) {
    const lev = Number(pair.leverage) || 2;
    nav = etf.prev * (1 + lev * undRet);
    navQuality = 'aligned'; navMethod = 'single_session_price_anchor'; navSessions = 1;
    if (anchorSource === 'none') anchorSource = 'model_fallback';
    const dailyContext = dailyContextPrebuilt !== null
      ? dailyContextPrebuilt
      : getTrackerDailyContext(pair.etf, pair.underlying, pair.fx_pair,
          etf?.providerTime, effectiveUndPrice, effectiveFxPrice,
          und?.providerTime, { etfMarket, underlyingMarket: undMarket });
    underlyingStale = !!dailyContext.underlyingStale;
    const prevDatesKnown = dailyContext.etfPrevKlineDate != null && dailyContext.undPrevKlineDate != null;
    const prevDatesAligned = !prevDatesKnown || dailyContext.etfPrevKlineDate === dailyContext.undPrevKlineDate;
    const multiSessionTriggered = dailyContext.available && (dailyContext.sessions > 1 || (prevDatesKnown && !prevDatesAligned));
    if (multiSessionTriggered) {
      let factor = 1;
      const dailyCost = Number(pair.annual_cost_pct) > 0 ? Number(pair.annual_cost_pct)/100/252 : 0;
      for (let i = 1; i < dailyContext.underlyingPath.length; i++) {
        const prev = dailyContext.underlyingPath[i-1].close, cur = dailyContext.underlyingPath[i].close;
        const prevFx = dailyContext.fxByDate[dailyContext.underlyingPath[i-1].date] || 1;
        const curFx = dailyContext.fxByDate[dailyContext.underlyingPath[i].date] || 1;
        if (prev > 0 && cur > 0) factor *= Math.max(0.01, 1 + lev*((cur*curFx)/(prev*prevFx)-1)) * (1-dailyCost);
      }
      if (factor > 0 && dailyContext.etfBaseClose > 0) {
        nav = dailyContext.etfBaseClose * factor;
        navQuality = dailyContext.fxComplete ? 'cross_market_exact' : 'cross_market_approx';
        navMethod = dailyContext.fxComplete ? 'daily_reset_with_fx' : 'daily_reset_local_currency';
        navSessions = dailyContext.sessions;
        navAnchorDate = dailyContext.etfBaseDate;
      }
    }
    if (multiSessionTriggered && dailyContext.etfBaseDate) {
      navAnchorDate = dailyContext.etfBaseDate;
    } else if (!multiSessionTriggered && dailyContext.etfPrevKlineDate) {
      navAnchorDate = dailyContext.etfPrevKlineDate;
    }
    const anchorPrice = multiSessionTriggered ? dailyContext.etfBaseClose : etf.prev;
    if (navAnchorDate && Number.isFinite(anchorPrice) && anchorPrice > 0) {
      const anchorOfficial = getTrackerOfficialNav(pair.id, navAnchorDate);
      if (anchorOfficial && Number(anchorOfficial.nav) > 0) {
        anchorNav = Number(anchorOfficial.nav);
        anchorPremium = (anchorPrice / anchorNav - 1) * 100;
      }
    }
    if (quoteDate && underlyingIsoDate && quoteDate !== underlyingIsoDate) {
      navQuality = 'date_mismatch'; navMethod = 'cross_market_stale_date'; underlyingStale = true;
    }
    if (!multiSessionTriggered && prevDatesKnown && !prevDatesAligned && nav != null && navQuality !== 'date_mismatch') {
      navQuality = 'date_mismatch'; navMethod = 'single_session_prev_misaligned'; underlyingStale = true;
    }
    if (!multiSessionTriggered && !prevDatesKnown
        && String(pair.etf_market||'').toUpperCase() !== String(pair.underlying_market||'').toUpperCase()
        && nav != null && navQuality !== 'date_mismatch') {
      navQuality = 'date_mismatch'; navMethod = 'cross_market_kline_blind'; underlyingStale = true;
    }
    if (nav > 0 && etfPrice != null) premium = (etfPrice - nav) / nav * 100;
    rawNav = nav; rawPremium = premium;
    if (nav != null) premiumSource = 'model';
  }
  return { etfPrice, undPrice: effectiveUndPrice, nav, rawNav, premium, rawPremium, calibrationDriftPct, undRet, navQuality, navMethod, navSessions, navAnchorDate, underlyingStale, anchorPremium, anchorNav, premiumSource, anchorSource };
}

// 3. EWMA 方差 → 年化波动率损耗 + 日波动率（用于动态阈值）
function computeVolDecay(pair, etf, und, fx, dailyContextPrebuilt = null) {
  if (!etf || !und || !fx) return { volDecayPctAnn: null, underlyingVolDaily: null };
  // C2 双向支持：lev 取 abs，反向 ETF（leverage<0）与正向 ETF 波动率损耗公式相同
  //   decay_annual = 0.5 × |lev| × (|lev|-1) × σ² × 252，与方向无关
  //   修复前 lev<0 会触发 lev<=1 拦截返回 null，导致反向 ETF 无 volDecay 风险评估
  const lev = Math.abs(Number(pair.leverage) || 2);
  if (lev <= 1) return { volDecayPctAnn: null, underlyingVolDaily: null };
  // 复用调用方预构建的 dailyContext，避免与 computeNav 重复查询
  const dailyContext = dailyContextPrebuilt !== null
    ? dailyContextPrebuilt
    : getTrackerDailyContext(pair.etf, pair.underlying, pair.fx_pair,
        String(etf.providerTime||'').replace(/\D/g,'').slice(0,8), und.price, fx.price);
  const path = dailyContext?.underlyingPath || [];
  if (path.length < 10) return { volDecayPctAnn: null, underlyingVolDaily: null };
  const rets = [];
  for (let i = 1; i < path.length; i++) {
    const prev = path[i-1].close, cur = path[i].close;
    const prevFx = dailyContext.fxByDate[path[i-1].date] || 1;
    const curFx = dailyContext.fxByDate[path[i].date] || 1;
    if (prev > 0 && cur > 0) rets.push((cur*curFx)/(prev*prevFx) - 1);
  }
  if (rets.length < 9) return { volDecayPctAnn: null, underlyingVolDaily: null };
  // EWMA(λ=0.94) 平滑方差，降低单日 spike 主导
  const lambda = 0.94;
  let ewmaVar = rets[0] * rets[0];
  for (let i = 1; i < rets.length; i++) {
    ewmaVar = (1 - lambda) * rets[i] * rets[i] + lambda * ewmaVar;
  }
  // decay_annual = 0.5 × lev × (lev-1) × σ² × 252 × 100
  return {
    volDecayPctAnn: 0.5 * lev * (lev - 1) * ewmaVar * 252 * 100,
    underlyingVolDaily: Math.sqrt(ewmaVar)
  };
}

// 5. 正股财报日历（pre_earnings_blackout / post_earnings_window gate 用）
// 复用 earnings_calendar.summarizeEarningsProximity（14 天分级共享函数）。
// Fresh, verified schedules are shared with the tracker. The policy below decides
// the actual pre/post blackout window; unverified events remain advisory only.
function fetchEarnings(pair) {
  const policy = getEarningsPolicy();
  if (!pair.underlying || !pair.underlying_market) return { daysToEarnings: null, postEarningsDays: null, earnings: null, policy };
  const er = getNextEarnings(pair.underlying, pair.underlying_market);
  const summary = summarizeEarningsProximity(er, { maxAgeHours: policy.calendarMaxAgeHours });
  if (!summary) return { daysToEarnings: null, postEarningsDays: null, earnings: null, policy };
  // Formal ETF gates accept only a fresh, verified release schedule. Other event
  // types remain visible as research reminders but cannot block or enable trades.
  const verified = summary.event_gate_verified === true;
  const daysToEarnings = verified && summary.days_to_earnings != null ? summary.days_to_earnings : null;
  const postEarningsDays = verified ? summary.post_earnings_days : null;
  return { daysToEarnings, postEarningsDays, earnings: summary, policy };
}

// 6. 信号冷却期：30 分钟内反向信号 → 强制 HOLD+WATCH
function checkSignalCooldown(pairId, signal) {
  const BUY_FAMILY = ['STRONG_BUY', 'BUY', 'PROBE', 'ADD'];
  const SELL_FAMILY = ['SELL', 'REDUCE', 'TRIM', 'EXIT', 'AVOID'];
  const nowMs = Date.now();
  // 只让真实交易时段内形成的最终动作参与冷却。盘后研究动作、数据不足状态
  // 或尚未经过 ETF 风险覆盖的中间信号都不能阻断下一次正式入场。
  const recentAudit = getTrackerSignalAudit(pairId, 60).filter(r =>
    r.ts >= nowMs - 30*60*1000 && r.market_state === 'open');
  const oppositeFamily = BUY_FAMILY.includes(signal) ? SELL_FAMILY : SELL_FAMILY.includes(signal) ? BUY_FAMILY : null;
  if (!oppositeFamily || recentAudit.length === 0) return null;
  const lastOpposite = recentAudit.find(r => oppositeFamily.includes(r.final_signal));
  if (lastOpposite && (nowMs - lastOpposite.ts) < 30*60*1000) {
    return { minutesAgo: Math.round((nowMs - lastOpposite.ts)/60000),
      lastSignal: lastOpposite.final_signal, cooldownMinutes: 30 };
  }
  return null;
}

// 7. 风险覆盖：跨市场 gap / 价格异常 / 个人校准费用门槛
function checkRiskOverrides(pair, ctx, state) {
  const { etf, und, nav, etfPrice, undPrice, liquidityFloor, personalCalibration, sig, hasPositionEarly } = ctx;
  let { effectiveSignal, effectiveReason, originalSignal } = state;
  // 跨市场 gap 风险：ETF 已收盘但正股仍开盘，且正股涨跌幅 > 3%
  let crossMarketGapRisk = null;
  if (pair.underlying && pair.underlying_market && pair.etf_market !== pair.underlying_market) {
    const etfMktState = getMarketStateFor(String(pair.etf_market||'HK').toUpperCase()).state;
    const undMktState = getMarketStateFor(String(pair.underlying_market).toUpperCase()).state;
    if (etfMktState !== 'open' && undMktState === 'open' && und && und.prev > 0) {
      const undMovePct = (undPrice / und.prev - 1) * 100;
      if (Math.abs(undMovePct) > 3) {
        crossMarketGapRisk = { etfClosed: true, undOpen: true,
          undMovePct: +undMovePct.toFixed(2),
          estGapPct: +(undMovePct * (Number(pair.leverage)||2)).toFixed(2) };
        if (hasPositionEarly && Math.abs(undMovePct) > 5 && undMovePct < 0 && effectiveSignal !== 'SELL' && effectiveSignal !== 'TRIM') {
          originalSignal = originalSignal || effectiveSignal;
          effectiveSignal = 'TRIM';
          effectiveReason = `跨市场 gap 预警：ETF 已收盘但正股仍开盘且已跌 ${undMovePct.toFixed(2)}%，预计次日开盘 gap ${(undMovePct*(Number(pair.leverage)||2)).toFixed(2)}%，建议提前减仓`;
        }
      }
    }
  }
  // 价格异常：ETF vs NAV 偏离 > 8% 且量 < 流动性地板 50%
  let stalePriceSuspect = null;
  if (nav != null && etfPrice > 0 && etf?.volume != null) {
    const devPct = Math.abs((etfPrice / nav - 1) * 100);
    const turnoverVal = etfPrice * Number(etf.volume);
    if (devPct > 8 && turnoverVal < liquidityFloor * 0.5) {
      stalePriceSuspect = { deviationPct: +devPct.toFixed(2), turnover: Math.round(turnoverVal) };
      if (effectiveSignal === 'STRONG_BUY' || effectiveSignal === 'BUY') {
        originalSignal = originalSignal || effectiveSignal;
        effectiveSignal = 'HOLD';
        effectiveReason = `价格异常：ETF 与理论 NAV 偏离 ${devPct.toFixed(2)}% 但成交额仅 ${Math.round(turnoverVal)}，疑似陈旧成交价，禁止买入`;
      }
    }
  }
  // 个人校准费用门槛
  if (personalCalibration?.active && ['STRONG_BUY', 'BUY'].includes(sig.signal) && etfPrice > 0) {
    const standardQty = 100;
    const oneWay = Math.max(etfPrice * standardQty * 0.0005, 6) + 15;
    const expectedProfit = Math.max(0, Number(personalCalibration.expectancy_pct || 0)) / 100 * etfPrice * standardQty;
    if (!(expectedProfit >= oneWay * 2 * personalCalibration.fee_multiple)) {
      originalSignal = originalSignal || sig.signal;
      effectiveSignal = 'HOLD';
      effectiveReason = `个人校准费用门槛降级：预期收益不足往返费用的 ${personalCalibration.fee_multiple} 倍`;
    }
  }
  return { crossMarketGapRisk, stalePriceSuspect, effectiveSignal, effectiveReason, originalSignal };
}

// 主编排函数（替代原 290 行 computePair）
async function computePair(pair, runtime = {}) {
  const id = pair.id;
  const etfMarketStatus = getMarketStateFor(String(pair.etf_market || 'HK').toUpperCase());
  const underlyingMarketStatus = pair.underlying_market
    ? getMarketStateFor(String(pair.underlying_market).toUpperCase()) : null;
  const productEntry = getProductEntryStatus(pair);
  // 1. 并行抓取数据
  const { etf, und, fx } = await fetchPairData(pair);
  const fxDate = providerIsoDate(und?.providerTime || etf?.providerTime, pair.underlying_market || pair.etf_market);
  if (fx && pair.fx_pair && fxDate) recordTrackerFxDaily(pair.fx_pair, fxDate, fx.price, fx.source||'live');
  if (underlyingMarketStatus?.state === 'open' && und?.prev > 0 && pair.underlying && pair.underlying_market) {
    const prevTradingDay = lastCompletedTradingDate(pair.underlying_market);
    if (prevTradingDay && !getTrackerCloseOnDate(pair.underlying, prevTradingDay, pair.underlying_market)) {
      recordTrackerUnderlyingClose(pair.underlying_market, pair.underlying, prevTradingDay, und.prev, 'prev_fallback');
    }
  }
  // 1.5 一次构建 dailyContext，供 computeNav 和 computeVolDecay 复用（避免同一 pair 内重复查询 tracker_fx_daily/stock_kline）
  // 传入 underlyingQuoteDate 用于检测正股市场休市（跨市场 ETF 关键：HK/KR/US 节假日不同步）
  const dailyContextForPair = (etf && und && fx)
    ? getTrackerDailyContext(pair.etf, pair.underlying, pair.fx_pair,
        etf?.providerTime, und.price, fx.price,
        und?.providerTime, { etfMarket: pair.etf_market, underlyingMarket: pair.underlying_market })
    : null;
  // 2. NAV + 溢价
  const navResult = computeNav(pair, etf, und, fx, dailyContextForPair, {
    etfOpen: etfMarketStatus.open === true,
    undOpen: underlyingMarketStatus ? underlyingMarketStatus.open === true : false,
  });
  const { etfPrice, undPrice, nav, rawNav, premium, rawPremium, calibrationDriftPct, undRet, navQuality, navMethod, navSessions, navAnchorDate, underlyingStale, anchorPremium, anchorNav, premiumSource, anchorSource } = navResult;
  // 跨市场收盘缺口标注：ETF 仍在交易但正股市场已收盘（典型 KR 15:30 KST=14:30 HKT 收盘后，
  // 港股仍交易到 16:00）。这段窗口正股报价冻结、ETF 仍在波动，模型外推必然产生虚假溢价且无法消除。
  // 这里只打标签、不改数值，接口与前端据此把它当"参考值"而不是精确值展示。
  let premiumReliability = 'ok';
  if (premium == null) premiumReliability = 'unavailable';
  else if (premiumSource === 'model' && etfMarketStatus.session === 'open'
    && (underlyingMarketStatus?.state !== 'open' || underlyingStale)) premiumReliability = 'underlying_closed';
  // 3. 波动率损耗
  const { volDecayPctAnn, underlyingVolDaily } = computeVolDecay(pair, etf, und, fx, dailyContextForPair);
  // 派生数据
  const analysisSnapshot = runtime.analysisSnapshot || getLatestAnalysis();
  const underlyingAnalysis = pair.underlying ? analysisSnapshot?.[pair.underlying] || null : null;
  // The tracker refresh must remain non-blocking. Only use the precomputed
  // watchlist analysis cache for this display-only indicator column. Computing
  // a non-watchlist ETF's full history here can monopolize the event loop and
  // freeze the stock and radar pages; the UI already handles a null indicator.
  const etfAnalysis = analysisSnapshot?.[pair.etf] || null;
  const trackerPosition = runtime.trackerPosition || null;
  const etfReturnPct = etf?.prev > 0 && etfPrice != null ? (etfPrice/etf.prev-1)*100 : null;
  const positionDrawdownPct = trackerPosition?.cost > 0 && etfPrice != null ? (etfPrice/trackerPosition.cost-1)*100 : null;
  const turnover = etfPrice != null && etf?.volume != null ? etfPrice * Number(etf.volume) : null;
  const liquidityFloor = String(pair.etf_market||'HK').toUpperCase() === 'KR' ? 1_000_000_000 : 1_000_000;
  const liquidityStatus = turnover == null ? 'unknown' : turnover < liquidityFloor ? 'low' : 'normal';
  const premiumBands = getTrackerPremiumBands(id);
  const navAudit = getTrackerNavAudit(id);
  const navRepairRate = (navAudit && Number.isFinite(navAudit.next_day_repair_rate)) ? navAudit.next_day_repair_rate : null;
  const navAuditSamples = navAudit ? navAudit.sample_count : 0;
  // 5. 财报日历
  const { daysToEarnings, postEarningsDays, earnings, policy: earningsPolicy } = fetchEarnings(pair);
  // 信号评估
  const sig = evaluateTrackerSignal({ premium, leverage: pair.leverage, underlyingReturnPct: undRet!=null?undRet*100:null,
    etfReturnPct, positionShares: trackerPosition?.shares||0, positionDrawdownPct,
    etfProviderTime: etf?.providerTime, underlyingProviderTime: und?.providerTime,
    etfMarket: pair.etf_market, underlyingAnalysis, navQuality, liquidityStatus, premiumBands,
    navRepairRate, navAuditSamples, volDecayPctAnn, underlyingVolDaily,
    optionSentiment: null, shortSentiment: null, daysToEarnings, postEarningsDays,
    earningsGateVerified: earnings?.event_gate_verified === true, earningsPolicy,
    productEntryEligible: productEntry.eligible, productEntryReason: productEntry.reason,
    underlyingMarket: pair.underlying_market });
  // 个人校准
  const personalCalibration = getPersonalCalibration(pair.etf);
  const personalMinimumShares = personalCalibration && etfPrice > 0
    ? minimumEconomicShares(pair.etf_market||'HK', etfPrice, personalCalibration.expectancy_pct, personalCalibration.fee_multiple, 100)
    : null;
  // 正股 swing summary
  const underlyingSwing = underlyingAnalysis?.swingDecision || null;
  const underlyingSignalSummary = underlyingAnalysis ? {
    opportunity_stage: underlyingSwing?.opportunityStage || null,
    execution_action: underlyingSwing?.executionAction || null,
    label: underlyingSwing?.label || null,
    summary: underlyingSwing?.summary || null,
    trigger: underlyingSwing?.trigger || null,
    valid_until: underlyingSwing?.validUntil || null,
    actionable: !!underlyingSwing?.actionable,
    source_version: underlyingAnalysis?.engineVersion || SIGNAL_ENGINE_VERSION,
    market_state: getMarketStateFor(pair.underlying_market||'US').state,
  } : null;
  // 7. 风险覆盖（跨市场 gap / 价格异常 / 个人校准费用门槛）
  let effectiveSignal = sig.signal, effectiveReason = sig.reason, originalSignal = sig.originalSignal;
  const positionSharesEarly = Number(trackerPosition?.shares) || 0;
  const hasPositionEarly = positionSharesEarly > 0;
  const ctx = { etf, und, nav, etfPrice, undPrice, liquidityFloor, personalCalibration, sig, hasPositionEarly };
  const riskResult = checkRiskOverrides(pair, ctx, { effectiveSignal, effectiveReason, originalSignal });
  let crossMarketGapRisk = riskResult.crossMarketGapRisk;
  let stalePriceSuspect = riskResult.stalePriceSuspect;
  effectiveSignal = riskResult.effectiveSignal;
  effectiveReason = riskResult.effectiveReason;
  originalSignal = riskResult.originalSignal;
  // executionAction 规范化 + gate 映射
  const positionShares = Number(trackerPosition?.shares) || 0;
  const hasPosition = positionShares > 0;
  let executionAction = DashboardActions.normalize(effectiveSignal, { hasPosition });
  if (effectiveSignal === 'HOLD' && ['underlying_avoid','underlying_exit','underlying_kill_switch','etf_kill_switch','drawdown_kill_switch'].includes(sig.gate))
    executionAction = hasPosition ? 'TRIM' : 'AVOID';
  else if (effectiveSignal === 'HOLD' && ['date_mismatch','nav_approximate','low_liquidity','extreme_move'].includes(sig.gate))
    executionAction = 'WATCH';
  else if (effectiveSignal === 'HOLD' && ['product_unverified','premium_history_insufficient'].includes(sig.gate))
    executionAction = 'WATCH';
  // 关键数据可用性检查
  const criticalDataReasons = [];
  if (trackerPosition?.ledgerStatus === 'invalid') criticalDataReasons.push(`持仓待核对：${trackerPosition.ledgerError}`);
  if (getMarketStateFor(pair.etf_market || 'HK').verified === false) criticalDataReasons.push('ETF 交易日历未核验，请更新日历');
  if (etfPrice == null) criticalDataReasons.push('ETF 报价缺失');
  if (pair.underlying && undPrice == null) criticalDataReasons.push('正股报价缺失');
  if (etf?.stale || und?.stale) criticalDataReasons.push('报价已过期');
  if (pair.underlying && !sig.underlyingContractAvailable) criticalDataReasons.push('正股正式判断不可用');
  else if (pair.underlying && underlyingSwing?.signalAvailable === false) criticalDataReasons.push('正股关键数据不足');
  const riskExitPending = hasPosition && ['TRIM', 'EXIT'].includes(executionAction);
  let exitPending = false;
  if (criticalDataReasons.length) {
    if (riskExitPending) {
      exitPending = true;
      effectiveReason = `风险退出待报价确认：${criticalDataReasons.join('；')}。保留${executionAction === 'EXIT' ? '清仓' : '减仓'}提醒，获得有效报价后执行。`;
    } else {
      executionAction = 'WATCH';
      effectiveReason = `关键数据不可用：${criticalDataReasons.join('；')}。已停止正式动作与提醒。`;
    }
  }
  // A calculated state can be useful after close, but it is not executable.
  // Keep risk exits visible as pending, while every entry-type action becomes WATCH
  // until the ETF market reopens and a fresh quote is available.
  const researchAction = executionAction;
  const marketOpen = etfMarketStatus.open === true;
  let marketExecutionStatus = marketOpen ? 'open' : 'market_closed';
  if (!marketOpen && DashboardActions.isEntry(executionAction)) {
    executionAction = 'WATCH';
    effectiveReason = `${effectiveReason}；ETF ${etfMarketStatus.label || '未在正常交易时段'}，该结论仅供研究，等待开盘后重新确认`;
    marketExecutionStatus = 'market_closed';
  } else if (!marketOpen && ['TRIM','EXIT'].includes(executionAction)) {
    exitPending = true;
    marketExecutionStatus = 'risk_pending_market_open';
    effectiveReason = `${effectiveReason}；ETF ${etfMarketStatus.label || '未在正常交易时段'}，风险动作待开盘后执行`;
  }
  // 只对最终、可执行的新入场动作应用冷却；风险退出永远优先，盘后研究状态
  // 也不会写成一个可反向阻断未来动作的“历史交易”。
  const signalCooldown = marketOpen && !criticalDataReasons.length && DashboardActions.isEntry(executionAction)
    ? checkSignalCooldown(id, executionAction)
    : null;
  if (signalCooldown) {
    originalSignal = originalSignal || effectiveSignal;
    effectiveSignal = 'HOLD';
    executionAction = 'WATCH';
    effectiveReason = `信号冷却：${signalCooldown.minutesAgo} 分钟前刚出现反向动作 ${DashboardActions.label(signalCooldown.lastSignal)}，冷却 ${signalCooldown.cooldownMinutes} 分钟内禁止重新入场`;
  }
  // 组装返回
  const signalAvailable = criticalDataReasons.length === 0;
  const underlyingRequestedAction = DashboardActions.normalize(sig.directionalSignal, { hasPosition });
  const executionLabel = !signalAvailable ? (exitPending ? '风险退出待确认' : '数据不足')
    : (!marketOpen && exitPending ? '风险动作待开盘' : DashboardActions.label(executionAction));
  return {
    id, etf: pair.etf, etf_market: pair.etf_market,
    underlying: pair.underlying || null, underlying_market: pair.underlying_market || null,
    fx_pair: pair.fx_pair || null, leverage: Number(pair.leverage) || 2, annual_cost_pct: pair.annual_cost_pct ?? null, label: pair.label || null, active: 1, sort_order: Number(pair.sort_order) || 0,
    product_status: pair.product_status || 'provisional', product_direction: pair.product_direction || 'long', tracking_index: pair.tracking_index || null,
    issuer: pair.issuer || null, rebalance_frequency: pair.rebalance_frequency || 'daily', verification_source: pair.verification_source || null, verified_at: pair.verified_at || null,
    product_entry_eligible: productEntry.eligible, product_entry_reason: productEntry.reason,
    ts: Date.now(),
    etf_price: etfPrice, etf_name: etf ? etf.name : (pair.label || pair.etf),
    underlying_price: undPrice, underlying_name: und ? und.name : null,
    etf_provider_time: etf?.providerTime || null, underlying_provider_time: und?.providerTime || null,
    etf_source: etf?.source || null, underlying_source: und?.source || null, quote_stale: !!etf?.stale || !!und?.stale, data_error: null,
    etf_quote_lag_minutes: etf?.providerLagMinutes ?? null, underlying_quote_lag_minutes: und?.providerLagMinutes ?? null,
    fx_rate: fx ? fx.price : null, fx_prev: fx ? fx.prevClose : null, fx_source: fx ? fx.source : null,
    underlying_return: undRet != null ? +(undRet*100).toFixed(4) : null,
    nav: nav != null ? +nav.toFixed(4) : null,
    raw_nav: rawNav != null ? +rawNav.toFixed(4) : null,
    premium: premium != null ? +premium.toFixed(4) : null,
    raw_premium: rawPremium != null ? +rawPremium.toFixed(4) : null,
    calibration_drift_pct: calibrationDriftPct ?? 0,
    calibrated: anchorSource === 'official',
    signal: executionAction,
    original_signal: originalSignal ? DashboardActions.normalize(originalSignal, { hasPosition }) : null,
    strength: sig.strength, reason: effectiveReason,
    research_action: researchAction, execution_action: executionAction, execution_label: executionLabel, market_execution_status: marketExecutionStatus,
    etf_market_state: etfMarketStatus.state, etf_market_session: etfMarketStatus.session, etf_market_label: etfMarketStatus.label,
    signal_available: signalAvailable, exit_pending: exitPending, data_gate: { status: signalAvailable?'pass':(exitPending?'exit_pending':'blocked'), reasons: criticalDataReasons },
    signal_version: 'tracker-stock-aligned-v5', signal_gate: sig.gate, nav_quality: sig.navQuality, nav_method: navMethod,
    nav_sessions: navSessions, nav_anchor_date: navAnchorDate, underlying_stale: underlyingStale,
    premium_source: premiumSource, anchor_premium: anchorPremium != null ? +anchorPremium.toFixed(4) : null,
    anchor_nav: anchorNav,
    // 锚点来源可观测：official=官方 NAV 锚点（水平值），model_fallback=旧市价锚（实为溢价变化量），
    // none=无锚点/官方直接命中。前端与排查脚本据此判断当前盘中溢价的口径。
    nav_anchor_source: anchorSource,
    premium_reliability: premiumReliability, premium_reliable: premiumReliability === 'ok',
    underlying_market_state: underlyingMarketStatus?.state ?? null,
    etf_quote_date: sig.etfDate, underlying_quote_date: sig.underlyingDate,
    underlying_action: sig.underlyingAction,
    underlying_requested_action: underlyingRequestedAction,
    underlying_stage: sig.underlyingStage,
    underlying_profile_id: sig.underlyingProfileId,
    underlying_contract_available: sig.underlyingContractAvailable,
    valuation_signal: sig.valuationSignal,
    premium_band_status: sig.premiumBandStatus,
    extreme_move: sig.extremeMove, extreme_threshold_pct: sig.extremeThresholdPct, kill_switch: sig.killSwitch,
    etf_return: etfReturnPct != null ? +etfReturnPct.toFixed(4) : null, position_drawdown: positionDrawdownPct != null ? +positionDrawdownPct.toFixed(4) : null,
    etf_volume: etf?.volume ?? null, etf_turnover: turnover != null ? +turnover.toFixed(2) : null, liquidity_status: liquidityStatus,
    // C1 修订：量价列改用 ETF 本身 K 线指标（volRatio/sma20Dist/roc/rsi/macdHist），
    //   与股票看板 indText 完全同源（股票看板对 07709 也用 07709 ETF K 线）。
    //   原 C1 用 underlyingAnalysis（正股 K 线）导致两个看板数据源不一致：
    //   ETF volRatio=1.25 heavy=true → "放量破位"；正股 volRatio=0.66 heavy=false → "趋势下行"。
    //   现统一用 etfAnalysis，两边数据源一致。
    //   当 ETF K 线分析不可用时为 null，前端降级回 ETF 涨跌幅标签。
    underlying_indicators: etfAnalysis ? {
      volRatio: etfAnalysis.volRatio ?? null,
      sma20Dist: etfAnalysis.sma20Dist ?? null,
      roc: etfAnalysis.roc ?? null,
      rsi: etfAnalysis.rsi ?? null,
      macdHist: etfAnalysis.macdHist ?? null,
    } : null,
    premium_bands: premiumBands,
    decision_layers: sig.layers, underlying_kill_threshold_pct: sig.underlyingKillThresholdPct, drawdown_kill_threshold_pct: sig.drawdownKillThresholdPct,
    etf_kill_threshold_pct: sig.etfKillThresholdPct, drawdown_kill_is_trim: sig.drawdownKillIsTrim,
    vol_decay_pct_ann: sig.volDecayPctAnn,
    nav_repair_rate: navRepairRate, nav_audit_samples: navAuditSamples,
    cross_market_gap_risk: crossMarketGapRisk, stale_price_suspect: stalePriceSuspect,
    option_sentiment: null, option_source: null, short_sentiment: null,
    days_to_earnings: daysToEarnings, post_earnings_days: postEarningsDays,
    earnings, earnings_policy: earningsPolicy,
    signal_cooldown: signalCooldown,
    underlying_signal_summary: underlyingSignalSummary,
    personal_calibration: personalCalibration, personal_minimum_shares: personalMinimumShares,
  };
}

let trackerRefreshing = false;
const yieldTrackerRefresh = () => new Promise(resolve => setImmediate(resolve));
async function refreshTracker() {
  if (trackerRefreshing) return; // 防止上一次刷新（异步网络）未完成时定时器再次触发，造成重叠
  trackerRefreshing = true;
  const refreshStartedAt = Date.now();
  const trackerStages = {setupMs:0,fxMs:0,pairsMs:0,pruneMs:0};
  try {
    const analysisSnapshot = getLatestAnalysis();
    const positionsByPair = new Map(getTrackerPositions().map(position => [Number(position.pair_id), position]));
    // 注入韩股 KRW/USD 实时汇率（用于 estimateTradeFee 的 KR 1% 上限计算）
    // 仅当本轮存在 KR 相关追踪对时才抓取，避免无谓网络请求
    const hasKrwExposure = trackerPairs.some(p => p.active !== 0 && (
      String(p.etf_market || '').toUpperCase() === 'KR' ||
      String(p.underlying_market || '').toUpperCase() === 'KR'
    ));
    trackerStages.setupMs = Date.now()-refreshStartedAt;
    const fxStartedAt=Date.now();
    if (hasKrwExposure) {
      try {
        const usdkrw = await fetchFxPair('fx_susdkrw');
        if (usdkrw && Number.isFinite(usdkrw.price) && usdkrw.price > 0) setKrwPerUsd(usdkrw.price);
      } catch (e) { /* 静默失败，沿用上一次注入值或默认 1300 */ }
    }
    trackerStages.fxMs=Date.now()-fxStartedAt;
    const pairsStartedAt=Date.now();
    for (const pair of trackerPairs) {
      if (pair.active === 0) { trkCache.delete(pair.id); continue; }
      let rec;const previous=trkCache.get(pair.id)||null;
      const pairStartedAt = Date.now();
      try { rec = await computePair(pair, {
        analysisSnapshot,
        trackerPosition: positionsByPair.get(Number(pair.id)) || null,
      }); }
      catch (e) {
        rec = { id: pair.id, etf: pair.etf, etf_market: pair.etf_market, underlying: pair.underlying,
          underlying_market: pair.underlying_market, leverage: Number(pair.leverage) || 2, label: pair.label, sort_order:Number(pair.sort_order)||0,
          active: 1, ts: Date.now(), etf_price: null, etf_name: pair.label || pair.etf, underlying_price: null,
          underlying_name: null, fx_rate: null, nav: null, premium: null, signal: null, strength: 'normal',
          reason: '获取失败: ' + e.message, personal_calibration: getPersonalCalibration(pair.etf) };
      }
      const pairElapsed = Date.now() - pairStartedAt;
      if (pairElapsed >= 250) console.log(`[perf] computePair ${pair.etf} ${pairElapsed}ms`);
      try { recordRuntimeMetric({ endpoint: `func:computePair:${pair.etf}`, durationMs: pairElapsed, statusCode: 200 }); } catch {}
      const incomplete=rec.etf_price==null||(pair.underlying&&rec.underlying_price==null);
      const currentExitPending = rec.exit_pending && ['TRIM','EXIT'].includes(rec.execution_action);
      // 报价中断时延续上一轮已有的风险动作，避免刚形成的退出信号被降成 WATCH。
      const previousExitPending = ['TRIM','EXIT'].includes(previous?.execution_action);
      if(incomplete&&previous?.etf_price!=null){
        const error=rec.reason||'本轮报价不完整';rec={...previous,ts:Date.now(),sort_order:Number(pair.sort_order)||0,
          etf_price:rec.etf_price??previous.etf_price,etf_provider_time:rec.etf_provider_time||previous.etf_provider_time,
          underlying_price:rec.underlying_price??previous.underlying_price,underlying_provider_time:rec.underlying_provider_time||previous.underlying_provider_time,
          quote_stale:true,data_error:error,
          execution_action:(currentExitPending ? rec.execution_action : (previousExitPending ? previous.execution_action : 'WATCH')),
          execution_label:(currentExitPending || previousExitPending) ? '风险退出待确认' : '数据不足',
          signal_available:false,exit_pending:currentExitPending || previousExitPending,
          data_gate:{status:(currentExitPending || previousExitPending)?'exit_pending':'blocked',reasons:[error]},signal_gate:'stale_quote',
          reason:(currentExitPending || previousExitPending) ? `风险退出待报价确认；${error}` : '沿用上一笔报价；'+error};
      }else if(incomplete){
        const error=rec.reason||'报价不完整';
        rec.quote_stale=true;rec.data_error=error;rec.signal_available=false;
        if(currentExitPending){rec.execution_label='风险退出待确认';rec.exit_pending=true;rec.data_gate={status:'exit_pending',reasons:[error]};}
        else {rec.execution_action='WATCH';rec.execution_label='数据不足';rec.exit_pending=false;rec.data_gate={status:'blocked',reasons:[error]};}
      }
      trkCache.set(pair.id, rec);
      const etfMarket = getMarketStateFor(String(pair.etf_market || 'HK').toUpperCase());
      const etfMarketState = etfMarket.state;
      recordTrackerSignalAudit(rec, etfMarketState);
      // 正式日样本封口规则（P0-3 收紧）：盘中 / 午休 / 盘前盘后样本不得进入阈值校准与次日 NAV 修复统计。
      // 正式日样本只在「两地都已收盘」且「ETF / 正股报价同为同一交易日」时才封口：
      // 任一市场仍在交易、或一方报价停留在上一交易日（跨市场休市）时，溢价必然失真，
      // 不允许进入阈值、分位与次日修复统计。
      const premiumDate = providerIsoDate(rec.etf_provider_time, pair.etf_market);
      const etfProviderDate = premiumDate;
      const undProviderDate = providerIsoDate(rec.underlying_provider_time, pair.underlying_market);
      const undMarket = pair.underlying_market ? getMarketStateFor(String(pair.underlying_market).toUpperCase()) : null;
      const bothClosed = etfMarket.session === 'closed' && (!undMarket || undMarket.session === 'closed');
      const sameProviderDate = !pair.underlying || (!!etfProviderDate && etfProviderDate === undProviderDate);
      if (bothClosed && sameProviderDate && premiumDate) {
        recordTrackerPremiumDaily(pair.id, premiumDate, rec.premium, rec.nav_quality, rec.liquidity_status, rec.etf_price, rec.nav,
          { finalize:true, finalizedAt:rec.ts, marketState:etfMarket.session,
            underlyingStale: rec.underlying_stale === true,
            navMethod: rec.nav_method, anchorDate: rec.nav_anchor_date,
            anchorNav: rec.anchor_nav, anchorPremium: rec.anchor_premium,
            underlyingPrice: rec.underlying_price,
            etfProviderTime: rec.etf_provider_time, underlyingProviderTime: rec.underlying_provider_time,
            premiumSource: rec.premium_source });
      }
      // 信号提醒（Webhook 推送）：ETF 进入目标档位则推送
      const etfMarketOpen = etfMarketState === 'open';
      maybeAlert('etf', 'etf:' + pair.id,
        (rec.etf + (rec.underlying ? '/' + rec.underlying : '')),
        rec.execution_action,
        `溢折价：${(rec.premium != null ? rec.premium.toFixed(2) : '-')}%；ETF 市场：${etfMarketOpen?'交易中':'已收盘'}；追踪编号：${pair.id}；`,
        (etfMarketOpen&&!rec.quote_stale&&rec.signal_available!==false)
          || (rec.exit_pending && ['TRIM','EXIT'].includes(rec.execution_action)),
        { pair_id:pair.id, channel:getAlertSettings().feishu?'webhook':'server', market_state:etfMarketOpen?'open':'closed' });
      recordTrackerIntradayHistory(rec, etfMarket.session);
      // computePair includes synchronous technical work; do not starve dashboard
      // HTTP requests when a provider makes one pair unusually slow.
      await yieldTrackerRefresh();
    }
    etfAlertPrimed.v = true; // 首轮刷新完成后，后续信号变化才推送
    trackerStages.pairsMs=Date.now()-pairsStartedAt;
    const pruneStartedAt=Date.now();
    pruneTrackerIntradayHistory(14);
    trackerStages.pruneMs=Date.now()-pruneStartedAt;
  } finally {
    trackerRefreshing = false;
    const elapsed = Date.now() - refreshStartedAt;
    trackerStageSample={at:Date.now(),totalMs:elapsed,...trackerStages};
    if (elapsed >= 500) console.log(`[perf] refreshTracker ${elapsed}ms`);
    try { recordRuntimeMetric({ endpoint: 'func:refreshTracker', durationMs: elapsed, statusCode: 200 }); } catch {}
  }
}

function nextPairId() {
  return trackerPairs.reduce((m, p) => Math.max(m, p.id || 0), 0) + 1;
}
function dataHealthPayload(){
  const analysis=getLatestAnalysis()||{},watchlist=getWatchlist(),marketStatus=getAllMarketStatus();
  const stockHealth=buildStockDataHealth({watchlist,analysis,marketStatus});
  const stocks=stockHealth.stocks;
  const trackers=[...trkCache.values()].map(x=>({name:(x.etf||'')+(x.underlying?' / '+x.underlying:''),status:x.etf_price==null?'error':x.quote_stale?'stale':'fresh',source:[x.etf_source,x.underlying_source].filter(Boolean).join(' / ')||'—',provider_time:[x.etf_provider_time,x.underlying_provider_time].filter(Boolean).join(' / ')||null,detail:x.data_error||`ETF/正股源延迟 ${x.etf_quote_lag_minutes??'—'} / ${x.underlying_quote_lag_minutes??'—'} 分钟`}));
  const fx=getTrackerFxCoverage().map(x=>({name:x.fx_pair,status:x.count>=100?'fresh':x.count?'stale':'error',source:'Yahoo historical / live',provider_time:x.last_date,detail:`${x.count} 个交易日，起始 ${x.first_date||'—'}`}));
  const all=[...stocks,...trackers,...fx],bad=all.filter(x=>x.status!=='fresh').length,b=getBackupStatus();return {ts:Date.now(),summary:`共 ${all.length} 项数据，${bad?bad+' 项需要注意':'全部正常'}`,markets:stockHealth.markets,stocks,trackers,fx,backup:b};
}

async function recheckStockDataSources(markets = []) {
  const marketSet=new Set((Array.isArray(markets)?markets:[]).map(value=>String(value||'').toUpperCase()).filter(value=>['US','HK','KR','CN'].includes(value)));
  const status=getAllMarketStatus();
  if(!marketSet.size){for(const market of ['US','HK','KR','CN'])if(status[market]?.open)marketSet.add(market);}
  const watchlist=getWatchlist();
  const probes=await Promise.all([...marketSet].map(async market=>{
    const sample=watchlist.find(row=>String(row.market||'US').toUpperCase()===market);
    if(!sample)return {market,ok:false,error:'no_watchlist_sample'};
    const quote=await probeQuote(market,sample.symbol);
    return {market,symbol:sample.symbol,ok:quote?.price!=null,source:quote?.source||null,provider_time:quote?.providerTime||null};
  }));
  indexBarCache=null;
  void enqueueBackgroundTask('market:index-recheck',async()=>{
    const payload=await getIndexBarSnapshot({force:true});
    indexBarCache={payload,ts:Date.now()};
    return payload;
  },{priority:'high',dedupeKey:'market:index-recheck'}).catch(error=>console.error('[market] index recheck failed:',error?.message||error));
  return {ok:probes.some(item=>item.ok),ts:Date.now(),probes};
}

// ---------- 静态文件 ----------
function sendFile(res, filePath) {
  fs.readFile(filePath, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream' };
    if (ext === '.html') headers['Cache-Control'] = 'no-store, no-cache, must-revalidate';
    else if (ext === '.js' || ext === '.mjs' || ext === '.cjs' || ext === '.css') headers['Cache-Control'] = 'no-cache, must-revalidate';
    res.writeHead(200, headers);
    res.end(buf);
  });
}

// 3456 反向代理与 reconcile 已移除：股票监控看板完全本地化（./stock_engine.mjs）。

// ---------- 主服务 ----------

const server = http.createServer(async (req, res) => {
  const requestStartedAt = Date.now();
  const requestClock = performance.now();
  let responseEndedAt = null;
  const originalEnd = res.end;
  res.end = function(...args) { responseEndedAt = performance.now(); return originalEnd.apply(this,args); };
  const u = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = u.pathname;

  // MCP has its own loopback and Origin validation in mcp_server.mjs.  Native
  // MCP clients legitimately omit Origin, so do not apply browser CSRF rules.
  if (p !== '/mcp' && isStateChangingMethod(req.method) && !isSameOriginRequest(req)) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: false, error: '跨站写请求被拒绝' }));
  }
  // 性能埋点：所有 API 请求（非静态文件）都测量，写入 SQLite runtime_metrics + 慢请求(>=500ms)写 perf.log
  const isApiPath = p === '/mcp' || p === '/stock-snapshot' || p === '/stock-analysis'
    || p.startsWith('/stock/') || p.startsWith('/stock-') || p.startsWith('/tracker/')
    || p.startsWith('/radar/') || p.startsWith('/news/') || p.startsWith('/alerts')
    || p.startsWith('/quant/')
    || p === '/control/status' || p === '/control/settings' || p === '/market/index-bar' || p === '/market/status'
    || p === '/data/health' || p === '/data/health/recheck';
  if (isApiPath) {
    res.once('finish', () => {
      const durationMs = Date.now() - requestStartedAt;
      if(p === '/control/status') {
        const end = responseEndedAt ?? performance.now();
        const timing = {handlerToEndMs:end-requestClock,endToFinishMs:performance.now()-end,eventLoop:eventLoopSample};
        try { fs.appendFileSync(PERF_LOG_FILE, `${new Date().toISOString()} [control-timing] ${JSON.stringify(timing)}\n`); } catch {}
      }
      try { recordRuntimeMetric({ endpoint: p, durationMs, statusCode: res.statusCode }); } catch {}
      if (durationMs >= 500) {
        const line = `${new Date().toISOString()} [slow] ${req.method} ${p} ${res.statusCode} ${durationMs}ms\n`;
        try { fs.appendFileSync(PERF_LOG_FILE, line); } catch {}
      }
    });
  }

  if (p.startsWith('/rsi6/api/')) return serveRsi6(req, res, u);

  let file = null;
  if (p === '/') file = path.join(APP_DIR, 'land.html'); // 根路径：项目门户落地页
  else if (p === '/stock') file = path.join(APP_DIR, 'stock.html');
  else if (p === '/macro') file = path.join(APP_DIR, 'macro.html');
  else if (p === '/macro.js') file = path.join(APP_DIR, 'macro.js');
  else if (p === '/tracker') file = path.join(APP_DIR, 'tracker.html');
  else if (p === '/radar') file = path.join(APP_DIR, 'radar.html');
  else if (p === '/control') file = path.join(APP_DIR, 'control.html');
  else if (p === '/shared.css') file = path.join(APP_DIR, 'shared.css');
  else if (p === '/workspace-theme.css') file = path.join(APP_DIR, 'workspace-theme.css');
  else if (p === '/land.css') file = path.join(APP_DIR, 'land.css');
  else if (p === '/radar.css') file = path.join(APP_DIR, 'radar.css');
  else if (p === '/tracker.css') file = path.join(APP_DIR, 'tracker.css');
  else if (p === '/stock.css') file = path.join(APP_DIR, 'stock.css');
  else if (p === '/tracker.js') file = path.join(APP_DIR, 'tracker.js');
  else if (p === '/sortable-list.js') file = path.join(APP_DIR, 'sortable-list.js');
  else if (p === '/dashboard-shared.js') file = path.join(APP_DIR, 'dashboard-shared.js');
  else if (p === '/radar.js') file = path.join(APP_DIR, 'radar.js');
  // Radar V2 的浏览器辅助模块统一以 radar-*.mjs 命名；用受限模式提供，
  // 避免新增 import 后漏登记白名单，导致整个 ES 模块图因 404 而无法启动。
  else if (/^\/radar-[a-z0-9-]+\.mjs$/i.test(p)) file = path.join(APP_DIR, p.slice(1));
  else if (p === '/control.js') file = path.join(APP_DIR, 'control.js');
  else if (p === '/stock.js') file = path.join(APP_DIR, 'stock.js');
  else if (p === '/action-taxonomy.cjs') file = path.join(APP_DIR, 'action-taxonomy.cjs');
  else if (p === '/market-thresholds.cjs') file = path.join(APP_DIR, 'market-thresholds.cjs');
  else if (p === '/favicon.ico') file = path.join(APP_DIR, 'assets', 'favicon.svg');
  else if (p.startsWith('/vendor/')) file = path.join(APP_DIR, p);
  else if (p.startsWith('/assets/')) file = path.join(APP_DIR, p); // 静态资源（落地页主视觉等）

  if (file) {
    const resolved = path.resolve(file);
    if (!resolved.startsWith(path.resolve(APP_DIR))) { res.writeHead(403); return res.end('403'); }
    return sendFile(res, resolved);
  }

  if (p === '/macro/snapshot' || p === '/macro/push') {
    return serveMacro(req, res, { curlText, pushFeishu, enabled: controlSettings.webhookEnabled && feishuIntegrationStatus().configured }, p);
  }
  if (p === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(getHealthPayload()));
  }

  if (p === '/control/settings') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' });
      return res.end(JSON.stringify({settings:controlSettings,updatedAt:controlUpdatedAt,webhook:feishuIntegrationStatus()}));
    }
    if (req.method === 'POST') {
      let body={};try{body=JSON.parse(await readBody(req)||'{}')}catch{}
      const settings=persistControlSettings(body.settings||body);
      res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ok:true,settings,updatedAt:controlUpdatedAt,webhook:feishuIntegrationStatus()}));
    }
    res.writeHead(405, { 'Content-Type':'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ok:false,error:'Method not allowed'}));
  }
  if (p === '/control/status' && req.method === 'GET') {
    const stages = {};
    const measure = (name, fn) => {const t=performance.now();try{return fn();}finally{stages[name]=+(performance.now()-t).toFixed(2);}};
    const statsStarted=performance.now();
    const statusReads=await radarStatusQueries.query('control');
    stages.statusDatabase=+(performance.now()-statsStarted).toFixed(2);
    const radarStatus=measure('radarStatus',getRadarScanRuntimeStatus);
    if(!statusReads.ok){res.writeHead(503,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify(statusReads));}
    res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' });
    const payload = {
      ts:Date.now(),uptimeSeconds:Math.round(process.uptime()),markets:measure('markets',getAllMarketStatus),
      settings:controlSettings,updatedAt:controlUpdatedAt,webhook:measure('webhook',feishuIntegrationStatus),
      radar:{active:radarStatus.active,inFlightMarkets:radarStatus.inFlightMarkets,lastRuns:radarStatus.lastRuns,stats:statusReads.data.stats},
      backgroundTasks:measure('backgroundTasks',getBackgroundTaskStatus),
      runtimeMetrics:measure('runtimeMetrics',()=>getRuntimeMetrics({hours:24,limit:3000})),
      dataHealth:measure('dataHealth',dataHealthPayload),news:measure('news',()=>getNewsStatus(statusReads.data.news)),
      recentAlerts:measure('recentAlerts',()=>getAlertAudit({limit:40})),
      diagnostics:{stagesMs:stages,eventLoop:eventLoopSample,tracker:trackerStageSample},
    };
    return res.end(JSON.stringify(payload));
  }

  // News acquisition is deliberately cache-first: these endpoints never trigger
  // a market-wide fetch during page rendering. Manual refresh is for diagnostics.
  if (p === '/news/status' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(getNewsStatus()));
  }
  if (p === '/news/articles' && req.method === 'GET') {
    const market = u.searchParams.get('market');
    const symbol = u.searchParams.get('symbol');
    const limit = u.searchParams.get('limit');
    const minPriority = u.searchParams.get('min_priority');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(getNewsArticles({ market, symbol, limit, minPriority })));
  }
  if (p === '/news/refresh' && req.method === 'POST') {
    const result = await refreshNewsSources();
    res.writeHead(result.ok ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }
  // 分组列表：仅来自 watchlist.group_key（用户手动配置，唯一来源）
  if (p === '/stock/groups' && req.method === 'GET') {
    const groups = getAllGroups();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, groups }));
  }

  // ===== 机会雷达 V2 HTTP 路由（唯一的雷达运行时）=====

  // v2 扫描状态
  if (p === '/radar/status' && req.method === 'GET') {
    const diagnostics=await radarStatusQueries.query('diagnostics');
    if(!diagnostics.ok){res.writeHead(503,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify(diagnostics));}
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      ...getRadarScanRuntimeStatus(),
      ...diagnostics.data,
      scheduler: getRadarSchedulerState(),
    }));
  }

  // v2 手动触发扫描（不占用生产后台队列，v2 有自己的并发池；setImmediate 异步触发避免阻塞 HTTP 响应）
  // feature flag 关闭时拒绝请求，防止绕过自动调度限制发起全市场扫描
  if (p === '/radar/refresh' && req.method === 'POST') {
    // F.2-2: 拆分 feature flag——scanner 写操作受 RADAR_SCANNER_ENABLED 控制
    // （RADAR_ENABLED=1 作为兼容别名，同时启用 scanner + dossier）
    const scannerEnabled = String(process.env.RADAR_SCANNER_ENABLED || process.env.RADAR_ENABLED || '').trim() === '1';
    if (!scannerEnabled) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'radar_v2_disabled', message: '设置 RADAR_SCANNER_ENABLED=1 启用 v2 扫描' }));
    }
    const bodyStr = await readBody(req);
    let body = {}; try { body = JSON.parse(bodyStr || '{}'); } catch {}
    const market = body.market || null;
    const taskKey = `radar_v2:${market || 'all'}`;
    // F.3-1: 手动扫描完成后补 observation 关联（与 onRunComplete 一致）
    // dossier 未启用时不关联（linkObservationsForRun 需要 dossier 表）
    const dossierEnabledForRefresh = String(process.env.RADAR_DOSSIER_ENABLED || process.env.RADAR_ENABLED || '').trim() === '1';
    setImmediate(() => {
      runRadarScan({ market, trigger: 'manual', scanMode: 'official' })
        .then(result => {
          invalidateRadarQueries();
          if (!dossierEnabledForRefresh || !result?.ok) return;
          // 单市场：result.runId 非空
          if (result.runId != null && result.status === 'complete') {
            try {
              const lr = linkObservationsForRun({ market: result.market, runId: result.runId });
              if (lr.linked_total > 0) console.log(`[radar_v2] manual ${result.market} run#${result.runId} 关联 ${lr.linked_total} 个 observation`);
            } catch (e) { console.log(`[radar_v2] manual ${result.market} dossier 关联失败: ${e.message}`); }
            return;
          }
          // 多市场：遍历 perMarket（每个市场有独立 runId）
          if (Array.isArray(result.perMarket)) {
            for (const pm of result.perMarket) {
              if (pm.status === 'complete' && pm.runId != null) {
                try {
                  const lr = linkObservationsForRun({ market: pm.market, runId: pm.runId });
                  if (lr.linked_total > 0) console.log(`[radar_v2] manual ${pm.market} run#${pm.runId} 关联 ${lr.linked_total} 个 observation`);
                } catch (e) { console.log(`[radar_v2] manual ${pm.market} dossier 关联失败: ${e.message}`); }
              }
            }
          }
        })
        .catch(error => console.error(`[radar_v2] manual refresh failed ${market || 'all'}:`, error?.message || error));
    });
    res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, accepted: true, market: market || null, taskKey }));
  }

  // v2 手动触发 pending observation 关联（reconcilePendingRuns）
  // dossier producer 默认每小时才跑一次，部署后等待验证时间过长。
  // 此端点允许手动触发一次全局调和，立即为 pending 的 complete/partial run 补 observation。
  if (p === '/radar/reconcile' && req.method === 'POST') {
    const dossierEnabled = String(process.env.RADAR_DOSSIER_ENABLED || process.env.RADAR_ENABLED || '').trim() === '1';
    if (!dossierEnabled) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'dossier_disabled', message: '设置 RADAR_DOSSIER_ENABLED=1 启用 dossier 功能' }));
    }
    setImmediate(() => {
      try {
        const result = reconcilePendingRuns({ limit: 500 });
        console.log(`[radar_v2] 手动触发调和完成: 关联 ${result.linked_total} 个 observation（${result.runs_processed} runs）`);
      } catch (e) {
        console.log(`[radar_v2] 手动调和失败: ${e.message}`);
      }
    });
    res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, accepted: true, message: '调和任务已触发' }));
  }

  // v2 top 候选
  if (p === '/radar/candidates' && req.method === 'GET') {
    const market = u.searchParams.get('market');
    const limit = Number(u.searchParams.get('limit')) || 50;
    const tier = u.searchParams.get('tier') || undefined;
    const result = getRadarTopCandidates({ market, limit, tier });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 候选详情（含 outcome）
  if (p === '/radar/candidate-detail' && req.method === 'GET') {
    const market = u.searchParams.get('market');
    const symbol = u.searchParams.get('symbol');
    const result = getRadarCandidateDetail(market, symbol);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 扫描历史
  if (p === '/radar/runs' && req.method === 'GET') {
    const market = u.searchParams.get('market') || undefined;
    const limit = Number(u.searchParams.get('limit')) || 20;
    const result = getRadarRunHistory({ market, limit });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 扫描统计
  if (p === '/radar/stats' && req.method === 'GET') {
    const result = await getRadarScanStats();
    res.writeHead(result.ok ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 研究档案列表（只读）
  // RESEARCH_ONLY：所有 dossier 都是研究对象，不进入机会排序。
  // 不受 RADAR_ENABLED 开关限制——即使调度器未运行，历史 dossier 仍可查询。
  if (p === '/radar/dossiers' && req.method === 'GET') {
    const market = u.searchParams.get('market') || undefined;
    // status 未传 → 默认 active；status='' → 透传空串，listDossiers 内部转 null 返回所有状态
    const rawStatus = u.searchParams.get('status');
    const status = rawStatus === null ? 'active' : rawStatus;
    const channel = u.searchParams.get('channel') || undefined;
    const limit = Number(u.searchParams.get('limit')) || 50;
    const result = listRadarDossiers({ market, status, channel, limit });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 研究档案详情（含 source_refs、observations、评估审计）
  if (p === '/radar/dossier-detail' && req.method === 'GET') {
    const id = Number(u.searchParams.get('id'));
    // The archive is a formal model timeline. Manual scans stay queryable for
    // diagnostics but must not visually duplicate historical/formal records.
    const result = getRadarDossierDetail(id, { includeManual: false });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 投资机会列表（confirmed dossier + candidate 聚合，按优先级排序）
  if (p === '/radar/opportunities' && req.method === 'GET') {
    const market = u.searchParams.get('market') || undefined;
    const channel = u.searchParams.get('channel') || undefined;
    const limit = Number(u.searchParams.get('limit')) || 50;
    const result = listRadarOpportunities({ market, channel, limit });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 按股票聚合列表（跨通道 distinct symbol，全状态）
  if (p === '/radar/symbols' && req.method === 'GET') {
    const market = u.searchParams.get('market') || undefined;
    const channel = u.searchParams.get('channel') || undefined;
    const limit = Number(u.searchParams.get('limit')) || 100;
    const offset = Number(u.searchParams.get('offset')) || 0;
    const search = u.searchParams.get('search') || '';
    const result = await radarQueries.query('archive', { market, channel, limit, offset, search });
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // v2 研究候选池（持续候选池模型：衰减+综合评分+分桶）
  // GET  /radar/queue          — 查询候选池（按综合评分降序）
  // POST /radar/queue/dismiss  — 标记不感兴趣（永久排除）
  // POST /radar/queue/restore  — 恢复到候选池
  if (p === '/radar/queue' && req.method === 'GET') {
    const market = u.searchParams.get('market') || undefined;
    const limit = Number(u.searchParams.get('limit')) || 30;
    const search = u.searchParams.get('search') || undefined;
    const result = await listRadarResearchQueue({ market, limit, search });
    res.writeHead(result.ok ? 200 : 503, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }
  if (p === '/radar/queue/dismiss' && req.method === 'POST') {
    const market = (u.searchParams.get('market') || '').toUpperCase();
    const symbol = (u.searchParams.get('symbol') || '').toUpperCase();
    const result = dismissRadarSymbol(market, symbol);
    if(result.ok)invalidateRadarQueries();
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }
  if (p === '/radar/queue/restore' && req.method === 'POST') {
    const market = (u.searchParams.get('market') || '').toUpperCase();
    const symbol = (u.searchParams.get('symbol') || '').toUpperCase();
    const result = restoreRadarSymbol(market, symbol);
    if(result.ok)invalidateRadarQueries();
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // GET /radar/queue/dismissed — 已"不感兴趣"的标的列表（已隐藏标的管理）
  if (p === '/radar/queue/dismissed' && req.method === 'GET') {
    const market = u.searchParams.get('market') || undefined;
    const result = listRadarDismissedSymbols(market);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // POST /radar/asset-audit — 设置证券分类审计（P0-5）
  // body: { market, symbol, asset_category, note? }
  if (p === '/radar/asset-audit' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => {
      try {
        const parsed = JSON.parse(body || '{}');
        const market = (parsed.market || '').toUpperCase();
        const symbol = (parsed.symbol || '').toUpperCase();
        const assetCategory = parsed.asset_category || '';
        const note = parsed.note || null;
        const result = setRadarAssetAudit(market, symbol, assetCategory, { source: 'manual', note });
        if(result.ok)invalidateRadarQueries();
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(result));
      } catch (e) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, data: null, error: String(e && e.message || e) }));
      }
    });
    return;
  }

  // v2 按股票查询全部 dossier（按 channel 分组，全状态）
  // 审计修正（性能）：默认 summary 首屏瘦身载荷（每通道最近 10 个 dossier、
  // 每 dossier 最新 3 条 observation，不带 evaluations/source_refs——下钻已走
  // /radar/dossier/detail 懒加载）；?mode=full 返回完整档案。
  if (p === '/radar/symbol-dossiers' && req.method === 'GET') {
    const market = (u.searchParams.get('market') || '').toUpperCase();
    const symbol = (u.searchParams.get('symbol') || '').toUpperCase();
    const mode = u.searchParams.get('mode') === 'full' ? 'full' : 'summary';
    const result = getRadarDossiersBySymbol(market, symbol, { includeManual: false, mode });
    if (result.ok && result.data && ['US', 'HK'].includes(market) && symbol) {
      let liveQuote = null;
      try {
        liveQuote = await Promise.race([
          fetchQuote(market, symbol),
          new Promise(resolve => setTimeout(() => resolve(null), 2200)),
        ]);
      } catch { liveQuote = null; }
      if (liveQuote && !Number.isFinite(liveQuote.quoteTs)) {
        liveQuote = { ...liveQuote, quoteTs: Date.now() };
      }
      const fundamentalPositive = Array.isArray(result.data.groups) && result.data.groups.some(
        g => g.channel === 'fundamental' && g.dossiers?.[0]?.dossier?.direction === 'positive',
      );
      result.data.trade_plan = buildRadarTradePlan(getRadarDb(), {
        market,
        symbol,
        name: result.data.name || liveQuote?.name || '',
        assetCategory: result.data.eligibility?.asset_category || null,
        bonusMultiplier: fundamentalPositive ? 1.25 : 1.0,
        liveQuote,
      });
      if (liveQuote?.price > 0 && result.data.latest_price == null) {
        result.data.latest_price = Number(liveQuote.price);
      }
    }
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // C8: Refresh direct trade plan with real-time quote check on Opportunity Radar.
  if (p === '/radar/trade-plan' && req.method === 'GET') {
    const market = (u.searchParams.get('market') || '').toUpperCase();
    const symbol = (u.searchParams.get('symbol') || '').toUpperCase();
    if (!market || !symbol) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'market 与 symbol 必填' }));
    }
    let liveQuote = null;
    try {
      liveQuote = await Promise.race([
        fetchQuote(market, symbol),
        new Promise(resolve => setTimeout(() => resolve(null), 2500)),
      ]);
    } catch { liveQuote = null; }
    if (liveQuote && !Number.isFinite(liveQuote.quoteTs)) {
      liveQuote = { ...liveQuote, quoteTs: Date.now() };
    }
    const rdb = getRadarDb();
    const auditRow = rdb.prepare('SELECT asset_category FROM radar_v2_asset_audit WHERE market=? AND symbol=?').get(market, symbol);
    const univRow = rdb.prepare('SELECT name FROM radar_universe_members WHERE market=? AND symbol=?').get(market, symbol);
    const fundRow = rdb.prepare(`
      SELECT 1 FROM radar_v2_dossiers
      WHERE market=? AND symbol=? AND channel='fundamental' AND direction='positive' AND status IN ('active','confirmed')
      LIMIT 1
    `).get(market, symbol);
    const plan = buildRadarTradePlan(rdb, {
      market,
      symbol,
      name: liveQuote?.name || univRow?.name || '',
      assetCategory: auditRow?.asset_category || null,
      bonusMultiplier: fundRow ? 1.25 : 1.0,
      liveQuote,
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, data: plan }));
  }

  // C8: Direct buy execution from Opportunity Radar -> auto-add to watchlist + record holding & stop-loss.
  if (p === '/radar/execute-buy' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const parsed = JSON.parse(body || '{}');
      const outcome = executeRadarDirectBuy({
        market: parsed.market,
        symbol: parsed.symbol,
        shares: parsed.shares,
        price: parsed.price,
        fee: parsed.fee,
        date: parsed.date,
        note: parsed.note,
        stopLoss: parsed.stopLoss,
      });
      invalidateRadarQueries();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(outcome));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: e?.message || String(e) }));
    }
  }

  // === Quant 多因子低频策略接口 ===
  if (p === '/quant/mf-summary' && req.method === 'GET') {
    const summary = getQuantMfSummary(getRadarDb());
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(summary));
  }
  if (p === '/quant/mf-run' && req.method === 'POST') {
    const body = await readBody(req);
    let parsed = {};
    try { parsed = JSON.parse(body || '{}'); } catch {}
    const markets = Array.isArray(parsed.markets) && parsed.markets.length ? parsed.markets : ['US', 'HK'];
    const syncBars = parsed.syncBars !== false;
    const syncMacro = parsed.syncMacro !== false;
    const syncSec = parsed.syncSec === true;
    const forceRebalance = parsed.forceRebalance === true;
    enqueueAnalyticsTask('quant:manual-run', async () => {
      await runQuantMfPipeline({
        db: getRadarDb(),
        markets,
        syncBars,
        syncMacro,
        syncSec,
        forceRebalance,
      });
    }, { priority: 'normal', dedupeKey: 'quant:manual-run' }).catch(e => {
      console.error('[quant_mf] 手动触发失败:', e?.message || e);
    });
    res.writeHead(202, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ ok: true, queued: true, markets }));
  }
  if (p === '/quant/mf-ingest' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const parsed = JSON.parse(body || '{}');
      const result = ingestQuantMfPayload(getRadarDb(), parsed, { force: parsed.force === true });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: e?.message || String(e) }));
    }
  }

  // V2-owned context APIs（前端只调用此命名空间）
  // 日K线（从 radar_v2_bars 读取，含复权类型与数据质量标记）
  if (p === '/radar/kline' && req.method === 'GET') {
    const market = u.searchParams.get('market') || '';
    const symbol = u.searchParams.get('symbol') || '';
    const days = Number(u.searchParams.get('days')) || 120;
    const result = getRadarKline(market, symbol, days);
    res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(result));
  }

  // 财务数据：只读 Radar V2 自有事实表；页面加载绝不触发网络抓取。
  if (p === '/radar/financial' && req.method === 'GET') {
    const market = String(u.searchParams.get('market') || '').toUpperCase();
    const symbol = String(u.searchParams.get('symbol') || '').toUpperCase();
    const history = market && symbol ? getV2FinancialHistory.all(market, symbol, 24) : [];
    if (!history.length) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'v2 financial facts not found' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      ok: true,
      data: { latest: history[0], history },
      as_of: Date.now(),
      source: 'radar_v2_financial_facts',
    }));
  }

  // ===== 股票监控看板（本地引擎 + 本服务自管端点）=====
  // 财报日历：查询单支股票的下一次财报日期（详情页用）
  if (p === '/stock/earnings-next') {
    const sym = (u.searchParams.get('symbol') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const mkt = (u.searchParams.get('market') || '').toUpperCase();
    if (!sym || !mkt) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'need symbol and market' })); }
    const row = getNextEarnings(sym, mkt);
    const summary = summarizeEarningsProximity(row, { maxAgeHours: getEarningsPolicy().calendarMaxAgeHours });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(summary));
  }

  // 财报日历：查询未来 N 天内所有 watchlist 股票的财报日程（列表提示用，默认 14 天）
  if (p === '/stock/earnings-upcoming') {
    const days = Math.max(1, Math.min(90, Number(u.searchParams.get('days')) || 14));
    const policy = getEarningsPolicy();
    const rows = getAllUpcomingEarnings(days)
      .map(row => summarizeEarningsProximity(row, { maxAgeHours: policy.calendarMaxAgeHours }))
      .filter(Boolean);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(rows));
  }
  if (p === '/stock/earnings-status') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ policy: getEarningsPolicy(), markets: getEarningsCalendarStatus() }));
  }

  // 顶部大盘指数条：跨看板共享，跟随股票看板刷新频率
  // 端点缓存 5s，避免多看板同时请求时重复抓取；mini 走势在模块内 1h 缓存
  if (p === '/market/index-bar') {
    const now = Date.now();
    if (indexBarCache && now - indexBarCache.ts < 5000) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(indexBarCache.payload));
    }
    getIndexBarSnapshot().then(payload => {
      indexBarCache = { payload, ts: Date.now() };
      if (res.writableEnded) return;
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(payload));
    }).catch(e => {
      if (res.writableEnded) return;
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: String(e.message || e) }));
    });
    return;
  }

  // 信号提醒路由集中分发到 ./alert_engine.mjs（/alerts/integration、/stock/alert-settings、/stock/alerts、/tracker/alerts）
  if (await registerAlertRoutes(req, res, p, u, readBody)) return;

  // MCP 只读接口（Streamable HTTP）：让 AI agent 读取看板数据。仅暴露查询类工具。
  if (await registerMcpRoutes(req, res, p, u, readBody, mcpDeps)) return;

  if (p === '/market/status' && req.method === 'GET') {
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
    return res.end(JSON.stringify(getAllMarketStatus()));
  }
  if (p === '/data/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' });return res.end(JSON.stringify(dataHealthPayload()));
  }
  if (p === '/data/health/recheck' && req.method === 'POST') {
    try {
      let body={};try{body=JSON.parse(await readBody(req)||'{}')}catch{}
      const result=await recheckStockDataSources(body.markets);
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return res.end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(500,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return res.end(JSON.stringify({ok:false,error:error.message}));
    }
  }
  if (p === '/backup/create' && req.method === 'POST') {
    try{const out=await enqueueBackgroundTask('database:manual-backup',()=>createDatabaseBackup('manual'),{priority:'high',dedupeKey:'database:backup'});res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify(out));}
    catch(e){res.writeHead(500,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify({ok:false,error:e.message}));}
  }
  if (p === '/backup/verify' && req.method === 'POST') {
    try{const task=enqueueMaintenanceTask('database:verify-backup',()=>verifyDatabaseBackup(),{priority:'low',dedupeKey:'database:verify-backup'});void task.catch(error=>console.error('[backup] verify failed',error.message));res.writeHead(202,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify({ok:true,status:'queued'}));}
    catch(e){res.writeHead(500,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify({ok:false,error:e.message}));}
  }
  if (p === '/backup/download' && req.method === 'GET') {
    const s=getBackupStatus();if(!s.latest){res.writeHead(404);return res.end('No backup');}const file=path.join(s.directory,s.latest);
    res.writeHead(200,{'Content-Type':'application/vnd.sqlite3','Content-Disposition':`attachment; filename="${s.latest}"`});return fs.createReadStream(file).pipe(res);
  }
  if (p === '/backup/export' && req.method === 'GET') {
    const out={exported_at:new Date().toISOString(),watchlist:getWatchlist(),stock_positions:getStockPositions(),tracker_pairs:getTrackerPairs(),tracker_positions:getTrackerPositions(),alert_settings:getAlertSettings()};
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':'attachment; filename="market-dashboard-config.json"'});return res.end(JSON.stringify(out,null,2));
  }
  // P0：从备份恢复数据库。dryRun=true 只做演练（quick_check + schema 对比）；dryRun=false 实际替换并 process.exit(0) 重启。
  // 安全约束：dryRun=false 必须带 confirm:true 才能执行（避免误触发）
  if (p === '/backup/restore' && req.method === 'POST') {
    let params = {};
    try { params = JSON.parse(await readBody(req) || '{}'); } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: '请求体不是合法 JSON' }));
    }
    if (!params.backupPath) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: 'backupPath required' }));
    }
    const dryRun = Boolean(params.dryRun);
    if (!dryRun && params.confirm !== true) {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: '实际恢复需带 confirm:true（高危操作，会替换生产 DB 并重启进程）' }));
    }
    try {
      const result = restoreDatabaseBackup({ backupPath: params.backupPath, dryRun });
      res.writeHead(result.ok ? 200 : 500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: e.message }));
    }
  }
  if (p === '/tracker/nav-audit' && req.method === 'GET') {
    const pid=Number(u.searchParams.get('pair')||u.searchParams.get('pair_id'));res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify(getTrackerNavAudit(pid)));
  }
  if (p === '/tracker/calibration' && req.method === 'GET') {
    const pid = Number(u.searchParams.get('pair') || u.searchParams.get('pair_id'));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    if (pid > 0) return res.end(JSON.stringify(getTrackerCalibrationStatus(pid)));
    const rows = trackerPairs.filter(x => x.active !== 0).map(x => getTrackerCalibrationStatus(x.id));
    return res.end(JSON.stringify(rows));
  }
  if (p === '/tracker/calibration' && req.method === 'POST') {
    const bodyStr = await readBody(req);
    let b; try { b = JSON.parse(bodyStr || '{}'); } catch { b = {}; }
    if (b.action === 'manual_nav') {
      const out = calibrateTrackerManualNav({
        pairId: b.pair_id,
        date: b.date,
        nav: b.nav,
        premium: b.premium,
      });
      if (!out.ok) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(out));
      }
      await refreshTracker();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(out));
    }
    try {
      const pid = Number(b.pair_id) > 0 ? Number(b.pair_id) : null;
      const days = Number(b.days) > 0 ? Number(b.days) : 0;
      const result = await runTrackerCalibration({ pairId: pid, days, syncFxFn: backfillKnownTrackerFx });
      await refreshTracker();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({
        ok: true,
        result,
        status: pid ? getTrackerCalibrationStatus(pid) : result.statuses,
      }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: false, error: e.message }));
    }
  }
  // 溢价率历史分布：从 tracker_signal_audit 拉取历史 premium 样本，返回分位数 + 直方图
  // 用于判断"当前溢价率在历史上算不算极端"——支持买点决策
  if (p === '/tracker/premium-distribution' && req.method === 'GET') {
    const pid = Number(u.searchParams.get('pair') || u.searchParams.get('pair_id'));
    const days = Number(u.searchParams.get('days')) || 30;
    const buckets = Number(u.searchParams.get('buckets')) || 20;
    if (!(pid > 0)) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'invalid pair_id' })); }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(getPremiumDistribution(pid, { days, buckets })));
  }
  if (p === '/stock/signal-audit' && req.method === 'GET') {
    const symbol=String(u.searchParams.get('symbol')||'').toUpperCase().replace(/[^A-Z0-9]/g,''), limit=Math.min(1000,Math.max(1,Number(u.searchParams.get('limit'))||120));
    const all=u.searchParams.get('all')==='1',rows=getStockSignalAudit(symbol,all?limit:Math.max(limit*8,200));
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});return res.end(JSON.stringify((all?rows:transitionsOnly(rows)).slice(0,limit)));
  }

  // === 情绪交叉验证 ===
  // 其余 /stock* 全部交由本地引擎模块处理（watchlist/positions 走 SQLite，snapshot/analysis/extended/k线 走腾讯/雅虎，不再依赖 3456）
  if (p.startsWith('/stock')) return stockHandler(req, res);

  // ===== 2x ETF 追踪看板（自建数据层）=====
  // 持仓写入口已收敛到股票监控看板（/stock 事件体系）；
  // /tracker/positions 与 /tracker/position-lots 路由随 tracker 前端持仓 tab 一并移除。
  if (p === '/tracker/signal-audit' && req.method === 'GET') {
    const pairId=Math.round(Number(u.searchParams.get('pair_id'))||0), limit=Math.min(1000,Math.max(1,Number(u.searchParams.get('limit'))||120));
    res.writeHead(200, { 'Content-Type':'application/json; charset=utf-8' });
    const all=u.searchParams.get('all')==='1',rows=getTrackerSignalAudit(pairId,all?limit:Math.max(limit*8,200));
    return res.end(JSON.stringify((all?rows:transitionsOnly(rows,'final_signal')).slice(0,limit)));
  }
  if (p === '/tracker/latest') {
    const rows = trackerPairs.filter(x => x.active !== 0).map(x => trkCache.get(x.id)).filter(Boolean);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(rows));
  }
  if (p === '/tracker/history') {
    const pid = parseInt(u.searchParams.get('pair') || '0', 10);
    const minutes = Math.min(14 * 24 * 60, Math.max(5, parseInt(u.searchParams.get('minutes') || '240', 10)));
    const since = Date.now() - minutes * 60000;
    const out = getTrackerIntradayHistory(pid, since);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(out));
  }
  if (p === '/tracker/pairs') {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(trackerPairs));
    }
    if (req.method === 'POST') {
      const bodyStr = await readBody(req);
      let b; try { b = JSON.parse(bodyStr || '{}'); } catch { b = {}; }
      if (b.action === 'update_cost') {
        const pair=updateTrackerPairCost(Number(b.id),b.annual_cost_pct==null?null:Number(b.annual_cost_pct));
        trackerPairs=getTrackerPairs();refreshTracker();
        res.writeHead(pair?200:404, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(pair||{error:'pair not found'}));
      }
      if (b.action === 'reorder') {
        const ids = Array.isArray(b.ids) ? b.ids.map(Number) : [];
        const active = trackerPairs.filter(x => x.active !== 0);
        const valid = ids.length === active.length && new Set(ids).size === ids.length && active.every(x => ids.includes(x.id));
        if (!valid) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'complete unique active id order required' })); }
        trackerPairs = reorderTrackerPairs(ids);
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: true, ids }));
      }
      const etf = String(b.etf || '').trim();
      if (!etf) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: 'etf required' })); }
      if (!(Number(b.leverage) > 0)) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); return res.end(JSON.stringify({ error: '当前版本仅支持杠杆倍率大于 0 的正向产品' })); }
      const pair = addTrackerPair({
        etf, etf_market: String(b.etf_market || 'HK').trim(),
        underlying: b.underlying ? String(b.underlying).trim() : null,
        underlying_market: b.underlying_market ? String(b.underlying_market).trim() : null,
        fx_pair: b.fx_pair ? String(b.fx_pair).trim() : null,
        leverage: Number(b.leverage),
        label: b.label ? String(b.label).trim() : null,
        active: 1, annual_cost_pct:b.annual_cost_pct==null?null:Math.max(0,Number(b.annual_cost_pct)||0),
      });
      trackerPairs = getTrackerPairs();
      refreshTracker();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(pair));
    }
    if (req.method === 'DELETE') {
      const pid = parseInt(u.searchParams.get('id') || '0', 10);
      deleteTrackerPair(pid); trackerPairs = getTrackerPairs();
      trkCache.delete(pid);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ ok: true }));
    }
  }

  // 未知路径：不再代理到 3456（看板已完全本地化），返回 404。
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found: ' + p);
});

server.listen(FRONT_PORT, FRONT_HOST, () => {
  console.log(`[front] 看板前端已启动: http://${FRONT_HOST === '0.0.0.0' ? '127.0.0.1' : FRONT_HOST}:${FRONT_PORT}/stock  (股票监控看板已完全本地化，不再依赖 3456)`);
  // Production keeps its historical default.  A local/open-source launcher can
  // explicitly set this to 0 so a first run never starts network-backed jobs.
  const backgroundAutomationEnabled = String(process.env.MARKET_DASHBOARD_BACKGROUND_ENABLED ?? '1').trim() !== '0';
  if (backgroundAutomationEnabled) {
    startRsi6().catch(error => console.error('[rsi6] initialization failed', error));
  initStockEngine({ runBackgroundTask:enqueueAnalyticsTask }).catch((e) => console.error('[stock-engine] init failed', e.message));
  console.log('[store] 自选股/持仓由 ./stock_engine.mjs 经 SQLite 管理');
  scheduleNewsIngestion({ runTask: enqueueIngestionTask });
  console.log('[news] 新闻采集已启动（港交所公告 10 分钟；新浪 7x24 与财联社电报 5 分钟；本地 SQLite 去重）');
  // v2 调度默认关闭，避免全市场冷启动堵塞生产后台队列。
  // F.2-2: 拆分 feature flag——scanner 和 dossier 可独立启用
  //   - RADAR_SCANNER_ENABLED=1：启用全市场扫描调度器（重操作）
  //   - RADAR_DOSSIER_ENABLED=1：启用官方事件 dossier producer（轻操作，可独立 shadow 运行）
  //   - RADAR_ENABLED=1：兼容别名，同时启用 scanner + dossier
  // 只读 API（/radar/candidates、/radar/dossiers 等）不受任何开关限制。
  const v2ScannerEnabled = String(process.env.RADAR_SCANNER_ENABLED || process.env.RADAR_ENABLED || '').trim() === '1';
  const v2DossierEnabled = String(process.env.RADAR_DOSSIER_ENABLED || process.env.RADAR_ENABLED || '').trim() === '1';

  // === 自动资产审计（轻操作：规则分类 provisional，无任何开关依赖） ===
  // 审计修正：资产分类不能挂在扫描调度开关下（生产环境 scanner 默认关闭，
  // 挂 scheduleRadar 会导致审计永不执行）。幂等 + 分批让出，首轮延迟 120s。
  startAutoAssetAuditLoop();

  // 正式数据契约修复：即使 scanner 开关暂时关闭，也要在启动时隔离旧版本
  // 错误创建的周末/节假日 scheduled_daily run，避免只读 API 与反馈样本继续消费。
  const invalidDaily = reconcileNonTradingDayScanJobs();
  if (invalidDaily.reconciled > 0) {
    console.log(`[radar_v2] 已隔离 ${invalidDaily.reconciled} 个非交易日 scheduled_daily job`);
  } else if (!invalidDaily.ok) {
    console.log(`[radar_v2] 非交易日 job 核验失败: ${invalidDaily.error}`);
  }

  // === Scanner 调度（重操作：全市场扫描） ===
  if (v2ScannerEnabled) {
    scheduleRadar({
      onRunComplete: ({ market, trigger, result }) => {
        invalidateRadarQueries();
        console.log(`[radar_v2] ${market} ${trigger} 完成: ok=${result?.ok}, status=${result?.status ?? 'n/a'}, candidates=${result?.candidatesCount ?? 0}`);
        // F.1-5 + F.2-3: 扫描完成后按本次 run 增量关联（仅当 dossier 也启用时）。
        // 只在 run.status='complete' 时补（partial/failed run 的 candidate 不完整，不关联）。
        // linkObservationsForRun 只处理本次 run 的 candidate，不遍历所有 dossier。
        if (v2DossierEnabled && result?.ok && result?.status === 'complete' && result?.runId != null) {
          try {
            const linkResult = linkObservationsForRun({ market, runId: result.runId });
            if (linkResult.linked_total > 0) {
              console.log(`[radar_v2] ${market} run#${result.runId} 增量关联 ${linkResult.linked_total} 个 observation`);
            }
          } catch (e) {
            console.log(`[radar_v2] ${market} dossier 关联失败: ${e.message}`);
          }
        }
        // 步骤 6: 趋势 Shadow——只接受 scheduled_daily + complete + runId，投递去重异步任务
        // P0: 不在回调中同步跑，通过 enqueueBackgroundTask + setImmediate 让出事件循环
        if (trigger === 'scheduled_daily' && result?.ok && result?.status === 'complete' && result?.runId != null) {
          const trendTaskKey = `trend:${market}:${result.runId}`;
          enqueueBackgroundTask(trendTaskKey, () => produceTrendForRunIfEnabledAsync({ market, runId: result.runId }), {
            priority: 'low',
            dedupeKey: trendTaskKey,
          }).then(trendResult => {
            if (trendResult?.skipped) {
              // 趋势未启用，静默跳过
            } else if (trendResult?.ok) {
              const st = trendResult.stats || {};
              console.log(`[radar_trend] ${market} run#${result.runId} 趋势生产完成: ${trendResult.incomplete ? 'incomplete' : 'done'} baseline=${st.baseline || 0} transitioned=${st.transitioned || 0} dossiers=${st.dossiers_generated || 0}`);
            } else {
              console.log(`[radar_trend] ${market} run#${result.runId} 趋势生产失败: ${trendResult?.error}`);
            }
          }).catch(e => console.log(`[radar_trend] ${market} run#${result.runId} 异步任务异常: ${e.message}`));

          // screener 榜单注入：从东财榜单 + radar_v2_bars 自算（K 线在扫描期间已落库，
          // 与 trend 无依赖，各自独立通道）。RADAR_SCREENER_ENABLED 控制市场白名单。
          if (isScreenerEnabledForMarket(market)) {
            const screenerKey = `screener:${market}:${result.runId}`;
            enqueueBackgroundTask(screenerKey, () => produceScreenerDossiersForRun({ market, runId: result.runId }), {
              priority: 'low',
              dedupeKey: screenerKey,
            }).then(sr => {
              if (sr?.ok) console.log(`[radar_screener] ${market} run#${result.runId} 注入 ${sr.created} 条（source=${sr.source}, considered=${sr.considered}）`);
            }).catch(e => console.log(`[radar_screener] ${market} run#${result.runId} 异常: ${e.message}`));
          }

          // 盘后扫描聚合推送：风险待核验 + 今日新进入候选池
          // 复用 trend 任务后的时间窗口，避免与重操作并发；通知本身是 fire-and-forget
          setImmediate(async () => {
            try {
              const digestResult = await getRadarDigestData(market);
              if (digestResult?.ok && digestResult.data) {
                sendRadarDigest(market, digestResult.data).catch(e =>
                  console.log(`[radar_v2] ${market} digest 推送异常: ${e.message}`)
                );
              } else {
                console.log(`[radar_v2] ${market} digest 数据查询失败: ${digestResult?.error || 'unknown'}`);
              }
            } catch (e) {
              console.log(`[radar_v2] ${market} digest 数据查询异常: ${e.message}`);
            }
          });
        }
      },
    });
    console.log('[radar_v2] scanner 调度已启动（RADAR_SCANNER_ENABLED=1；持久化 job + 串行调度 + cursor 续跑）');
    // screener 启动回补：重启/宕机期间漏掉的日扫 run（change_key 日期幂等，重放安全）
    setTimeout(() => {
      backfillScreenerForRecentRuns({ markets: ['US', 'HK'].filter(isScreenerEnabledForMarket) })
        .then(rs => { const created = rs.reduce((a, r) => a + (r.created || 0), 0); if (created > 0) console.log(`[radar_screener] 启动回补注入 ${created} 条`); })
        .catch(e => console.log('[radar_screener] 启动回补异常: ' + e.message));
    }, 90_000);
  } else {
    console.log('[radar_v2] scanner 调度未启动（默认关闭；设置 RADAR_SCANNER_ENABLED=1 启用）');
  }

  // === Dossier producer 调度（轻操作：官方事件档案，可独立 shadow 运行） ===
  if (v2DossierEnabled) {
    // F.1-5: dossier producer 独立调度入口（不依赖 scanner）。
    // producer 独立运行，避免"先扫描/评分、再发现事件"的旧漏斗（Codex 修正③）。
    // 首次延迟 10 分钟（避开启动峰值），之后每小时一次。
    // 只在三市场各跑一次，lookbackDays=7 覆盖近期事件 + 晚到事件（双窗口扫描）。
    const runDossierProducer = () => {
      for (const market of ['US', 'HK']) {
        try {
          // P0: 先生产 event_facts（news_articles → radar_v2_event_facts），再生产 dossier。
          // 写入 V2 专属的 radar_v2_event_facts，保证 V2 dossier producer（fetchOfficialEvents）
          // 与评分器读取的事件事实不陈旧。双窗口查询覆盖晚到公告。
          const factsResult = produceEventFacts({ market, lookbackDays: 7 });
          if (factsResult.written > 0) {
            console.log(`[radar_v2] ${market} event-fact producer 写入 ${factsResult.written} 条事件事实（skipped=${factsResult.skipped}）`);
          }
          const prodResult = produceEventDossiers({ market, lookbackDays: 7 });
          if (prodResult.created > 0) {
            console.log(`[radar_v2] ${market} dossier producer 创建 ${prodResult.created} 个新档案（existing=${prodResult.existing}, skipped=${prodResult.skipped}）`);
          }
          // F.2-3: producer 创建/升级后只处理本次新建或刚升级 time_quality 的 dossier
          // （不再遍历所有 active dossier，避免长期退化）
          const linkResult = linkObservationsForMarket({ market, onlyRecent: true });
          if (linkResult.linked_total > 0) {
            console.log(`[radar_v2] ${market} dossier 关联 ${linkResult.linked_total} 个 candidate`);
          }
        } catch (e) {
          console.log(`[radar_v2] ${market} dossier producer 错误: ${e.message}`);
        }
      }
      // F.5-2: reconcilePendingRuns 是全局查询（不按 market 过滤），移到市场循环外，
      // 每小时只执行一次，避免三市场各跑一遍全局调和。
      // F.4-2: 持久化重试所有 pending 关联的 complete run（无时间界，停机多久都不丢）。
      // F.5-3: 指数退避防止持续失败的 run 饥饿后续正常 pending run。
      try {
        const reconResult = reconcilePendingRuns({ limit: 500 });
        if (reconResult.linked_total > 0) {
          console.log(`[radar_v2] 调和补关联 ${reconResult.linked_total} 个 observation（${reconResult.runs_processed} runs）`);
        }
      } catch (e) {
        console.log(`[radar_v2] 调和错误: ${e.message}`);
      }
    };
    setTimeout(runDossierProducer, 10 * 60 * 1000);
    setInterval(runDossierProducer, 60 * 60 * 1000);
    console.log('[radar_v2] dossier producer 调度已启动（RADAR_DOSSIER_ENABLED=1；每小时 shadow 运行）');
  } else {
    console.log('[radar_v2] dossier producer 调度未启动（默认关闭；设置 RADAR_DOSSIER_ENABLED=1 启用）');
  }

  // === 趋势 Shadow 调度（轻操作：状态机回放，独立于 scanner/dossier） ===
  // 步骤 6: RADAR_TREND_ENABLED 控制（默认关闭；US/HK 白名单）
  // P0: 启动恢复 + 5 分钟定时 reconcile 走同一后台队列，避免重叠执行
  const v2TrendEnabledMarkets = ['US', 'HK'].filter(m => isTrendEnabledForMarket(m));
  if (v2TrendEnabledMarkets.length > 0) {
    const enabledMarkets = v2TrendEnabledMarkets;
    const runTrendReconcile = () => {
      const reconKey = `trend:reconcile:${enabledMarkets.join(',')}`;
      return enqueueBackgroundTask(reconKey, () => fullTrendReconcileAsync({ backfillLimit: 50, jobLimit: 10 }), {
        priority: 'low',
        dedupeKey: reconKey,
      }).catch(e => console.log(`[radar_trend] reconcile 异常: ${e.message}`));
    };
    // 启动恢复：延迟 30 秒（避开启动峰值），补建遗漏 run + 续跑未完成 job
    setTimeout(runTrendReconcile, 30 * 1000);
    // 定时 reconcile：每 5 分钟一次，续跑 incomplete job + 输出健康报告
    setInterval(runTrendReconcile, 5 * 60 * 1000);
    console.log(`[radar_trend] Shadow 调度已启动（RADAR_TREND_ENABLED=${process.env.RADAR_TREND_ENABLED}; markets=${enabledMarkets.join(',')}; 5min reconcile）`);
  } else {
    console.log('[radar_trend] Shadow 调度未启动（默认关闭；设置 RADAR_TREND_ENABLED=US,HK,CN 启用）');
  }

  // === Fundamental 研究档案调度（仅消费 V2 财务事实并产出 dossier，RESEARCH_ONLY） ===
  // 步骤 7: RADAR_FUNDAMENTAL_ENABLED 控制（默认关闭；US/HK/CN 白名单）
  // 与 trend/event 通道独立，不参与评分/交易动作（docs 明确契约）。
  // 财报按季度发布，低频操作：每 6 小时一次 produce，避开高频调度。
  const v2FundamentalEnabledMarkets = ['US', 'HK'].filter(m => isFundamentalEnabledForMarket(m));
  if (v2FundamentalEnabledMarkets.length > 0) {
    const runFundamentalProduce = () => {
      const taskKey = `fundamental:produce:${v2FundamentalEnabledMarkets.join(',')}`;
      return enqueueBackgroundTask(taskKey, async () => {
        // 产出 fundamental dossier（RESEARCH_ONLY，不影响评分/交易）。
        // 历史归档如需迁移，必须由 npm run migrate:radar-financial-archive 显式执行。
        for (const code of v2FundamentalEnabledMarkets) {
          try {
            const result = await produceFundamentalDossiers({ market: code, lookbackDays: 45, limit: 200, importRetiredArchive: false });
            if (result.created > 0) {
              console.log(`[radar_fundamental] ${code} 产出: considered=${result.considered} created=${result.created} existing=${result.existing} skipped=${result.skipped}`);
            }
          } catch (e) {
            console.log(`[radar_fundamental] ${code} 产出异常: ${e.message}`);
          }
        }
      }, { priority: 'low', dedupeKey: taskKey }).catch(e => console.log(`[radar_fundamental] 调度异常: ${e.message}`));
    };
    // 启动恢复：延迟 60 秒（避开 trend/scanner/dossier 启动峰值）
    setTimeout(runFundamentalProduce, 60 * 1000);
    // 定时产出：每 6 小时一次（财报低频，无需高频调度）
    setInterval(runFundamentalProduce, 6 * 60 * 60 * 1000);
    console.log(`[radar_fundamental] 研究档案调度已启动（RADAR_FUNDAMENTAL_ENABLED=${process.env.RADAR_FUNDAMENTAL_ENABLED}; markets=${v2FundamentalEnabledMarkets.join(',')}; 6h produce; RESEARCH_ONLY）`);
  } else {
    console.log('[radar_fundamental] 研究档案调度未启动（默认关闭；设置 RADAR_FUNDAMENTAL_ENABLED=US,CN 启用）');
  }

  // === 条件评估 + outcome + 到期复核 独立调度（解耦自 trend） ===
  // 阶段三：评估器不再绑定 trend reconcile，改为独立 5 分钟调度。
  // 受 RADAR_DOSSIER_ENABLED 控制（与 dossier producer 同开关）。
  // 这是"全市场事件研究 Shadow"——markets=null 不限市场，event 通道 dossier
  // （US/HK/CN 官方披露）均参与评估。与 trend Shadow（受 RADAR_TREND_ENABLED
  // 控制，仅 US/HK）是两套独立调度，职责不同：trend 做趋势状态机回放，
  // 评估器做 confirmation/invalidation 条件判定。
  // 顺序：outcome 回填 → 条件评估（active→confirmed/invalidated）→ 到期复核（active→needs_review）
  if (v2DossierEnabled) {
    const runDossierEvaluation = () => {
      const evalKey = 'dossier:evaluation';
      return enqueueBackgroundTask(evalKey, () => {
        // 1. outcome 回填：先补建历史 dossier 缺失的 outcome，再回填待初始化 entry，最后更新未成熟收益
        try {
          const missingResult = backfillMissingDossierOutcomes(200);
          const initResult = backfillPendingDossierOutcomes(50);
          const updateResult = updateMaturedDossierOutcomes(50);
          if (missingResult.total > 0 || initResult.total > 0 || updateResult.total > 0) {
            console.log(`[radar_v2] outcome 回填: missing ${missingResult.ok}/${missingResult.total}, init ${initResult.ok}ok/${initResult.total} (pending ${initResult.pending}), update ${updateResult.updated}/${updateResult.total}`);
          }
        } catch (e) {
          console.log(`[radar_v2] outcome 回填异常: ${e.message}`);
        }
        // 2. 条件评估——confirmation 全满足→confirmed，invalidation 触发→invalidated
        // P0: 必须先于到期复核执行。若先转 needs_review，evaluator 只查 active 会跳过
        //     恰好在到期日才满足确认条件的 dossier，导致漏判。
        // markets=null：不按 trend 启用市场过滤，覆盖所有有可评估 dossier 的市场
        try {
          const evalResult = processDossierEvaluations({ limit: 50, markets: ['US', 'HK'] });
          if (evalResult.evaluated > 0 || evalResult.errors > 0) {
            const samples = evalResult.errorSamples?.length ? ` errorSamples=${JSON.stringify(evalResult.errorSamples)}` : '';
            console.log(`[radar_v2] 条件评估: ${evalResult.evaluated}/${evalResult.total} evaluated, confirmed=${evalResult.confirmed}, invalidated=${evalResult.invalidated}, pending=${evalResult.pending}, errors=${evalResult.errors}${samples}`);
          }
        } catch (e) {
          console.log(`[radar_v2] 条件评估异常: ${e.message}`);
        }
        // 3. 到期复核：next_review_at 到期转 needs_review（不自动归档）
        // 此时仍为 active 的到期 dossier 才转 needs_review（已 confirmed/invalidated 的不受影响）
        try {
          const reviewResult = processDueDossierReviews({ limit: 100, markets: ['US', 'HK'] });
          if (reviewResult.total > 0) {
            console.log(`[radar_v2] review 到期: ${reviewResult.updated}/${reviewResult.total} dossier 转 needs_review`);
          }
        } catch (e) {
          console.log(`[radar_v2] review 调度异常: ${e.message}`);
        }
      }, { priority: 'low', dedupeKey: evalKey }).catch(e => console.log(`[radar_v2] 评估调度异常: ${e.message}`));
    };
    // 启动恢复：延迟 45 秒（避开 trend 启动峰值 + scanner 首批）
    setTimeout(runDossierEvaluation, 45 * 1000);
    // 定时评估：每 5 分钟一次
    setInterval(runDossierEvaluation, 5 * 60 * 1000);
    console.log('[radar_v2] 评估调度已启动（全市场事件研究 Shadow；RADAR_DOSSIER_ENABLED=1；5min）');
  } else {
    console.log('[radar_v2] 评估调度未启动（默认关闭；设置 RADAR_DOSSIER_ENABLED=1 启用）');
  }
  // 机会雷达候选池质量周报：内部幂等（radar_backtest_reports 按 week_end 去重），
  // 启动 2 分钟后首查 + 每 60 分钟检查一次（窗口：周一 19:00 后 ~ 周三内补跑）
  const scheduleRadarWeeklyReport = () => enqueueBackgroundTask('radar:weekly-quality', () => runWeeklyReportIfDue(), { priority: 'low', dedupeKey: 'radar:weekly-quality' })
    .then(r => { if (r?.ok || r?.skipped === 'already-reported') console.log(`[radar_weekly] ${r.ok ? `已落库 n=${r.n}` : '本周已生成'} (${r.week_end || ''})`); })
    .catch(e => console.log('[radar_weekly] ' + e.message));
  setTimeout(scheduleRadarWeeklyReport, 2 * 60 * 1000);
  setInterval(scheduleRadarWeeklyReport, 60 * 60 * 1000);
  // 基准指数 K 线（QQQ/02800/000300 → radar_daily_bars）：outcomes 超额收益的分母，
  // 缺口会导致 benchmark_date_mismatch。启动即刷一次 + 每 6 小时刷新。
  const refreshBenchmarks = () => enqueueBackgroundTask('radar:benchmark-bars', () => refreshAllBenchmarkBars(), { priority: 'low', dedupeKey: 'radar:benchmark-bars' })
    .then(r => console.log(`[radar_bench] 基准K线刷新 ${r.refreshed}/${Object.keys(r.results).length} (${JSON.stringify(r.results)})`))
    .catch(e => console.log('[radar_bench] 刷新失败: ' + e.message));
  refreshBenchmarks();
  setInterval(refreshBenchmarks, 6 * 60 * 60 * 1000);
  let capturingDiscoveries = false;
  async function captureDiscoveries() {
    if (capturingDiscoveries) return;
    capturingDiscoveries = true;
    try {
      for (const market of ['US','HK']) {
        const result = await listRadarResearchQueue({market,limit:30});
        if (!result.ok) { console.error('[low-frequency] discovery',market,result.error); continue; }
        forwardReview.recordScan(market,result.data,Date.now());
      }
    } catch (e) { console.error('[low-frequency] discoveries', e.message); }
    finally { capturingDiscoveries = false; }
  }
  setTimeout(captureDiscoveries, 120000);
  setInterval(captureDiscoveries, 30 * 60000);
  // 财报日历：6 小时刷新一次（US Nasdaq API + HK HKEX + CN 巨潮）
  startEarningsCalendarScheduler({ runTask: enqueueMaintenanceTask });
  // 官方 NAV：港交所披露易在每交易日收盘后披露 XLSX，21:30 / 23:30 / T+1 08:00（HKT）各抓一次
  startTrackerOfficialNavScheduler({ runTask: enqueueMaintenanceTask });
  // 汇率刷新：5 分钟一次（仓位计算用 CNY→USD/HKD/KRW 实时转换）
  refreshFxRates().then(() => console.log('[fx] 汇率首次刷新完成')).catch(e => console.log('[fx] 首次刷新失败: ' + e.message));
  setInterval(() => refreshFxRates().catch(e => console.log('[fx] 刷新失败: ' + e.message)), 5 * 60 * 1000);
  // 2x ETF 追踪看板：自建数据层（腾讯港股 ETF + 雅虎正股），不再依赖 3456
  loadTrackerStore();
  if (trackerPairs.length === 0) {
    trackerPairs = importTrackerPairs(DEFAULT_SEED_TRACKER_PAIRS);
    console.log(`[tracker] 已种子化追踪对 (${trackerPairs.length})`);
  } else {
    console.log(`[tracker] 已加载本地追踪对 (${trackerPairs.length})`);
  }
  refreshTracker();
  setTimeout(()=>backfillKnownTrackerFx().catch(e=>console.log('[tracker-fx] '+e.message)),3000);
  // 已按部署环境的容量策略停用全量数据库自动备份；手动备份接口仍保留，避免
  // 64GB 的系统盘被多个 10GB 级 SQLite 副本耗尽。
  // 分时动态刷新：tracker 标的（港股/韩股/美股 ETF + 正股）任一开盘 → 高频 5s；全休市 → 低频 60s
  let _trkTimer = null;
  function scheduleTracker() {
    const active = getMarketStateFor("HK").state === "open" || getMarketStateFor("KR").state === "open" || getMarketStateFor("US").state === "open";
    _trkTimer = setTimeout(async () => { try { await refreshTracker(); } catch (e) {} scheduleTracker(); }, active ? 5000 : 60000);
  }
  scheduleTracker();
  console.log('[tracker] 2x ETF 追踪数据层已启动（实时价：新浪主源 + Naver(KR) + 腾讯备份；外汇：新浪）');
  // 信号提醒引擎：通用 Webhook 推送 + 落盘（浏览器通知由前端负责）
  // 先注入 controlSettings getter/persistor，alert_engine 才能读共享设置 + 回写持久化
  setControlSettingsGetter(() => controlSettings);
  setPersistControlSettingsFn(persistControlSettings);
  loadAlertLog();
  loadAlertState();
  checkStockAlerts();
  setInterval(checkStockAlerts, 30000);
  console.log('[alert] 信号提醒引擎已启动（股票执行动作：OPEN·ADD·REDUCE·CLOSE）');
  startQuantScheduler({ db: getRadarDb(), runTask: enqueueAnalyticsTask, pushFeishu });
  } else {
    console.log('[background] 后台自动任务已关闭（MARKET_DASHBOARD_BACKGROUND_ENABLED=0）');
  }
});

// 进程退出前尽量落盘，避免重启丢最近 60s 的报价历史
function flushAll() {
  // A3 saveAlertLog 已删除（空函数），alertLog 由 recordAlertAudit 持久化到 alert_audit 表
  try { saveAlertSettings(); } catch {}
  try { saveAlertState(); } catch {}
}
process.on('SIGINT', () => { flushAll(); process.exit(0); });
process.on('SIGTERM', () => { flushAll(); process.exit(0); });
