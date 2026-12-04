// Quant 多因子盘后自动调度与精准飞书告警模块
import { existsSync } from 'node:fs';
import path from 'node:path';
import { getMarketStatus, lastCompletedTradingDate } from './market_calendar.mjs';
import { getQuantMfSummary, runQuantMfPipeline } from './quant_mf_bridge.mjs';

const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const FIRST_DELAY_MS = 90 * 1000;

function readAppMeta(db, key) {
  try {
    return db.prepare('SELECT value FROM app_meta WHERE key=?').get(key)?.value ?? null;
  } catch {
    return null;
  }
}

function writeAppMeta(db, key, value) {
  try {
    db.prepare('INSERT INTO app_meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(key, String(value));
  } catch {}
}

function buildAlertText(market, res) {
  const m0 = res?.variants?.M0 || {};
  const sells = m0.sells || [];
  const buys = m0.buys || [];
  if (!sells.length && !buys.length) return null;
  const lines = [
    `【Quant 多因子 · ${market === 'US' ? '美股主力' : '港股观察池'} (${res.asof_date})】`,
    `主策略 M0 | 有效截面 ${res.n_scored} 只 | ${res.scheduled_rebalance ? '计划调仓日' : '盘后风控'}`,
  ];
  for (const s of sells) {
    lines.push(`• SELL ${s.symbol}（${s.shares}股）｜${s.reason}｜现价 ${s.close} / 止损线 ${s.stop_price ?? '-'}`);
  }
  for (const b of buys) {
    lines.push(`• BUY ${b.symbol}（建议 ${b.suggested_shares} 股 / ${b.suggested_weight_pct}%）｜T+1买区 [${b.buy_low}, ${b.buy_high}]｜-18%止损 ${b.stop_price}`);
  }
  return lines.join('\n');
}

function buildAlertCard(market, res) {
  const m0 = res?.variants?.M0 || {};
  const sells = m0.sells || [];
  const buys = m0.buys || [];
  if (!sells.length && !buys.length) return null;
  const elements = [{
    tag: 'div',
    fields: [
      ['日期', res.asof_date],
      ['有效截面', `${res.n_scored} 只`],
      ['模式', res.scheduled_rebalance ? '计划调仓日' : '盘后风控'],
    ].map(([label, value]) => ({ is_short: true, text: { tag: 'lark_md', content: `**${label}**\n${value}` } })),
  }];
  if (sells.length) {
    const content = sells.map(s =>
      `<font color='red'>SELL ${s.symbol}</font>（${s.shares}股）\n${s.reason}｜现价 ${s.close} / 止损线 ${s.stop_price ?? '-'}`
    ).join('\n\n');
    elements.push({ tag: 'hr' }, { tag: 'div', text: { tag: 'lark_md', content } });
  }
  if (buys.length) {
    const content = buys.map(b =>
      `<font color='green'>BUY ${b.symbol}</font>（建议 ${b.suggested_shares} 股 / ${b.suggested_weight_pct}%）\nT+1 买区 [${b.buy_low}, ${b.buy_high}]｜-18% 止损 ${b.stop_price}`
    ).join('\n\n');
    elements.push({ tag: 'hr' }, { tag: 'div', text: { tag: 'lark_md', content } });
  }
  elements.push({ tag: 'note', elements: [{ tag: 'plain_text', content: 'Quant M0 · Market Dashboard' }] });
  return {
    config: { wide_screen_mode: true },
    header: { template: 'blue', title: { tag: 'plain_text', content: `Quant 多因子 · ${market === 'US' ? '美股主力' : '港股观察池'}` } },
    elements,
  };
}

export function startQuantScheduler({ db, runTask, pushFeishu } = {}) {
  if (!db || typeof runTask !== 'function') return () => {};
  const quantRoot = process.env.QUANT_ROOT || 'D:\\Projects\\Quant';
  const quantPython = process.env.QUANT_PYTHON || path.join(quantRoot, '.venv', 'Scripts', 'python.exe');
  if (!existsSync(quantPython)) {
    console.log(`[quant_mf] 未检测到 ${quantPython}，仅启用 SQLite/Ingest 只读模式`);
    return () => {};
  }

  let stopped = false;
  const checkOnce = async () => {
    if (stopped) return;
    const summary = getQuantMfSummary(db);
    const now = new Date();
    const isSaturday = now.getDay() === 6;
    const weekTag = now.toISOString().slice(0, 10);
    const needSec = isSaturday && readAppMeta(db, 'quant_sec_last_sync') !== weekTag;

    for (const mkt of ['HK', 'US']) {
      if (stopped) return;
      const status = getMarketStatus(mkt);
      const lastDone = lastCompletedTradingDate(mkt);
      const curAsof = summary.markets?.[mkt]?.asofDate || '';
      if (!lastDone || curAsof >= lastDone) continue;
      if (status.open) continue;

      const doSec = mkt === 'US' && needSec;
      await runTask(`quant:eod:${mkt}`, async () => {
        const res = await runQuantMfPipeline({
          db,
          markets: [mkt],
          syncBars: true,
          syncMacro: mkt === 'US',
          syncSec: doSec,
        });
        if (doSec) writeAppMeta(db, 'quant_sec_last_sync', weekTag);
        const marketData = res?.payload?.markets?.[mkt];
        if (marketData && typeof pushFeishu === 'function') {
          const alertKey = `quant_alert_sent_${mkt}`;
          const sigStamp = `${marketData.asof_date}:${(marketData.variants?.M0?.sells || []).map(x => x.symbol).join(',')}:${(marketData.variants?.M0?.buys || []).map(x => x.symbol).join(',')}`;
          if (readAppMeta(db, alertKey) !== sigStamp) {
            const text = buildAlertText(mkt, marketData);
            if (text) {
              await pushFeishu(text, buildAlertCard(mkt, marketData));
            }
            writeAppMeta(db, alertKey, sigStamp);
          }
        }
        console.log(`[quant_mf] ${mkt} 盘后更新完成: asof=${marketData?.asof_date}, scored=${marketData?.n_scored}`);
      }, { priority: 'low', dedupeKey: `quant:eod:${mkt}` }).catch(e => {
        console.error(`[quant_mf] ${mkt} 盘后调度失败:`, e?.message || e);
      });
    }
  };

  const t1 = setTimeout(() => { void checkOnce(); }, FIRST_DELAY_MS);
  const t2 = setInterval(() => { void checkOnce(); }, CHECK_INTERVAL_MS);
  console.log('[quant_mf] 盘后多因子自动调度已启动（90s后首查，30min周期）');
  return () => {
    stopped = true;
    clearTimeout(t1);
    clearInterval(t2);
  };
}
