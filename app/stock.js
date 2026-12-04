const $ = id => document.getElementById(id);
let selectedSym = null, chPrice = null, wl = [], pos = {}, lastRaw = {}, lastAna = {}, extData = {}, extMeta = null, dragJustFinished = false, riskRadarEarnings = null;
let earningsUpcoming = [], earningsUpcomingAt = 0;
let requestedSymbol = new URLSearchParams(location.search).get('symbol')?.trim().toUpperCase() || null;
let stockHeavySymbol = null, stockHeavyAt = 0, stockChartKey = '';
let stockDetailRequestId = 0;
let stockChartRequestId = 0, stockChartController = null;
const stockChartCache = new Map();
let stockChartProfile = 'balanced';
const stockSignalTransitionCache = new Map();
let stockSignalTransitionRequestId = 0;
let stockTradeHistoryRequestId = 0;
function preserveStockScroll(render){return DashboardDetailState.preserveScroll(document.querySelector('.detail-panel'),render);}
const stockListControls=DashboardListControls.create({storageKey:'stock_sort_mode',render:()=>reSort()});
// 市场筛选状态
const activeMarkets = new Set(['US','HK','KR','CN']);
function toggleMarket(mkt){
  activeMarkets.clear();
  activeMarkets.add(mkt);
  syncMktFilterUI();
  reSort();
}
function selectAllMarkets(){
  activeMarkets.clear();
  ['US','HK','KR','CN'].forEach(m => activeMarkets.add(m));
  syncMktFilterUI();
  reSort();
}
function syncMktFilterUI(){
  document.querySelectorAll('#mktFilter button[data-mkt]').forEach(btn => {
    btn.classList.toggle('active', activeMarkets.size < 4 && activeMarkets.has(btn.dataset.mkt));
  });
  document.querySelectorAll('#mktFilter [data-mkt]').forEach(b=>b.setAttribute('aria-pressed',String(activeMarkets.size < 4 && activeMarkets.has(b.dataset.mkt))));
  const allBtn = document.querySelector('#mktFilter button:not([data-mkt])');
  if (allBtn) { allBtn.classList.toggle('active',activeMarkets.size === 4); allBtn.setAttribute('aria-pressed',String(activeMarkets.size === 4)); }
}
const POSITION_TYPE_LABELS={manual:'普通仓位',probe:'试仓',swing:'波段仓',core:'核心仓'};
const POSITION_SOURCE_LABELS={manual:'自主交易',current_signal:'当前系统信号',legacy_signal:'旧版看板信号'};

function switchDetailTab(name, button){
  document.querySelectorAll('.detail-tab').forEach(x => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.detail-tab-panel').forEach(x => x.classList.toggle('active', x.dataset.panel === name));
  try { localStorage.setItem('stock_detail_tab', name); } catch(e){ /* localStorage 可能禁用 */ }
  if (name === 'decision') setTimeout(() => { try { chPrice && chPrice.resize(); } catch(e){ /* chart 可能未初始化 */ } }, 0);
  if (name === 'signals' && selectedSym) loadSignalHistory(selectedSym);
}
function restoreDetailTab(){
  let name='decision'; try { name=localStorage.getItem('stock_detail_tab')||'decision'; } catch(e){ /* localStorage 可能禁用 */ }
  // 兼容旧值：overview/evidence/lifecycle/research/audit 都归并到 decision
  if(['overview','lifecycle','evidence','research','audit'].includes(name)) name='decision';
  const button=document.querySelector('.detail-tab[data-tab="'+name+'"]');
  if(button) switchDetailTab(name,button);
  else switchDetailTab('decision', document.querySelector('.detail-tab[data-tab="decision"]'));
}

function esc(s){ return String(s??'').replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c])); }
function sigClass(s){
  return s ? DashboardActions.badgeClass(s) : "b-null";
}
function swingDisplay(sw){
  if(!sw)return {key:null,label:'—',colorToken:null};
  return {
    key:String(sw.displayState||'').toLowerCase()||null,
    label:sw.displayLabel||'—',
    colorToken:sw.displayColorToken||null,
  };
}
function swingBadgeClass(sw){
  const display=swingDisplay(sw);
  return display.key?'b-state-'+display.key:'b-null';
}
function compactSignalLabel(eff){
  return eff&&eff.action ? (eff.label || DashboardActions.label(eff.action)) : '—';
}
function swingPlan(ai){ return ai && ai.swingDecision ? ai.swingDecision : null; }
function activeSignalProfile(ai){
  const id=String(ai?.signalProfiles?.effectiveProfileId||'').toLowerCase();
  const profile=ai?.signalProfiles?.profiles?.[id];
  return profile&&profile.profileId===id?profile:null;
}
function activeProfileStrategy(ai){ return activeSignalProfile(ai)?.strategy||null; }
function swingTier(ai){
  const sw = swingPlan(ai);
  if (!sw) return null;
  return { action:sw.executionAction, label:swingDisplay(sw).label, changed:false, notifyEligible:!!sw.actionable, swing:sw };
}
function planToneKey(tone){
  if (tone === "bull" || tone === "bear" || tone === "hot" || tone === "watch" || tone === "amber") return tone;
  return "neutral";
}
function fmtPrice(p, mkt){ if (p==null) return "--"; if (mkt==="KR") return "₩"+Number(p).toLocaleString("en-US"); if (mkt==="HK") return "HK$"+Number(p).toFixed(2); if (mkt==="CN") return "¥"+Number(p).toFixed(2); return "$"+Number(p).toFixed(2); }
function curSym(mkt){ return mkt==="KR" ? "₩" : mkt==="HK" ? "HK$" : mkt==="CN" ? "¥" : "$"; }
function mktTag(mkt){ return mkt==="HK" ? "港" : mkt==="KR" ? "韩" : mkt==="US" ? "美" : mkt==="CN" ? "A" : ""; }
function earningsTagFor(symbol, mkt){
  if (mkt === 'KR') return '';
  if(!earningsUpcomingAt || Date.now()-earningsUpcomingAt>=6*60*60*1000) return ' <span class="earn-flag" title="财报日历缺失或过期">财 待核</span>';
  const hit = earningsUpcoming.find(e => e.symbol === symbol && e.market === mkt);
  if (!hit) return '';
  if(hit.is_fresh!==true)return ' <span class="earn-flag" title="财报日历已过期或本轮扫描不完整，不参与风险门控">财 待核</span>';
  const days = hit.days_to_earnings != null ? Number(hit.days_to_earnings) : null;
  if (days == null || !Number.isFinite(days) || days < 0) return '';
  const urgent = hit.earnings_tier === 'urgent';
  const near = hit.earnings_tier === 'near';
  const cls = urgent ? 'earn-flag urgent' : near ? 'earn-flag near' : 'earn-flag';
  const event = hit.event_type === 'board_meeting' ? '董事会会议' : hit.event_type === 'earnings_preview' ? '业绩预告' : '财报';
  const prefix = hit.event_type === 'board_meeting' ? '董' : hit.event_type === 'earnings_preview' ? '预' : '财';
  const label = days === 0 ? '今日'+event : days === 1 ? '明日'+event : days + '天后'+event;
  return ' <span class="'+cls+'" title="'+esc(label)+' · '+(hit.fiscal_quarter||'')+' · 数据源:'+esc(hit.source)+'">'+prefix+' '+days+'d</span>';
}
async function loadMarketStatus(){await DashboardMarketStatus.load(()=>{renderMarketStatus();});}
let marketDataHealth={};
let dataHealthInFlight=false;
let dataHealthReadFailed=false;
async function fetchWithTimeout(input,init={},timeoutMs=10000){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{return await fetch(input,{...init,signal:controller.signal});}
  finally{clearTimeout(timer);}
}
async function loadDataHealth(){
  if(dataHealthInFlight)return;
  dataHealthInFlight=true;
  try{
    const response=await fetchWithTimeout('/data/health',{cache:'no-store'},10000);
    if(!response.ok)throw new Error('HTTP '+response.status);
    const payload=await response.json();
    marketDataHealth=payload&&payload.markets||{};
    dataHealthReadFailed=false;
    renderMarketStatus();
  }catch(e){dataHealthReadFailed=true;renderMarketStatus();}
  finally{dataHealthInFlight=false;}
}
// 美股四个交易时段（基于美东时间）：
//   盘中 = 常规交易 9:30–16:00 ET
//   盘前 = pre-market 4:00–9:30 ET
//   盘后 = post-market 16:00–20:00 ET
//   （20:00 ET 之后为连续交易时段，免费源不覆盖，统一显示为「休市」，不再单独标注）
function usSession(){
  const et = new Date(new Date().toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = et.getDay();
  const h = et.getHours(); const m = et.getMinutes(); const mins = h * 60 + m;
  if (day === 0 || day === 6) return { key: "closed", label: "休市" };
  if (mins < 4 * 60) return { key: "closed", label: "休市" };
  if (mins < 9.5 * 60) return { key: "pre", label: "盘前" };
  if (mins < 16 * 60) return { key: "regular", label: "盘中" };
  if (mins < 20 * 60) return { key: "post", label: "盘后" };
  return { key: "closed", label: "休市" };
}

// 各市场「是否在开盘」判定（纯时间表；免费源无法感知熔断/停牌，见 KR note）
function marketState(mkt){
  const state=DashboardMarketStatus.get(mkt);
  if(mkt==='KR'&&state.open)state.note='交易状态依据交易日历；免费行情源无法识别盘中临时停牌或熔断。';
  else if(mkt==='CN')state.note='交易状态依据交易日历；正式动作、提醒与费用门槛已启用。';
  else state.note=state.verified===false?'交易日历年份待更新':state.source||'';
  return state;
}
function isOpen(symbol){
  const w = wl.find(x => x.symbol === symbol);
  return marketState((w && w.market) || "US").open;
}
function renderMarketStatus(){
  const rows = [['US','美股'],['HK','港股'],['KR','韩股'],['CN','A股']].map(([key,name]) => {
    const st = marketState(key), health = marketDataHealth[key];
    const readFailed = st.open && dataHealthReadFailed;
    const problem = st.open && (readFailed || ['error','degraded'].includes(health?.status));
    return {name,open:st.open,problem,label:readFailed ? '状态检测失败' : problem ? health.label : st.label,
      detail:[problem ? st.label : '',readFailed ? '数据健康状态将自动重试' : problem ? health.detail : '',st.note].filter(Boolean).join(' · ')};
  });
  DashboardMarketStatus.display(rows, rows.some(row => row.open) ? '行情与信号每 5 秒刷新' : '休市期间暂停行情与信号重算', recheckDataHealth);
}
async function recheckDataHealth(){
  const button=document.querySelector('.mkt-health-retry');
  const markets=Object.entries(marketDataHealth).filter(([,health])=>health&&health.open&&['error','degraded'].includes(health.status)).map(([market])=>market);
  if(button){button.disabled=true;button.textContent='检测中…';}
  try{
    const response=await fetchWithTimeout('/data/health/recheck',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({markets})},12000);
    if(!response.ok)throw new Error('HTTP '+response.status);
    await response.json();
    await loadDataHealth();
    setTimeout(()=>{void loadDataHealth();},8000);
  }catch(error){
    if(button){button.disabled=false;button.textContent='检测失败，重试';button.title=error.message||'检测失败';}
  }
}

let marketManuallySelected=false;
function markManualMarket(){ marketManuallySelected=true; }
function autoDetectMarket(){
  const s = $("f_sym").value.trim();
  if (!s) { marketManuallySelected=false; return; }
  if (marketManuallySelected) return;
  let m = "US";
  if (/^0\d{4}$/.test(s)) m = "HK";
  else if (/^(?:SH|SZ|BJ)?(?:0|2|3|4|6|8|9)\d{5}$/i.test(s)) m = "CN";
  else if (/^\d{6}$/.test(s)) m = "KR";
  else if (/^[A-Za-z]+$/.test(s)) m = "US";
  $("f_mkt").value = m;
}
function setAddFormOpen(open){
  const form = $("addForm");
  const trigger = $("toggleAddBtn");
  if (!form) return;
  form.hidden = !open;
  if (trigger) trigger.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) requestAnimationFrame(() => $("f_sym")?.focus());
}
function toggleAdd(){
  const form = $("addForm");
  if (!form) return;
  setAddFormOpen(form.hidden);
}
function flash(msg, color){ const s = $("status"); s.textContent = msg; s.style.color = color || "#1a9d5a"; clearTimeout(flash._t); flash._t = setTimeout(() => { s.style.color = ""; }, 2500); }

// ---------- 信号提醒（浏览器通知 + 页内 toast；飞书推送由服务端负责） ----------
// 提醒设置：股票档位 + 渠道开关。档位与飞书开关由服务端 /stock/alert-settings 统一存储；
// 浏览器通知开关为前端 localStorage（按设备），不落服务端。
const STOCK_TIERS = ['OPEN','ADD','REDUCE','CLOSE'];
const STOCK_ACTION_LABELS = {OPEN:'可试仓',ADD:'可加仓',HOLD:'持有观察',REDUCE:'减仓',CLOSE:'清仓',NONE:'不交易'};
let alertCfg = { stockTiers: ['OPEN','ADD','REDUCE','CLOSE'], feishu: true, browser: true, masterEnabled:true, moduleEnabled:true };
const clientAlertState = {};
let clientAlertPrimed = false;
const sessionRiskAlertState = {};
let sessionRiskAlertPrimed = false;
function normSig(s){ const v=String(s||'').toUpperCase();return STOCK_TIERS.includes(v)||v==='HOLD'||v==='NONE'?v:null; }
function showToast(msg){ DashboardPageNotices.add(msg); }
// 浏览器通知文案模板：与服务端 /stock/alert-template 保持一致，占位符 {title}/{name}/{symbol}/{action}/{detail}/{time}
let notifyTemplates = null;
async function loadNotifyTemplates(){
  try {
    const r = await fetch('/stock/alert-template', { cache: 'no-store' });
    const s = await r.json();
    if (s && s.value) notifyTemplates = s.value;
  } catch(e){ console.warn('[stock] 通知模板加载失败', e?.message || e); }
}
function renderNotifyTemplate(tpl, vars){
  return String(tpl || '')
    .replaceAll('{title}',   String(vars.title   ?? ''))
    .replaceAll('{name}',    String(vars.name    ?? ''))
    .replaceAll('{symbol}',  String(vars.symbol  ?? ''))
    .replaceAll('{action}',  String(vars.action  ?? ''))
    .replaceAll('{detail}',  vars.detail ? String(vars.detail) + '\n' : '')
    .replaceAll('{time}',    String(vars.time    ?? ''));
}
function notifyAlert(symbol, signal, detail, name){
  const tpl = (notifyTemplates && notifyTemplates.stock) || '【{symbol} {action}】\n{detail}';
  const text = renderNotifyTemplate(tpl, {
    title: '股票监控',
    name: name || symbol,
    symbol,
    action: stockActionLabel(signal),
    detail: detail || '',
    time: new Date().toLocaleString('zh-CN', { hour12: false }),
  });
  if ('Notification' in window && Notification.permission === 'granted'){ try { new Notification('看板信号提醒', { body: text }); } catch(e){ /* Notification 可能被拒绝 */ } }
  showToast(`信号提醒：${symbol} ${stockActionLabel(signal)}　${detail || ''}`);
}
function stockActionLabel(s){ return STOCK_ACTION_LABELS[String(s||'').toUpperCase()] || '—'; }
// 信号分组：与筛选器（可试仓/可加仓 · 持有观察 · 观望等待 · 减仓/清仓/风险回避）对齐。
// 当前信号体系 = 机会阶段 + 执行动作双轴（stock_decision_arbiter）：
//   entry   ← OPEN / ADD（可试仓、可加仓）
//   risk    ← REDUCE / CLOSE（减仓、清仓）或 RISK_OFF 阶段（风险回避，含动作 NONE）
//   hold    ← HOLD（持有观察）
//   observe ← 其余 NONE 场景；具体阶段颜色由后端 displayState 唯一决定
function stockActionGroup(action, sw=null){
  const key=String(action||'NONE').toUpperCase();
  if(['OPEN','ADD'].includes(key))return 'entry';
  if(['REDUCE','CLOSE'].includes(key)||sw?.opportunityStage==='RISK_OFF')return 'risk';
  if(key==='HOLD')return 'hold';
  return 'observe';
}
function displayMarketState(value){return ({open:'交易中',closed:'已收盘',pre:'盘前',post:'盘后',extended:'盘前/盘后',official_close:'正式收盘'})[value]||value||'—';}
function displayAlertChannel(value){return ({webhook:'Webhook',feishu:'Webhook',browser:'浏览器',server:'服务端记录'})[value]||value||'服务端记录';}
// 检测进入目标档位的信号：首轮仅记录基线，之后变化/每15分钟提醒一次
function detectAlerts(ana, watchlist){
  if (!ana) return;
  const tiers = alertCfg.stockTiers || [];
  for (const w of watchlist){
    const a = ana[w.symbol];
    const eff = swingTier(a);
    if (!eff) continue;
    const sig = normSig(eff.action);
    if (!sig) continue;
    const prev = clientAlertState[w.symbol];
    const now = Date.now();
    if (!clientAlertPrimed || !prev){ clientAlertState[w.symbol] = { signal: sig, ts: now }; continue; }
    if (prev.signal === sig) continue;
    clientAlertState[w.symbol] = { signal: sig, ts: now };
    if (!tiers.includes(sig)) continue;
    if (eff.notifyEligible === false) continue;
    if (!alertCfg.browser||!alertCfg.masterEnabled||!alertCfg.moduleEnabled) continue; // 关闭时仍更新状态，避免重新开启时集中爆发
    const open=marketState((w.market || 'US').toUpperCase()).open;
    const risk=sig==='REDUCE'||sig==='CLOSE';
    if (!open&&!risk) continue;
    const sw=eff.swing||{};const z=sw.zones||{};
    const levels=[z.confirmation!=null?('确认 '+z.confirmation):'',z.invalidation!=null?('失效 '+z.invalidation):'',z.reassessment!=null?('复核 '+z.reassessment):''].filter(Boolean).join(' · ');
    const detail=[eff.label||sig,sw.recommendedShares?('建议 '+sw.recommendedShares+' 股'):'',levels,sw.validUntil?('有效至 '+sw.validUntil):'',!open&&risk?'下一交易时段风险计划':''].filter(Boolean).join(' · ');
    notifyAlert(w.symbol, sig, detail, w.label || (lastRaw[w.symbol] && (lastRaw[w.symbol].name || (lastRaw[w.symbol].liveQuote && lastRaw[w.symbol].liveQuote.name))) || w.symbol);
    fetch('/stock/alerts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol:w.symbol,market:w.market||'US',channel:'browser',signal:sig,detail,market_state:open?'open':'closed'})}).catch(()=>{});
  }
  clientAlertPrimed = true;
}
function detectSessionRiskAlerts(watchlist, extended){
  for(const w of watchlist){
    const overlay=extended&&extended[w.symbol]&&extended[w.symbol].riskOverlay;
    if(!overlay||!overlay.position||overlay.position.shares<=0||!['high','critical'].includes(overlay.severity))continue;
    const key=overlay.severity+':'+overlay.action,prev=sessionRiskAlertState[w.symbol];
    sessionRiskAlertState[w.symbol]=key;
    if(!sessionRiskAlertPrimed||prev===key)continue;
    const tier=overlay.severity==='critical'?'CLOSE':'REDUCE';
    if(!alertCfg.browser||!alertCfg.masterEnabled||!alertCfg.moduleEnabled||!(alertCfg.stockTiers||[]).includes(tier))continue;
    const detail=overlay.label+' · '+overlay.reason;
    notifyAlert(w.symbol,tier,detail, w.label || (lastRaw[w.symbol] && (lastRaw[w.symbol].name || (lastRaw[w.symbol].liveQuote && lastRaw[w.symbol].liveQuote.name))) || w.symbol);
    fetch('/stock/alerts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({symbol:w.symbol,market:w.market||'US',channel:'browser',signal:tier,detail,market_state:overlay.session||'extended'})}).catch(()=>{});
  }
  sessionRiskAlertPrimed=true;
}
// ---------- 提醒设置面板 ----------
async function loadAlertSettings(){
  try {
    const r = await fetch('/control/settings', { cache:'no-store' });
    const s = await r.json();
    const settings = s.settings || {};
    if (Array.isArray(settings.modules?.stock?.tiers)) alertCfg.stockTiers = settings.modules.stock.tiers;
    if (typeof settings.webhookEnabled === 'boolean') alertCfg.feishu = settings.webhookEnabled;
    if (typeof settings.enabled === 'boolean') alertCfg.masterEnabled = settings.enabled;
    if (typeof settings.modules?.stock?.enabled === 'boolean') alertCfg.moduleEnabled = settings.modules.stock.enabled;
  } catch(e){ console.warn('[stock]', e?.message||e); }
  alertCfg.browser = localStorage.getItem('alert_browser') !== '0';
  loadNotifyTemplates();
}
function isChartPrice(v){ return v != null && Number.isFinite(Number(v)) && Number(v)>0; }
function nearestStructureEvidence(ai, current){
  const all = ai && ai.structureLevels && Array.isArray(ai.structureLevels.all) ? ai.structureLevels.all : [];
  if(!isChartPrice(current) || !all.length) return [];
  const valid = all.filter(level => isChartPrice(level && level.price));
  const above = valid.filter(level => Number(level.price) >= Number(current)).sort((a,b) => Number(a.price) - Number(b.price))[0] || null;
  const below = valid.filter(level => Number(level.price) < Number(current)).sort((a,b) => Number(b.price) - Number(a.price))[0] || null;
  return [above, below].filter(Boolean).map(level => ({
    price:Number(level.price), label:level.label || level.type || '结构参考',
    type:level.type || 'level', strength:Number(level.strength) || 0,
  }));
}
function renderSignalTransitionHtml(transition){
  if(!transition) return '<span class="dc-change-title">读取状态变化…</span>';
  const tone=planToneKey(transition.tone || 'neutral');
  return '<span class="dc-change-title tone-' + tone + '">' + esc(transition.title || '状态待确认') + '</span>'
    + '<span class="dc-change-detail">' + esc(transition.detail || '') + '</span>'
    + '<span class="dc-change-review">下次复查：' + esc(transition.nextReview || '下一个交易日日线收盘后') + '</span>';
}
function renderSignalTransition(symbol, transition){
  if(symbol!==selectedSym)return;
  const el=$('d_signal_change');
  if(el)el.innerHTML=renderSignalTransitionHtml(transition);
}
function loadSignalTransition(symbol){
  const requestId=++stockSignalTransitionRequestId;
  fetch('/stock/signal-transition?symbol='+encodeURIComponent(symbol),{cache:'no-store'})
    .then(response=>response.ok?response.json():null)
    .then(payload=>{
      if(!payload||selectedSym!==symbol||requestId!==stockSignalTransitionRequestId)return;
      stockSignalTransitionCache.set(symbol,payload.transition||null);
      renderSignalTransition(symbol,payload.transition||null);
    }).catch(()=>{
      if(selectedSym===symbol&&requestId===stockSignalTransitionRequestId){
        const el=$('d_signal_change');
        if(el)el.textContent='状态变化暂不可用。';
      }
    });
}
// === 决策卡：摘要 + 状态 + 关键理由（动作徽章已在标题栏，此处不重复） ===
function hasInfrastructureDataGate(sw){return !!(sw&&sw.dataGate&&sw.dataGate.status&&sw.dataGate.status!=='pass');}
function isInfrastructureReason(value){return /(?:行情源|实时行情|本地历史缓存|缓存报价|报价已过期|缺少有效报价|关键数据不可用|盘中报价)/.test(String(value||''));}
function sanitizeFloatProse(text){
  return String(text||'').replace(/(^|[^\d.])(\d+\.\d{4,})(?![\d.])/g, (_, pre, num) => {
    const n = Number(num);
    return pre + (Number.isFinite(n) ? n.toFixed(2) : num);
  });
}
function decisionSummaryForDisplay(sw){
  if(!sw)return '';
  if(hasInfrastructureDataGate(sw))return sanitizeFloatProse(sw.reason||'');
  return sanitizeFloatProse(sw.explanation?.summary||sw.summary||'');
}
function decisionExplanationHtml(sw){
  if(!sw)return '';
  const explanation=sw.explanation||{};
  const summary=decisionSummaryForDisplay(sw);
  let h='<section class="dc-decision-why"><div class="dc-decision-why-title">当前判断</div>';
  if(summary)h+='<p class="dc-decision-why-summary">'+esc(summary)+'</p>';
  if(explanation.nextUpgradeCondition&&explanation.nextUpgradeCondition!==summary){
    h+='<div class="dc-decision-why-row next"><span>下一步条件</span><p>'+esc(sanitizeFloatProse(explanation.nextUpgradeCondition))+'</p></div>';
  }
  return h+'</section>';
}
function decisionAssessmentsHtml(sw){
  if(!sw)return '';
  const items=[
    ['方向',sw.directionAssessment],
    ['时机',sw.timingAssessment],
    ['风险',sw.riskAssessment],
  ].filter(item=>item[1]&&item[1].label);
  if(!items.length)return '';
  return '<div class="dc-assessment-strip">'+items.map(([name,item])=>
    '<span class="dc-assessment tone-'+esc(item.tone||'neutral')+'"><small>'+esc(name)+'</small><b>'+esc(sanitizeFloatProse(item.label))+'</b></span>'
  ).join('')+'</div>';
}
function keyPlanHtml(ai,sw,mkt){
  const stagePlan=sw&&sw.stagePlan;
  const levels=Array.isArray(stagePlan?.levels)?stagePlan.levels:[];
  if(!stagePlan||stagePlan.available!==true||(!levels.length&&!stagePlan.entryRange))return '';
  let h='<section class="dc-key-plan"><div class="dc-key-plan-head"><span>'+esc(stagePlan.title||'阶段价位')+'</span>';
  if(sw?.recommendedShares>0)h+='<b>建议 '+Number(sw.recommendedShares)+' 股</b>';
  if(sw?.tranchePct)h+='<small>'+Number(sw.tranchePct)+'% · '+esc(sw.trancheBasis||'按风险预算')+'</small>';
  h+='</div><div class="scenario-levels">';
  if(stagePlan.entryRange&&isChartPrice(stagePlan.entryRange.low)&&isChartPrice(stagePlan.entryRange.high)){
    h+='<div class="scenario-level scenario-level-positive"><div class="scenario-level-k">入场区间</div>'
      +'<div class="scenario-level-v">'+fmtPrice(stagePlan.entryRange.low,mkt)+' – '+fmtPrice(stagePlan.entryRange.high,mkt)+'</div>'
      +'<div class="scenario-level-note">仅在当前阶段保持有效时使用</div></div>';
  }
  for(const level of levels){
    const cls=level.role==='invalidate'?'risk':level.active===false?'inactive':'positive';
    h+='<div class="scenario-level scenario-level-'+cls+'"><div class="scenario-level-k">'+esc(level.label)+'</div>'
      +'<div class="scenario-level-v">'+fmtPrice(level.value,mkt)+'</div><div class="scenario-level-note">'+esc(level.note)+'</div></div>';
  }
  h+='</div>';
  if(stagePlan.summary)h+='<p class="dc-stage-plan-summary">'+esc(stagePlan.summary)+'</p>';
  if(sw?.validFrom&&sw?.validUntil)h+='<div class="dc-key-plan-valid">信号有效期 '+esc(sw.validFrom)+' 至 '+esc(sw.validUntil)+'</div>';
  h+=priceStructureHtml(ai,mkt);
  return h+'</section>';
}
function priceStructureHtml(ai,mkt){
  const current=Number(ai?.currentPrice);
  const evidence=nearestStructureEvidence(ai,current);
  if(!evidence.length||!Number.isFinite(current)||current<=0)return '';
  let h='<section class="dc-price-structure"><div class="dc-price-structure-head"><div><span>价格结构参考</span><small>辅助观察，不直接改变动作</small></div>';
  if(ai?.asOfDate)h+='<time>'+esc(ai.asOfDate)+'</time>';
  h+='</div><div class="dc-structure-grid">';
  for(const item of evidence){
    const price=Number(item.price);
    if(!Number.isFinite(price)||price<=0)continue;
    const distance=(price/current-1)*100;
    const above=distance>=0;
    const near=Math.abs(distance)<0.05;
    const position=near?'贴近现价':above?'现价上方':'现价下方';
    const role=near?'当前价格争夺区':above?'潜在阻力参考':'潜在支撑参考';
    const strength=Math.max(0,Math.min(5,Math.round(Number(item.strength)||0)));
    const distanceText=near?'距离现价 0.0%':'距现价 '+(distance>0?'+':'')+distance.toFixed(1)+'%';
    h+='<article class="dc-structure-item '+(above?'above':'below')+'"><div class="dc-structure-title"><span>'+esc(position+' · '+(item.label||'结构价位'))+'</span><em>'+esc(role)+'</em></div>';
    h+='<div class="dc-structure-price">'+fmtPrice(price,mkt)+'</div><div class="dc-structure-meta"><span>'+esc(distanceText)+'</span><span>强度 '+strength+'/5</span></div></article>';
  }
  h+='</div><p class="dc-structure-note">价格结构用于观察潜在支撑与阻力；系统失效条件仍以阶段价位为准。</p></section>';
  return h;
}
function quantAlgorithmBadgeHtml(sw){
  const algo = sw?.algorithm;
  if(!algo) return '';
  const cls = algo.isFallback ? 'is-fallback' : 'is-primary';
  const title = [algo.label, algo.reason].filter(Boolean).join(' · ');
  return '<span class="dc-algo-badge ' + cls + '" title="' + esc(title) + '"><small>当前算法</small><b>' + esc(algo.shortLabel || algo.label) + '</b></span>';
}
function quantVariantsPanelHtml(sw, mkt){
  const q = sw?.quantMf;
  if(!q || !q.covered) return '';
  const variants = q.variants || {};
  const actionLabel = (a) => ({ BUY:'买入', SELL:'卖出', HOLD:'持有', WAIT:'等待' }[a] || a || '—');
  const actionTone = (a) => (a === 'BUY' ? 'bull' : a === 'SELL' ? 'bear' : a === 'HOLD' ? 'watch' : 'neutral');
  const vMeta = [
    ['M0', 'M0 纯因子 · 主策略'],
    ['M1', 'M1 大盘门控'],
    ['M2', 'M2 宏观仓控'],
  ];
  let h = '<section class="dc-quant-panel" aria-label="多因子策略对照">';
  h += '<div class="quant-meta-strip">';
  h += '<span>排名 <b>#' + esc(q.rank) + '/' + esc(q.nScored) + '</b></span>';
  h += '<span>得分 <b>' + (q.score != null ? (Number(q.score) >= 0 ? '+' : '') + Number(q.score).toFixed(3) : '—') + '</b></span>';
  h += '<span>MA100 <b class="' + (q.aboveMa100 ? 'disc' : 'prem') + '">' + (q.aboveMa100 ? '站稳' : '未站稳') + '</b></span>';
  h += '<span>-18%止损 <b>' + fmtPrice(q.stopPrice, mkt) + (q.distToStopPct != null ? ' (' + (q.distToStopPct >= 0 ? '+' : '') + Number(q.distToStopPct).toFixed(1) + '%)' : '') + '</b></span>';
  h += '<span>' + (q.scheduledRebalance ? '<b>今日调仓日</b>' : '距调仓 <b>' + esc(q.barsUntilRebalance) + ' 日</b>') + '</span>';
  if(mkt === 'HK' && q.ccassPct != null){
    h += '<span>南向CCASS <b>' + Number(q.ccassPct).toFixed(2) + '%' + (q.ccassD20 != null ? ' (' + (q.ccassD20 >= 0 ? '+' : '') + Number(q.ccassD20).toFixed(2) + 'pp)' : '') + '</b></span>';
  }
  if(q.rsi6Ref != null){
    h += '<span>RSI6(参考) <b>' + Number(q.rsi6Ref).toFixed(1) + '</b></span>';
  }
  h += '</div>';

  const actions = vMeta.map(([k]) => variants[k]?.action || 'WAIT');
  const allAgree = actions.every(a => a === actions[0]);
  const cardsHtml = '<div class="quant-var-grid">' + vMeta.map(([k, label]) => {
    const v = variants[k] || {};
    const act = v.action || 'WAIT';
    const extra = k === 'M2' && v.macro_scale != null ? ' · ' + Number(v.macro_scale).toFixed(2) + 'x' : (k === 'M1' ? (v.gate_open ? ' · 门控开' : ' · 门控关') : '');
    const reason = sanitizeFloatProse(v.reasonZh || v.reason || '—');
    return '<div class="quant-var-card">'
      + '<div class="quant-var-k">' + esc(label) + '</div>'
      + '<div class="quant-var-v"><span class="quant-action-pill ' + actionTone(act) + '">' + esc(actionLabel(act)) + esc(extra) + '</span></div>'
      + '<div class="quant-var-r">' + esc(reason) + '</div>'
      + '</div>';
  }).join('') + '</div>';

  if (allAgree) {
    const m0 = variants.M0 || {};
    const m1 = variants.M1 || {};
    const m2 = variants.M2 || {};
    const act = actions[0];
    const reason = sanitizeFloatProse(m0.reasonZh || m0.reason || '—');
    const gateNote = [
      m1.gate_open != null ? ('M1 门控' + (m1.gate_open ? '开' : '关')) : '',
      m2.macro_scale != null ? ('M2 ' + Number(m2.macro_scale).toFixed(2) + 'x') : '',
    ].filter(Boolean).join(' · ');
    h += '<details class="quant-consensus-details"><summary class="quant-consensus-bar">';
    h += '<span class="quant-consensus-label">M0 / M1 / M2 一致</span>';
    h += '<span class="quant-action-pill ' + actionTone(act) + '">' + esc(actionLabel(act)) + '</span>';
    h += '<span class="quant-consensus-reason">' + esc(reason) + '</span>';
    if (gateNote) h += '<span class="quant-consensus-extra">' + esc(gateNote) + '</span>';
    h += '</summary>' + cardsHtml + '</details>';
  } else {
    h += cardsHtml;
  }
  h += '</section>';
  return h;
}
function renderDecisionCard(ai, plan, eff, sw, mkt, sessionRisk){
  const el = $('d_decision'); if(!el) return;
  const algoSlot = $('d_h_algo');
  if (algoSlot) algoSlot.innerHTML = sw ? quantAlgorithmBadgeHtml(sw) : '';
  if(!ai){ el.innerHTML = ''; return; }
  const display=swingDisplay(sw);
  const toneKey = planToneKey(sw ? sw.tone : (plan && plan.actionTone));
  el.className = 'decision-card ' + (display.key?'state-'+display.key:'tone-'+toneKey);

  let h = decisionAssessmentsHtml(sw);
  h += quantVariantsPanelHtml(sw, mkt);
  h += decisionExplanationHtml(sw);
  h += keyPlanHtml(ai,sw,mkt);
  if(sessionRisk){
    h += '<div class="detail-note soft compact"><strong>扩展时段风险：'+esc(sessionRisk.label||'待核')+'</strong> '+esc(sanitizeFloatProse(sessionRisk.reason||''))+'（不改变正式执行状态）</div>';
  }

  h += '<details class="dc-more-research"><summary>更多研究信息</summary><div class="dc-more-research-body">';

  // 独立盘中观察账本：只展示实时 RSI6 均值回归候选/确认，绝不替代正式执行状态。
  const mr = ai.meanReversion;
  if(mr && (mr.status === 'candidate' || mr.status === 'confirmed')){
    const confirmed = mr.status === 'confirmed';
    const rsi6 = Number.isFinite(Number(mr.rsi6)) ? Number(mr.rsi6).toFixed(1) : '—';
    const rsi12 = Number.isFinite(Number(mr.rsi12)) ? Number(mr.rsi12).toFixed(1) : '—';
    const pctB = Number.isFinite(Number(mr.bollPctB)) ? Number(mr.bollPctB).toFixed(2) : '—';
    h += '<div class="dc-mean-reversion ' + (confirmed ? 'confirmed' : 'candidate') + '">';
    h += '<div class="dc-mean-reversion-head"><span class="dc-mean-reversion-title">短线反转观察</span><span class="dc-mean-reversion-badge">' + (confirmed ? '条件确认' : '等待确认') + '</span></div>';
    h += '<div class="dc-mean-reversion-body">' + esc(mr.reason || '') + '</div>';
    h += '<div class="dc-mean-reversion-metrics">RSI6 ' + rsi6 + ' · RSI12 ' + rsi12 + ' · 布林%B ' + pctB + '</div>';
    h += '<div class="dc-mean-reversion-note">影子研究：不改变上方执行状态、建议股数或正式信号样本。</div>';
    h += '</div>';
  }

  const transition=stockSignalTransitionCache.get(ai.symbol || selectedSym);
  h += '<div class="dc-change" id="d_signal_change">' + renderSignalTransitionHtml(transition) + '</div>';

  // 当前运行数据：引擎版本 + 报价来源时间 + 分析日期。
  // 后验效果与漂移只在实验室展示，不进入当前决策卡。
  h += '<div class="dc-meta-row">';
  // 引擎版本（简写：取 v2.0.0 部分）
  if(ai && ai.engineVersion){
    const vMatch = String(ai.engineVersion).match(/v(\d+\.\d+\.\d+)/);
    const vShort = vMatch ? 'v' + vMatch[1] : String(ai.engineVersion).slice(-12);
    h += '<span class="dc-meta-item"><span class="dc-meta-k">引擎</span><span class="dc-meta-v" title="' + esc(ai.engineVersion) + '">' + esc(vShort) + '</span></span>';
  }
  // 报价来源与时间
  if(ai && ai.liveQuote){
    const q = ai.liveQuote;
    const srcLabel = ({'tencent':'腾讯','sina':'新浪','yahoo':'Yahoo','sqlite-cache':'缓存'})[q.source] || q.source || '—';
    const lag = q.providerLagMinutes != null ? q.providerLagMinutes : null;
    const lagText = lag != null ? (lag > 60 ? Math.round(lag/60)+'h前' : lag+'m前') : '';
    const qCls = q.stale ? ' warn' : '';
    h += '<span class="dc-meta-item"><span class="dc-meta-k">报价</span><span class="dc-meta-v' + qCls + '" title="来源与延迟">' + esc(srcLabel) + (lagText ? ' · ' + lagText : '') + '</span></span>';
  }
  // 分析日期
  if(ai && ai.asOfDate){
    h += '<span class="dc-meta-item"><span class="dc-meta-k">分析日</span><span class="dc-meta-v">' + esc(ai.asOfDate) + '</span></span>';
  }
  h += '</div>';

  h += '</div></details>';

  el.innerHTML = h;
}
// Refresh risk presentation independently of charts and the heavy-detail clock.
const stockRiskDetails = new Map();
function rememberRiskDetail(symbol, kind, data){
  const details = stockRiskDetails.get(symbol) || {};
  details[kind] = {data, at:Date.now()};
  stockRiskDetails.set(symbol, details);
  if(stockRiskDetails.size>100) stockRiskDetails.delete(stockRiskDetails.keys().next().value);
}
function riskDataGaps(earnings, groupRisk, extended, market){
  const ready = value => value && !value.error && !value.pending && !value.stale && value.is_fresh!==false && !value.cacheState?.stale;
  const gaps = [];
  if(market!=='KR' && (!ready(earnings) || earnings.is_fresh!==true)) gaps.push('财报');
  if(!ready(groupRisk)) gaps.push('分组事件');
  if(market==='US'){
    if(!ready(extended) || extended.extPct==null) gaps.push('盘前盘后');
  }
  return gaps;
}
function refreshSelectedRisk(){
  const symbol=selectedSym;
  if(!symbol) return;
  const ai=lastAna?.[symbol], market=wl.find(w=>w.symbol===symbol)?.market||'US';
  const details=stockRiskDetails.get(symbol)||{};
  const detail=(kind,ttl)=>details[kind] && Date.now()-details[kind].at<ttl ? details[kind].data : null;
  const scan=(data,at,ttl)=>data && (!at || Date.now()-at>=ttl) ? {...data,stale:true} : data;
  const latest=(kind,data,at,ttl)=>{
    const value=detail(kind,ttl);
    return value && (!data || details[kind].at>at) ? value : scan(data,at,ttl)||value;
  };
  const earnings=latest('earnings',earningsUpcoming.find(e=>e.symbol===symbol&&e.market===market),earningsUpcomingAt,6*60*60*1000)||ai?.earnings||null;
  const extended=market==='US'?extData[symbol]:null;
  const group=ai?.groupRisk||null, sw=swingPlan(ai);
  preserveStockScroll(()=>{
    renderDecisionCard(ai,activeProfileStrategy(ai),swingTier(ai)||{},sw,market,extended?.riskOverlay||null);
    renderRiskCard(ai,sw,earnings,group,extended,market);
  });
}
function renderRiskCard(ai, sw, earnings, groupRisk, extData, mkt){
  const el = $('d_risk_card'); if(!el) return;
  const risks = [];

  // 1. 财报风险
  if(earnings && earnings.is_fresh === true && earnings.days_to_earnings != null && earnings.days_to_earnings >= 0 && earnings.days_to_earnings <= 7){
    const days = earnings.days_to_earnings;
    const sev = days <= 3 ? 'high' : 'mid';
    const event = earnings.event_type === 'board_meeting' ? '董事会会议' : earnings.event_type === 'earnings_preview' ? '业绩预告' : '财报';
    const label = days === 0 ? '今日' + event : days + '天后' + event;
    risks.push({ icon:'📅', name:'财报', val:label, sub:earnings.fiscal_quarter || '', sev });
  }

  // 2. 分组事件风险
  if(groupRisk && groupRisk.level && ['high','elevated'].includes(groupRisk.level)){
    const sev = groupRisk.level === 'high' ? 'high' : 'mid';
    const group = groupRisk.group || '';
    const first = groupRisk.items && groupRisk.items[0];
    const reasoning = first ? (first.keyReasoning || '').slice(0, 30) : '';
    risks.push({ icon:'🏭', name:'分组事件', val:group, sub:reasoning, sev });
  }

  // 3. 盘后异动
  if(extData && extData.extPct != null && Math.abs(extData.extPct) >= 1){
    const sev = Math.abs(extData.extPct) >= 3 ? 'high' : 'mid';
    const sessLabel = extData.extSession === 'pre' ? '盘前' : '盘后';
    risks.push({ icon:'📈', name:sessLabel + '异动', val:(extData.extPct > 0 ? '+' : '') + extData.extPct.toFixed(2) + '%', sub:'', sev });
  }

  // 4. 走势型风险
  if(ai && Array.isArray(ai.priceRisk)){
    for(const pr of ai.priceRisk){
      risks.push({ icon:'⚠', name:pr.icon || '走势', val:pr.text || '', sub:'', sev: pr.sev === 'high' ? 'high' : 'mid' });
    }
  }

  const gaps=riskDataGaps(earnings,groupRisk,extData,mkt);
  const unknown=gaps.length ? '<div class="rc-empty">风险数据待核：'+esc(gaps.join('、'))+'（缺失或过期），不能判定无风险。</div>' : '';
  // 渲染
  if(risks.length === 0){
    el.className = 'risk-card';
    el.innerHTML = '<div class="rc-title">关键风险</div>' + (unknown || '<div class="rc-empty"><span class="rc-ok">✓</span> 暂无异常风险信号</div>');
    return;
  }
  const hasHigh = risks.some(r => r.sev === 'high');
  el.className = 'risk-card' + (hasHigh ? ' rc-has-high' : ' rc-has-risk');
  let h = '<div class="rc-title">关键风险' + (hasHigh ? ' · ' + risks.filter(r=>r.sev==='high').length + ' 项高危' : '') + '</div>';
  h += '<div class="rc-grid">';
  for(const r of risks){
    h += '<div class="rc-item rc-' + r.sev + '">';
    h += '<div class="rc-item-head"><span class="rc-item-icon">' + r.icon + '</span><span class="rc-item-name">' + esc(r.name) + '</span></div>';
    h += '<div class="rc-item-val">' + esc(r.val) + '</div>';
    if(r.sub) h += '<div class="rc-item-sub">' + esc(r.sub) + '</div>';
    h += '</div>';
  }
  h += '</div>';
  el.innerHTML = h + unknown;
}
function renderDecisionBasis(ai, plan, sw){
  const el = $('d_basis'); if(!el) return;
  if(!ai && !plan && !sw){ el.innerHTML = '<div class="detail-note soft compact">暂无决策依据数据。</div>'; return; }
  let h = '';

  // ── 决策链路：按信号系统实际计算顺序展示 ──
  // 步骤 1：市场状态判定（基准 regime → 权重分配）
  // 步骤 2：技术面与形态计划（指标投票 → 形态确认）
  // 步骤 3：执行条件与风险检查
  // 最终执行状态（编号根据实际显示步骤数递增）
  let stepNum = 0;

  // ─── 步骤 1：市场状态判定（简洁版） ───
  const regimeLabel = plan?.regime?.label || ai?.marketRegime?.label;
  if(regimeLabel){
    stepNum++;
    h += '<div class="basis-step">';
    h += '<div class="basis-step-head"><span class="basis-step-num">' + stepNum + '</span><span class="basis-step-title">市场背景与研究质量</span>';
    if(regimeLabel) h += '<span class="basis-step-value">' + esc(regimeLabel) + '</span>';
    h += '</div>';
    h += '</div>';
  }

  // ─── 步骤 2：技术面投票（含过程） ───
  // 展示：原始信号 + rawScore + 各指标投票明细（text + vote 方向）
  const profile = activeSignalProfile(ai);
  const techAction = plan?.action || profile?.signal;
  const techScore = profile?.score;
  if(techAction || (ai && ai.indicators)){
    stepNum++;
    h += '<div class="basis-step">';
    h += '<div class="basis-step-head"><span class="basis-step-num">' + stepNum + '</span><span class="basis-step-title">技术面与形态计划</span>';
    if(techAction){
      const tone = (techAction === 'BUY' || techAction === 'STRONG_BUY') ? 'bull' : (techAction === 'SELL' || techAction === 'STRONG_SELL') ? 'bear' : 'neutral';
      const scoreStr = techScore != null ? ' ' + techScore.toFixed(2) : '';
      h += '<span class="basis-step-value tone-' + tone + '">' + esc(techAction) + esc(scoreStr) + '</span>';
    }
    h += '</div>';
    // 各指标投票明细：text + 方向标记
    if(ai && ai.indicators){
      const indMap = {rsi:'RSI6',rsi6:'RSI6',rsi12:'RSI12',rsi24:'RSI24',macd:'MACD',ma:'均线',ma50:'MA50',boll:'布林',vol:'量能',volprice:'量价',roc:'动量',trend:'趋势',trend200:'长期',pullback:'回撤',relative:'相对强度',relativeStrength:'相对强度'};
      const rows = [];
      for(const [k,v] of Object.entries(ai.indicators)){
        if(!v) continue;
        const name = indMap[k] || k;
        const vote = Number(v.vote) || 0;
        const dirCls = vote > 0 ? 'ind-up' : vote < 0 ? 'ind-dn' : 'ind-neutral';
        const dirMark = vote > 0 ? '↑' : vote < 0 ? '↓' : '·';
        rows.push('<div class="ind-row ' + dirCls + '"><span class="ind-name">' + esc(name) + '</span><span class="ind-text">' + esc(v.text || '') + '</span><span class="ind-mark">' + dirMark + '</span></div>');
      }
      if(rows.length){
        h += '<div class="ind-list">' + rows.join('') + '</div>';
      }
    }
    h += '</div>';
  }

  // ─── 步骤 3：执行条件与风险检查（始终显示，含所有硬门控） ───
  if(sw && sw.opportunityStage && sw.executionAction){
    stepNum++;
    h += '<div class="basis-step">';
    h += '<div class="basis-step-head"><span class="basis-step-num">' + stepNum + '</span><span class="basis-step-title">执行条件与风险检查</span></div>';

    const readiness = sw.executionReadiness;
    if(readiness){
      h += '<div class="basis-alert basis-alert-' + (readiness.status === 'ready' ? 'pass' : readiness.status === 'risk_off' ? 'danger' : 'warn') + '">';
      h += '<div class="basis-alert-head"><span class="basis-alert-title">技术执行条件</span><span class="basis-alert-badge">' + esc(readiness.label || '待确认') + '</span></div>';
      if(readiness.reason) h += '<div class="basis-alert-body">' + esc(readiness.reason) + '</div>';
      h += '</div>';
    }

    // 安全网：失效位被有效报价跌破。
    if(sw.safetyNet){
      h += '<div class="basis-alert basis-alert-danger">';
      h += '<div class="basis-alert-head"><span class="basis-alert-title">安全网</span><span class="basis-alert-badge">触发</span></div>';
      h += '<div class="basis-alert-body">' + esc(sanitizeFloatProse(sw.summary || '失效位破位')) + '</div>';
      h += '</div>';
    }
    else {
      const decisionCode = String(sw.decisionCode || '');
      const specialDecision = {
        EXECUTION_RISK_CRITICAL:['执行风险临界','danger'],
        OVERHEAT_PROFIT_REDUCE:['过热减仓','warn'],
        LONG_TERM_BEAR_REDUCE:['长期趋势风险','danger'],
        LEVERAGED_ETF_HARD_EXIT:['杠杆产品风险退出','danger'],
        LEVERAGED_ETF_RISK_REDUCE:['杠杆产品风险减仓','danger'],
      }[decisionCode] || null;
      if(specialDecision){
        h += '<div class="basis-alert basis-alert-' + specialDecision[1] + '">';
        h += '<div class="basis-alert-head"><span class="basis-alert-title">' + esc(specialDecision[0]) + '</span><span class="basis-alert-badge">触发</span></div>';
        if(sw.summary) h += '<div class="basis-alert-body">' + esc(sw.summary) + '</div>';
        h += '</div>';
      }

      const extraBlockers = (sw.executionBlockers || []).filter(item => item
        && !String(item.key || '').startsWith('readiness:')
        && String(item.key || '') !== 'data_gate'
        && !isInfrastructureReason(item.reason));
      for(const blocker of extraBlockers){
        const cls = blocker.severity === 'high' ? 'danger' : 'warn';
        h += '<div class="basis-alert basis-alert-' + cls + '">';
        h += '<div class="basis-alert-head"><span class="basis-alert-title">' + esc(blocker.label || '执行条件受阻') + '</span><span class="basis-alert-badge">触发</span></div>';
        if(blocker.reason) h += '<div class="basis-alert-body">' + esc(blocker.reason) + '</div>';
        h += '</div>';
      }

      // 未触发结构化阻断时，展示两个可解释的执行检查。
      const cg = extraBlockers.length ? null : sw?.chaseGate;
      const eg = extraBlockers.length ? null : sw?.extSessionGate;
      // 防追高门控
      if(cg){
        const enabled = cg.enabled !== false;
        const triggered = cg.triggered === true;
        const activeBlock = triggered && enabled;
        const cls = activeBlock ? ' basis-alert-warn' : (enabled ? ' basis-alert-pass' : ' basis-alert-disabled');
        const status = activeBlock ? '拦截新增' : (triggered ? '仅提示（当前不拦截）' : (enabled ? '通过' : '当前不启用'));
        h += '<div class="basis-alert' + cls + '">';
        h += '<div class="basis-alert-head"><span class="basis-alert-title">防追高门控</span><span class="basis-alert-badge">' + status + '</span></div>';
        if(triggered) h += '<div class="basis-alert-body">' + esc(cg.reason || '') + '</div>';
        h += '</div>';
      }
      // 盘后风险门控
      if(eg){
        const triggered = eg.triggered === true;
        const sev = eg.severity || 'normal';
        const cls = triggered ? (sev === 'critical' ? ' basis-alert-danger' : ' basis-alert-warn') : ' basis-alert-pass';
        const sessLabel = eg.session === 'pre' ? '盘前' : eg.session === 'post' ? '盘后' : '扩展时段';
        const status = triggered ? '拦截开仓' : '通过';
        h += '<div class="basis-alert' + cls + '">';
        h += '<div class="basis-alert-head"><span class="basis-alert-title">' + sessLabel + '风险门控</span><span class="basis-alert-badge">' + status + '</span></div>';
        if(eg.label) h += '<div class="basis-alert-body">' + esc(eg.label) + (eg.price != null ? '（价 ' + eg.price + '）' : '') + '</div>';
        if(triggered && eg.reason) h += '<div class="basis-alert-note">' + esc(eg.reason) + '</div>';
        h += '</div>';
      }
      // 全部通过
      if(!specialDecision && !extraBlockers.length && !cg && !eg){
        h += '<div class="basis-alert basis-alert-pass"><div class="basis-alert-head"><span class="basis-alert-title">无门控触发</span><span class="basis-alert-badge">通过</span></div></div>';
      }
    }

    h += '</div>';

    // ─── 最终执行状态（评分倾向单独展示，避免把排序分当成执行指令） ───
    stepNum++;
    h += '<div class="basis-step">';
    h += '<div class="basis-step-head"><span class="basis-step-num">' + stepNum + '</span><span class="basis-step-title">最终执行状态</span>';
    const basisDisplay=swingDisplay(sw);
    h += '<span class="basis-step-value ' + (basisDisplay.key?'state-'+basisDisplay.key:'tone-neutral') + '">' + esc(basisDisplay.label) + '</span>';
    h += '</div>';
    const basisSummary=decisionSummaryForDisplay(sw);
    if(basisSummary) h += '<div class="basis-step-note">' + esc(basisSummary) + '</div>';
    h += '</div>';
  }

  el.innerHTML = h || '<div class="detail-note soft compact">暂无决策依据数据。</div>';
}

// === 历史信号 tab ===
const SIGNAL_HISTORY_LIMIT = 60;
function loadSignalHistory(symbol){
  const box = $('d_signals_list');
  const metaEl = $('d_signals_meta');
  if(!box) return;
  if(symbol !== selectedSym) return;
  box.innerHTML = '<div class="detail-note soft compact">加载历史信号…</div>';
  if(metaEl) metaEl.textContent = '';
  fetch('/stock/signal-lifecycle?symbol=' + encodeURIComponent(symbol) + '&limit=' + SIGNAL_HISTORY_LIMIT, {cache:'no-store'})
    .then(r => r.ok ? r.json() : [])
    .then(rows => {
      if(symbol !== selectedSym) return;
      renderSignalHistory(rows, symbol);
    })
    .catch(() => {
      if(symbol !== selectedSym) return;
      box.innerHTML = '<div class="detail-note soft compact">历史信号暂不可用。</div>';
    });
}
function renderSignalHistory(rows, symbol){
  const box = $('d_signals_list');
  const metaEl = $('d_signals_meta');
  if(!box) return;
  if(!rows || rows.length === 0){
    box.innerHTML = '<div class="detail-note soft compact">暂无历史信号记录。</div>';
    if(metaEl) metaEl.textContent = '';
    return;
  }
  if(metaEl) metaEl.textContent = '共 ' + rows.length + ' 条';
  // 按日期倒序展示
  const sorted = [...rows].sort((a,b) => String(b.date||'').localeCompare(String(a.date||'')));
  let h = '<div class="sig-table">';
  // 表头
  h += '<div class="sig-row sig-row-head">';
  h += '<span class="sig-cell sig-date">日期</span>';
  h += '<span class="sig-cell sig-action">信号</span>';
  h += '<span class="sig-cell sig-close">当日收盘</span>';
  h += '<span class="sig-cell sig-outcome">次交易日</span>';
  h += '<span class="sig-cell sig-outcome">5交易日</span>';
  h += '<span class="sig-cell sig-outcome">20交易日</span>';
  h += '<span class="sig-cell sig-summary">依据</span>';
  h += '</div>';
  for(const r of sorted){
    const action = r.executionAction || 'NONE';
    const label = r.actionLabel || stockActionLabel(action);
    const cls = swingBadgeClass(r);
    const followup = r.closeFollowup || {};
    const baseline = formatSignalClose(followup.baseline, r.market);
    const oc1 = formatCloseFollowup(followup.horizons?.['1']);
    const oc5 = formatCloseFollowup(followup.horizons?.['5']);
    const oc20 = formatCloseFollowup(followup.horizons?.['20']);
    const summary = r.summary || '';
    h += '<div class="sig-row">';
    h += '<span class="sig-cell sig-date">' + esc(r.date || '—') + '</span>';
    h += '<span class="sig-cell sig-action"><span class="badge ' + cls + '">' + esc(label) + '</span></span>';
    h += '<span class="sig-cell sig-close">' + baseline + '</span>';
    h += '<span class="sig-cell sig-outcome">' + oc1 + '</span>';
    h += '<span class="sig-cell sig-outcome">' + oc5 + '</span>';
    h += '<span class="sig-cell sig-outcome">' + oc20 + '</span>';
    h += '<span class="sig-cell sig-summary" title="' + esc(summary) + '">' + esc(summary) + '</span>';
    h += '</div>';
  }
  h += '</div>';
  h += '<div class="signal-followup-note">后续价格表现以信号日收盘为基准，按后续有效交易日收盘计算，仅用于核对信号后的价格路径。</div>';
  box.innerHTML = h;
}
function formatSignalClose(baseline, market){
  if(baseline?.status === 'available') return fmtPrice(baseline.close, market);
  if(baseline?.status === 'awaiting_close') return '<span class="oc-pending">待收盘</span>';
  if(baseline?.status === 'calendar_unverified') return '<span class="oc-missing">日期待核验</span>';
  return '<span class="oc-missing">数据缺失</span>';
}
function formatCloseFollowup(item){
  if(!item || item.status === 'pending') return '<span class="oc-pending">待结算</span>';
  if(item.status !== 'matured' || item.changePct == null) return '<span class="oc-missing">数据缺失</span>';
  const v = Number(item.changePct);
  const cls = v > 0 ? 'oc-pos' : v < 0 ? 'oc-neg' : 'oc-zero';
  const sign = v > 0 ? '+' : '';
  const title = [item.date || '', item.close != null ? ('收盘 ' + Number(item.close).toFixed(2)) : ''].filter(Boolean).join(' · ');
  return '<span class="' + cls + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' + sign + v.toFixed(2) + '%</span>';
}
function groupRiskLevelLabel(level){return {high:'高风险',elevated:'关注',normal:'未发现传播风险',unavailable:'待覆盖'}[level]||'待确认';}
function groupRiskTopicLabel(topic){return {regulatory:'监管',geopolitics:'地缘',supply_chain:'供应链',demand_cycle:'需求周期',financing:'融资',governance:'治理',litigation:'诉讼',commodity:'原材料',currency:'汇率',other:'其他'}[topic]||topic;}
async function configureGroup(symbol, market, currentGroup){
  // currentGroup 可以是逗号分隔字符串（多分组）或单个分组
  openGroupModal(symbol, market, currentGroup || '');
}
// 分组模态框状态：selectedKeys 为已选中的分组键数组（多选）
let groupModalState = { symbol: '', market: '', current: '', selectedKeys: [], groups: [] };
function openGroupModal(symbol, market, currentGroup){
  // 拆分逗号分隔的多分组为数组
  const currentKeys = String(currentGroup || '').split(',').map(k => k.trim()).filter(Boolean);
  groupModalState = { symbol, market, current: currentGroup || '', selectedKeys: currentKeys, groups: [] };
  const modal = $('groupModal');
  if (!modal) return;
  const symbolEl = $('groupModalSymbol');
  const currentEl = $('groupModalCurrent');
  const inputEl = $('groupModalInput');
  if (symbolEl) symbolEl.textContent = symbol + ' · ' + (market || '');
  if (currentEl) currentEl.innerHTML = currentKeys.length
    ? '当前分组：<b>' + currentKeys.map(esc).join('、') + '</b>'
    : '当前未设置分组';
  if (inputEl) inputEl.value = '';
  modal.showModal();
  // 异步加载已有分组 chip（多选 toggle）
  loadGroupChips();
  // 输入框：回车添加新分组到 selectedKeys
  if (inputEl) inputEl.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const v = inputEl.value.trim();
      if (v && !groupModalState.selectedKeys.some(k => k.toLowerCase() === v.toLowerCase())) {
        groupModalState.selectedKeys.push(v);
        inputEl.value = '';
        renderGroupChipsSelection();
        updateGroupModalCurrent();
      }
    }
  };
  const saveBtn = $('groupModalSave');
  const clearBtn = $('groupModalClear');
  if (saveBtn) saveBtn.onclick = saveGroupModal;
  if (clearBtn) clearBtn.onclick = () => {
    groupModalState.selectedKeys = [];
    renderGroupChipsSelection();
    updateGroupModalCurrent();
    if (inputEl) inputEl.value = '';
  };
}
function updateGroupModalCurrent(){
  const currentEl = $('groupModalCurrent');
  if (!currentEl) return;
  const keys = groupModalState.selectedKeys;
  currentEl.innerHTML = keys.length
    ? '当前分组：<b>' + keys.map(esc).join('、') + '</b>'
    : '当前未设置分组';
}
function closeGroupModal(){
  const modal = $('groupModal');
  if (modal) modal.close();
}

// === 看板设置模态框：股票监控专属配置 ===
const LS_DEFAULT_MARKETS  = 'stock_default_markets';
const LS_DEFAULT_FILTER   = 'stock_default_signal_filter';

function readDefaultMarkets(){
  try {
    const v = JSON.parse(localStorage.getItem(LS_DEFAULT_MARKETS) || '[]');
    if (Array.isArray(v) && v.length) return new Set(v.filter(m => ['US','HK','KR','CN'].includes(m)));
  } catch(e){ /* JSON 解析容错 */ }
  return new Set(['US','HK','KR','CN']); // 默认全选
}
function readDefaultFilter(){
  const v = localStorage.getItem(LS_DEFAULT_FILTER);
  return ['all','entry','hold','observe','risk'].includes(v) ? v : 'all';
}

function applyDefaultFiltersOnLoad(){
  // 市场默认筛选
  const defaults = readDefaultMarkets();
  activeMarkets.clear();
  defaults.forEach(m => activeMarkets.add(m));
  if (activeMarkets.size === 0) ['US','HK','KR','CN'].forEach(m => activeMarkets.add(m));
  syncMktFilterUI();
  // 动作筛选默认值
  const filterSel = $('signalFilter');
  if (filterSel) filterSel.value = readDefaultFilter();
}

function openSettingsModal(){
  populateSettingsModal();
  $('settingsModal').showModal();
}
function closeSettingsModal(){
  $('settingsModal').close();
}

async function populateSettingsModal(){
  // 默认市场
  const marketsBox = $('settingsDefaultMarkets');
  const currentDefaults = readDefaultMarkets();
  marketsBox.innerHTML = ['US','HK','KR','CN'].map(m => {
    const label = {US:'美股',HK:'港股',KR:'韩股',CN:'A股'}[m];
    const checked = currentDefaults.has(m) ? 'checked' : '';
    return '<label class="chk-item"><input type="checkbox" data-default-market="'+m+'" '+checked+'> '+label+'</label>';
  }).join('');

  // 默认信号筛选
  const filterSel = $('settingsDefaultSignalFilter');
  if (filterSel) filterSel.value = readDefaultFilter();

  // 风险配置（从控制中心迁入）
  await loadSettingsRiskConfig();
}

// === 风险配置（从控制中心迁入，后端接口 /stock/risk-config 不变） ===
const DEFAULT_RISK_CONFIG = { accountSize:100000, riskPerTradePct:1.0, trancheOpen:25, trancheAdd:25, trancheReduce:30, maxPositionRiskPct:3.0 };
let settingsRiskConfig = null;
let fxRates = null; // {USD, HKD, KRW} 每本币兑CNY，由 /stock/fx-status 提供
let fxStatus = null, fxRatesAt = 0, fxRatesInFlight = null;

// 组合摘要也依赖汇率，不能只在打开设置弹窗时才刷新。
// rates 的口径是 1 CNY 可兑换多少外币；持仓本币金额转 CNY 时在 renderPortfolioBar 中取倒数。
function ensureFxRates(){
  if(fxStatus && Date.now() - fxRatesAt < 5 * 60 * 1000) return Promise.resolve(fxStatus);
  if(fxRatesInFlight) return fxRatesInFlight;
  fxRatesInFlight = fetch('/stock/fx-status', { cache:'no-store' })
    .then(r => { if(!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(fx => {
      if(!fx || !fx.rates) throw new Error('missing FX rates');
      fxStatus = fx;
      fxRates = { USD: Number(fx.rates.USD)||0.139, HKD: Number(fx.rates.HKD)||1.087, KRW: Number(fx.rates.KRW)||189 };
      fxRatesAt = Date.now();
      return fx;
    })
    .catch(() => { fxRatesAt = Date.now(); return null; })
    .finally(() => { fxRatesInFlight = null; });
  return fxRatesInFlight;
}
function renderSettingsRiskConfig(){
  if (!settingsRiskConfig) return;
  $('settingsRiskAccountSize').value = settingsRiskConfig.accountSize;
  $('settingsRiskPerTradePct').value = settingsRiskConfig.riskPerTradePct;
  $('settingsRiskTrancheOpen').value = settingsRiskConfig.trancheOpen;
  $('settingsRiskTrancheAdd').value = settingsRiskConfig.trancheAdd;
  $('settingsRiskTrancheReduce').value = settingsRiskConfig.trancheReduce;
  $('settingsRiskMaxPositionRiskPct').value = settingsRiskConfig.maxPositionRiskPct;
}
async function loadSettingsRiskConfig(){
  try {
    const data = await fetch('/stock/risk-config', { cache:'no-store' }).then(r => r.json());
    settingsRiskConfig = data.value;
    renderSettingsRiskConfig();
  } catch(e) {
    const state = $('settingsRiskState');
    if (state) { state.textContent = '加载失败：' + e.message; state.className = 'save-state err'; }
  }
  // 加载汇率状态（CNY→USD/HKD/KRW）
  try {
    const fx = await ensureFxRates();
    if(!fx) throw new Error('FX rates unavailable');
    renderSettingsFxStatus(fx);
  } catch(e) {
    const el = $('settingsFxStatus');
    if (el) el.textContent = '汇率加载失败';
  }
}
function renderSettingsFxStatus(fx){
  const el = $('settingsFxStatus');
  if (!el || !fx || !fx.rates) return;
  const r = fx.rates;
  const fmt = v => v != null ? Number(v).toFixed(4) : '—';
  const updated = fx.updatedAt ? new Date(fx.updatedAt).toLocaleTimeString('zh-CN', { hour12:false }) : '未刷新';
  const freshTag = fx.fresh ? '实时' : '备用';
  el.innerHTML = '基准：1 CNY · ' +
    'USD ' + fmt(r.USD) + ' · HKD ' + fmt(r.HKD) + ' · KRW ' + fmt(r.KRW) +
    ' <span class="muted">（' + freshTag + ' · 更新 ' + updated + '）</span>';
}
async function saveSettingsRiskConfig(opts = {}){
  // opts.silent=true：由统一保存按钮调用，不操作按钮状态、不 flash、不 loadAll
  const silent = !!opts.silent;
  const btn = silent ? null : $('settingsRiskSaveBtn');
  if (btn) { btn.disabled = true; }
  const state = $('settingsRiskState');
  try {
    const body = {
      accountSize: Number($('settingsRiskAccountSize').value),
      riskPerTradePct: Number($('settingsRiskPerTradePct').value),
      trancheOpen: Number($('settingsRiskTrancheOpen').value),
      trancheAdd: Number($('settingsRiskTrancheAdd').value),
      trancheReduce: Number($('settingsRiskTrancheReduce').value),
      maxPositionRiskPct: Number($('settingsRiskMaxPositionRiskPct').value),
    };
    const r = await fetch('/stock/risk-config', {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)
    }).then(r => r.json());
    if (!r.ok) throw new Error(r.error || '保存失败');
    settingsRiskConfig = r.value;
    renderSettingsRiskConfig();
    if (!silent) {
      if (state) { state.textContent = '已保存'; state.className = 'save-state ok'; }
      flash('风险配置已保存');
      await loadAll();
    }
    return { ok: true };
  } catch(e) {
    if (state) { state.textContent = '保存失败：' + e.message; state.className = 'save-state err'; }
    return { ok: false, error: e.message };
  } finally {
    if (btn) { btn.disabled = false; }
    if (state && !silent) setTimeout(() => { state.textContent = ''; state.className = 'save-state'; }, 2000);
  }
}

// === 通知文案模板已迁至控制中心（/control.html）===
function resetSettingsRiskConfig(){
  settingsRiskConfig = { ...DEFAULT_RISK_CONFIG };
  renderSettingsRiskConfig();
  const state = $('settingsRiskState');
  if (state) { state.textContent = '已恢复默认，尚未保存'; state.className = 'save-state'; }
}

// Webhook 状态渲染已迁至控制中心（/control）
// 通知设置（触发档位/总开关/Webhook/文案）已完全迁至控制中心，看板设置不再承载

async function saveSettingsModal(){
  const saveState = $('settingsSaveState');
  // 默认市场
  const markets = [];
  document.querySelectorAll('[data-default-market]').forEach(el => {
    if (el.checked) markets.push(el.getAttribute('data-default-market'));
  });
  if (markets.length === 0) {
    if (saveState) { saveState.textContent = '至少保留一个市场'; saveState.className = 'save-state err'; }
    setTimeout(() => { if (saveState) { saveState.textContent = ''; saveState.className = 'save-state'; } }, 2000);
    return;
  }
  localStorage.setItem(LS_DEFAULT_MARKETS, JSON.stringify(markets));

  // 默认信号筛选
  const filterSel = $('settingsDefaultSignalFilter');
  if (filterSel) localStorage.setItem(LS_DEFAULT_FILTER, filterSel.value);

  // 应用：市场筛选立即生效
  activeMarkets.clear();
  markets.forEach(m => activeMarkets.add(m));
  syncMktFilterUI();
  // 应用：动作筛选立即生效
  if (filterSel) { const sf = $('signalFilter'); if (sf) sf.value = filterSel.value; }
  reSort();

  // 风险配置（统一保存按钮提交，不弹独立 flash）
  const riskRes = await saveSettingsRiskConfig({ silent: true });
  if (!riskRes.ok) {
    if (saveState) { saveState.textContent = '风险配置保存失败：' + (riskRes.error || '失败'); saveState.className = 'save-state err'; }
  } else {
    if (saveState) { saveState.textContent = '已保存'; saveState.className = 'save-state ok'; }
    // 风险配置变更后需重新拉取列表以更新建议股数
    await loadAll();
  }
  setTimeout(() => { if (saveState) { saveState.textContent = ''; saveState.className = 'save-state'; } }, 2500);
}
async function loadGroupChips(){
  const chipsEl = $('groupModalChips');
  if (!chipsEl) return;
  chipsEl.innerHTML = '<span class="muted">加载中…</span>';
  try {
    const response = await fetch('/stock/groups', { cache: 'no-store' });
    const payload = await response.json();
    if (!response.ok || !payload.ok) throw new Error(payload.error || '加载失败');
    const groups = Array.isArray(payload.groups) ? payload.groups : [];
    groupModalState.groups = groups;
    if (!groups.length) {
      chipsEl.innerHTML = '<span class="muted">暂无已有分组，在下方输入新名称后回车添加</span>';
      return;
    }
    chipsEl.innerHTML = groups.map(g => {
      const markets = (g.markets || []).join('/');
      return '<button type="button" class="group-chip" data-group-key="' + esc(g.key) + '" title="' + esc(g.label) + ' · ' + g.count + ' 只 · ' + esc(markets) + '"><span class="group-chip-label">' + esc(g.label) + '</span><span class="group-chip-count">' + g.count + '</span><span class="group-chip-markets">' + esc(markets) + '</span></button>';
    }).join('');
    // 多选 toggle：点击 chip 切换选中状态
    chipsEl.querySelectorAll('.group-chip').forEach(el => {
      el.onclick = () => {
        const key = el.getAttribute('data-group-key');
        const idx = groupModalState.selectedKeys.findIndex(k => k.toLowerCase() === key.toLowerCase());
        if (idx >= 0) {
          groupModalState.selectedKeys.splice(idx, 1);
        } else {
          groupModalState.selectedKeys.push(key);
        }
        renderGroupChipsSelection();
        updateGroupModalCurrent();
      };
    });
    renderGroupChipsSelection();
  } catch (e) {
    chipsEl.innerHTML = '<span class="muted">分组列表加载失败：' + esc(e.message) + '</span>';
  }
}
// 渲染 chip 的选中状态（多选）
function renderGroupChipsSelection(){
  const selected = new Set(groupModalState.selectedKeys.map(k => k.toLowerCase()));
  document.querySelectorAll('.group-chip').forEach(el => {
    const key = el.getAttribute('data-group-key') || '';
    if (selected.has(key.toLowerCase())) el.classList.add('selected');
    else el.classList.remove('selected');
  });
}
async function saveGroupModal(){
  const saveBtn = $('groupModalSave');
  if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '保存中…'; }
  try {
    // 保存前合并输入框中未提交的值（用户输入后直接点保存，未按回车的情况）
    const inputEl = $('groupModalInput');
    if (inputEl) {
      const v = String(inputEl.value || '').trim();
      if (v && !groupModalState.selectedKeys.some(k => k.toLowerCase() === v.toLowerCase())) {
        groupModalState.selectedKeys.push(v);
      }
      inputEl.value = '';
    }
    const keys = groupModalState.selectedKeys.slice();
    const response = await fetch('/stock-watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'set-group', symbol: groupModalState.symbol, groupKeys: keys }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || '保存失败');
    closeGroupModal();
    await loadWL();
    flash(keys.length ? '分组已保存：' + keys.join('、') : '已取消分组');
    invalidateAnalysisSnapshot();
    await loadAll();
  } catch (error) {
    alert('分组保存失败：' + error.message);
  } finally {
    if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = '保存'; }
  }
}
function renderGroupRisk(risk){
  const box=$('d_group_risk'),meta=$('d_group_risk_meta');if(!box)return;
  const group=risk?.group||'';
  if(meta){meta.textContent=risk?.level?'· '+groupRiskLevelLabel(risk.level):'';meta.className='intel-meta '+(risk?.level==='high'?'intel-meta-warn':'muted');}
  if(!group||risk?.coverage?.status==='not_configured'){
    box.innerHTML='<div class="detail-note soft compact">尚未设置分组。点击标题栏分组标可归组管理。</div>';
    return;
  }
  const coverage=risk?.coverage||{};
  if(risk?.level==='unavailable'){
    box.innerHTML='<div class="detail-note soft compact">分组“'+esc(group)+'”：'+esc(coverage.reason||'暂无关联风险记录')+'。</div>';
    return;
  }
  const items=(risk?.items||[]).map(item=>{
    const topics=(item.riskTopics||[]).map(groupRiskTopicLabel).join(' · ');
    const source=item.isCrossMarket?'跨市场 '+(item.market||'')+' '+(item.sourceSymbol||'') : item.isPeer?'同组 '+(item.sourceSymbol||'') : '本标的';
    const title=item.url?'<a href="'+esc(item.url)+'" target="_blank" rel="noreferrer">'+esc(item.title||'原始新闻')+'</a>':esc(item.title||'原始新闻');
    return '<div class="news-llm-row"><div class="nl-head"><span class="nl-sent-badge down">'+esc(source)+' · '+esc(item.riskScope||'risk')+'</span><span class="nl-time">'+(item.createdAt?new Date(item.createdAt).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}):'')+'</span></div><div class="nl-title">'+title+'</div><div class="nl-reasoning">'+esc(item.keyReasoning||'—')+'</div><div class="nl-meta">'+esc(topics||'负面事件')+' · 影响 '+esc(item.impactMagnitude||'—')+' · 把握 '+Math.round((Number(item.confidence)||0)*100)+'%</div></div>';
  }).join('');
  const crossCount = (risk?.crossMarketPeers||[]).length;
  const crossNote = crossCount > 0 ? ' · 跨市场关联 '+crossCount+' 只' : '';
  const summary=risk.level==='high'?'已触发新增仓保护：暂停试仓与加仓。':risk.level==='elevated'?'存在传播风险，供决策前复核；尚未阻断技术动作。':'未发现符合门槛的传播风险。';
  box.innerHTML='<div class="detail-note soft compact"><b>'+esc(groupRiskLevelLabel(risk.level))+'</b> · 分组“'+esc(group)+'” · '+esc(summary)+' 覆盖 '+Number(coverage.evaluatedRows||0)+' 条'+esc(crossNote)+'。</div>'+items;
}

// === 财报节奏：下一次财报日期 + 倒计时（移除建议文字，避免与动作徽章冲突） ===
function renderEarningsCadence(j, mkt, symbol){
  const box=$("d_earnings_cal"); if(!box)return;
  if(mkt==='KR'){ box.style.display='none'; return; }
  if(!j || j.error || !j.next_earnings_date){
    box.style.display='block';
    box.innerHTML='<div class="ec-empty">'+(mkt==='KR'?'韩国市场暂未接入财报日历。':'未在 '+(mkt||'—')+' 财报日历中找到 '+esc(symbol)+' 的下一次财报日。')+'</div>'
      +'<div class="ec-foot">数据每 6 小时刷新一次（Nasdaq / HKEX / 巨潮资讯）。</div>';
    return;
  }
  const days=j.days_to_earnings!=null&&Number.isFinite(Number(j.days_to_earnings))?Number(j.days_to_earnings):null;
  const fresh=j.is_fresh===true;
  const dateText=String(j.next_earnings_date);
  const isBoardMeeting = j.event_type === 'board_meeting';
  const isPreview = j.event_type === 'earnings_preview';
  // 事件简称：board_meeting→董事会会议，earnings_preview→业绩预告，其余→财报
  const eventShort = isBoardMeeting ? '董事会会议' : isPreview ? '业绩预告' : '财报';
  let tone, badge;
  if(!fresh){ tone='near'; badge='待核'; }
  else if(days==null){ tone='past'; badge='已过'; }
  else if(days<0){ tone='past'; badge='已过'; }
  else if(days===0){ tone='urgent'; badge='今日'+eventShort; }
  else if(days<=3){ tone='urgent'; badge=days+' 天后 '+eventShort+' · 临近'; }
  else if(days<=7){ tone='near'; badge=days+' 天后 '+eventShort+' · 关注'; }
  else { tone='far'; badge=days+' 天后 '+eventShort; }
  const sourceLabel={nasdaq:'Nasdaq',hkex_title_search:'HKEX',cninfo_announcement:'巨潮资讯'}[j.source]||j.source||'—';
  const eventLabel={earnings_release:'正式业绩日程',board_meeting:'董事会会议',earnings_preview:'业绩预告'}[j.event_type]||'财报事件';
  const confidenceLabel={scheduled:'已排期',official:'官方公告',official_notice:'官方通知',indicative:'仅作提示',unknown:'待确认'}[j.source_confidence]||'待确认';
  const freshnessLabel=fresh?'本轮完整扫描且仍在有效期内':(j.calendar_status==='partial'?'本轮扫描不完整，已停止风控使用':j.calendar_status==='failed'?'日历刷新失败，已停止风控使用':'日历数据过期，已停止风控使用');
  const fetchedAt=j.fetched_at?new Date(Number(j.fetched_at)).toLocaleString('zh-CN',{hour12:false}):'—';
  const items=[
    {k:isBoardMeeting?'下一次董事会会议':isPreview?'下一次业绩预告':'下一次财报', v:dateText},
    {k:'距今天数', v:days==null?'—':(days<0?('已过 '+(-days)+' 天'):(days+' 天'))},
    {k:'事件类型', v:eventLabel+' · '+confidenceLabel},
    {k:'财报期', v:j.fiscal_quarter||'—'},
    {k:'EPS 预期', v:j.eps_forecast!=null?String(j.eps_forecast):'—'},
    {k:'数据源', v:sourceLabel},
    {k:'最近抓取', v:fetchedAt}
  ];
  box.style.display='block';
  box.className='intel-body ec-card ec-'+tone;
  box.innerHTML='<div class="ec-badge-row"><span class="ec-badge ec-badge-'+tone+'">'+esc(badge)+'</span></div>'
    +'<div class="ec-grid">'+items.map(x=>'<div class="ec-item"><div class="ec-k">'+esc(x.k)+'</div><div class="ec-v">'+esc(String(x.v))+'</div></div>').join('')+'</div>'
    +'<div class="ec-foot">'+esc(freshnessLabel)+'；数据每 6 小时刷新一次。</div>';
}
// renderSignalLifecycle 已废弃：信号复盘移至实验室 renderAlgoAudit
// renderEarningsReaction 已废弃：财报预期差与维护表单移至控制中心/实验室，详情页只读

async function loadWL(){ const r = await fetch("/stock-watchlist"); wl = await r.json(); }
async function loadPos(){ const r = await fetch("/stock-positions"); const arr = await r.json(); pos = {}; arr.forEach(p => pos[p.symbol] = p); }

let _analysisAt = 0;
let _analysisEtag = '';
const ANALYSIS_REFRESH_MS = 15 * 1000;
function invalidateAnalysisSnapshot(){ _analysisAt = 0; }
async function loadAnalysisSnapshot(force = false){
  if(!force && lastAna && Object.keys(lastAna).length && Date.now() - _analysisAt < ANALYSIS_REFRESH_MS) return lastAna;
  const headers = {};
  if(_analysisEtag) headers['If-None-Match'] = _analysisEtag;
  const response = await fetch('/stock-analysis', { headers, cache:'no-cache' });
  if(response.status === 304 && lastAna){ _analysisAt = Date.now(); return lastAna; }
  if(!response.ok) throw new Error('股票分析加载失败：HTTP ' + response.status);
  const value = await response.json();
  _analysisEtag = response.headers.get('etag') || '';
  _analysisAt = Date.now();
  return value;
}
// Each extra has its own in-flight guard and timeout; failures retain the last
// successful value/timestamp and remain eligible for retry on the next refresh.
const stockExtrasInFlight = new Set();
async function fetchStockExtra(url){
  const response = await fetch(url, {signal: AbortSignal.timeout(8000)});
  if(!response.ok) throw new Error('附加数据加载失败：HTTP '+response.status);
  return response.json();
}
function refreshStockExtras(){
  const run = (key, due, url, apply) => {
    if(!due || stockExtrasInFlight.has(key)) return;
    stockExtrasInFlight.add(key);
    void fetchStockExtra(url).then(data => {
      apply(data);
      preserveStockScroll(()=>{
        renderGrid(lastRaw, lastAna, extData);
        refreshSelectedRisk();
      });
      if(key==='extended') detectSessionRiskAlerts(wl, extData);
    }).catch(error=>console.warn('[stock extras]',key,error.message))
      .finally(()=>stockExtrasInFlight.delete(key));
  };
  run('extended', true, '/stock/extended', data=>{extData=data.data||{};extMeta=data.meta||null;});
  run('earnings', !earningsUpcomingAt || Date.now()-earningsUpcomingAt>=6*60*60*1000, '/stock/earnings-upcoming?days=14', data=>{
    if(!Array.isArray(data)) throw new Error('Invalid earnings response');
    earningsUpcoming=data;earningsUpcomingAt=Date.now();
  });
}
let stockLoadInFlight, stockLoadRequested = false;
function loadAll(){
  stockLoadRequested = true;
  if(stockLoadInFlight) return stockLoadInFlight;
  stockLoadInFlight = (async()=>{
    do {
      stockLoadRequested = false;
      await loadAllCore();
      // An older response can repopulate analysis after a mutation invalidated it.
      if(stockLoadRequested) invalidateAnalysisSnapshot();
    } while(stockLoadRequested);
  })().finally(()=>{stockLoadInFlight=null;});
  return stockLoadInFlight;
}
async function loadAllCore(){
  try {
    const [raw, ana] = await Promise.all([
      fetch("/stock-snapshot").then(r => { if(!r.ok) throw new Error('行情加载失败：HTTP '+r.status); return r.json(); }),
      loadAnalysisSnapshot(), loadWL(), loadPos()
    ]);
    void ensureFxRates().then(fx => { if(fx) renderPortfolioBar(lastRaw, lastAna); }).catch(console.warn);
    document.querySelector('.board-loading')?.remove();
    lastRaw = raw;
    lastAna = ana;
    $("status").textContent = "页面更新 " + new Date().toLocaleTimeString();
    setConnState('ok');
    renderMarketStatus();
    renderPortfolioBar(raw, ana);
    renderActionQueue(raw, ana);
    renderGrid(raw, ana, extData);
    detectAlerts(ana, wl);
    detectSessionRiskAlerts(wl, extData);
    // A radar candidate can request a detail handoff without overriding later selection.
    if (requestedSymbol && wl.some(item => item.symbol === requestedSymbol)) {
      selectStock(requestedSymbol);
      requestedSymbol = null;
    } else if (selectedSym && document.body.classList.contains('reading-instrument')) {
      loadDetail(selectedSym,{full:false});
    } else if (!selectedSym && window.DashboardSplitView?.matches) {
      const firstSym = document.querySelector('#instrumentBoard .instrument-ticket')?.dataset.key;
      if (firstSym) selectStock(firstSym, { auto: true });
    }
    refreshStockExtras();
  } catch(e){
    console.error('[stock] loadAll failed', e);
    $("status").textContent = "连接断开";
    const pending = document.querySelector('.board-loading');
    if (pending) pending.textContent = '行情读取失败，请刷新重试';
    setConnState('err', e && e.message ? e.message : '');
  }
}

// 连接状态指示器：右上角圆点 + 文字（替代原黄色 warn 横幅）
function setConnState(state, reason){
  const dot = $('connIndicator');
  if (!dot) return;
  if (state === 'ok') {
    dot.className = 'conn-indicator conn-ok';
    dot.title = '后端连接正常';
  } else if (state === 'err') {
    dot.className = 'conn-indicator conn-err';
    dot.title = '后端连接断开' + (reason ? '：' + reason : '');
  } else {
    dot.className = 'conn-indicator conn-wait';
    dot.title = '连接中…';
  }
}

// file:// 打开时用 alert 提示（不再用黄色横幅）
if (location.protocol === "file:"){
  alert("⚠️ 检测到你正用 file:// 直接打开本页面，浏览器会拦截所有数据接口。请改用 http://127.0.0.1:8080/stock 访问。");
}

function indText(ai, chgPct){
  if (!ai || ai.error) return '<span class="muted">—</span>';
  const vr = ai.volRatio;
  const dist20 = ai.sma20Dist;
  const roc = ai.roc;
  const rsi = ai.rsi;
  const macdHist = ai.macdHist;
  const heavy = (vr != null && vr > MarketThresholds.VOLUME_RATIO.DISPLAY_HEAVY);
  const light = (vr != null && vr < MarketThresholds.VOLUME_RATIO.DISPLAY_LIGHT);
  const upDay = (chgPct != null && chgPct > 0.8);
  const downDay = (chgPct != null && chgPct < -0.8);

  let priceVol;
  if (upDay && heavy) priceVol = "放量上涨";
  else if (upDay && light) priceVol = "缩量涨";
  else if (upDay) priceVol = "上涨";
  else if (downDay && heavy) priceVol = "放量下跌";
  else if (downDay && light) priceVol = "缩量跌";
  else if (downDay) priceVol = "下跌";
  else if (heavy) priceVol = "放量震荡";
  else if (light) priceVol = "缩量震荡";
  else priceVol = "震荡";

  let label = "震荡", cls = "vp-flat";
  if (dist20 != null && roc != null && dist20 > MarketThresholds.REGIME.HIGH_ACCEL_DIST && roc > MarketThresholds.REGIME.HIGH_ACCEL_ROC) {
    label = heavy ? "放量拉升" : "高位拉升"; cls = "vp-hot";
  } else if (dist20 != null && roc != null && dist20 < MarketThresholds.REGIME.BREAKDOWN_DIST && roc < MarketThresholds.REGIME.BREAKDOWN_ROC) {
    label = heavy ? "放量破位" : "趋势下行"; cls = "vp-down";
  } else if (dist20 != null && dist20 < -3 && upDay && (rsi == null || rsi < 50)) {
    label = heavy ? "放量修复" : "修复中"; cls = "vp-repair";
  } else if (dist20 != null && roc != null && dist20 > 0 && roc > 3 && (macdHist == null || macdHist >= 0)) {
    label = heavy ? "放量上行" : "趋势上行"; cls = "vp-up";
  } else if (dist20 != null && roc != null && dist20 < 0 && roc < -3 && (macdHist == null || macdHist <= 0)) {
    label = heavy ? "放量下行" : "趋势下行"; cls = "vp-down";
  } else if (dist20 != null && Math.abs(dist20) <= 3 && (roc == null || Math.abs(roc) <= 4)) {
    label = heavy ? "放量震荡" : "震荡"; cls = "vp-flat";
  } else if (downDay && heavy) {
    label = "放量转弱"; cls = "vp-down";
  } else if (upDay && heavy) {
    label = "放量转强"; cls = "vp-up";
  }

  const volTag = (vr != null) ? '<sub>' + vr.toFixed(1) + 'x</sub>' : '';
  const title = '趋势：' + label + '；量价：' + priceVol
    + (dist20 != null ? '；MA20偏离 ' + dist20.toFixed(1) + '%' : '')
    + (roc != null ? '；20日动量 ' + roc.toFixed(1) + '%' : '')
    + (rsi != null ? '；RSI ' + rsi.toFixed(0) : '')
    + (vr != null ? '；量比 ' + vr.toFixed(1) + 'x' : '');
  return '<span class="vp ' + cls + '" title="' + esc(title) + '">' + label + volTag + '</span>';
}
function posHtml(s, st){
  const p = pos[s];
  if (!p || !p.shares || !p.cost || !st || st.price == null) return '<td data-field="pl" data-label="浮动盈亏"><small class="muted">—</small></td>';
  const mkt = (wl.find(w => w.symbol === s) || {}).market || "US";
  const pl = (st.price - p.cost) * p.shares;
  const pp = (st.price - p.cost) / p.cost * 100;
  const cls = pl >= 0 ? "disc" : "prem";
  return '<td data-field="pl" data-label="浮动盈亏" class="'+cls+'">'+curSym(mkt)+(pl>=0?"+":"")+pl.toFixed(0)+"<br><small>"+(pp>=0?"+":"")+pp.toFixed(2)+"%</small></td>";
}
function holdingHtml(s, mkt){
  const p = pos[s];
  if (p?.ledgerStatus === 'invalid') return '<td data-field="holding" data-label="持仓 / 成本" title="'+esc(p.ledgerError || '')+'"><small class="muted">持仓待核对</small></td>';
  if (!p || !p.shares) return '<td data-field="holding" data-label="持仓 / 成本"><small class="muted">—</small></td>';
  const cost = Number(p.cost);
  const origin=(POSITION_TYPE_LABELS[p.position_type]||'普通仓位')+' · '+(POSITION_SOURCE_LABELS[p.source]||'自主交易');
  const title = (cost>0 ? ('持仓成本 '+fmtPrice(cost,mkt)) : '持仓成本待补')+'；'+origin;
  return '<td data-field="holding" data-label="持仓 / 成本" class="holding-cell" title="'+esc(title)+'"><b>'+Number(p.shares).toLocaleString()+' 股</b><small>'+(cost>0 ? fmtPrice(cost,mkt) : '成本待补')+'</small>'+'<span class="position-origin">'+esc(origin)+'</span></td>';
}

// renderSessionRisk 已废弃：盘后风险覆盖逻辑已被 renderExecPlan 块 C 吸收

// 组合摘要条：总持仓市值 / 总浮盈
function renderPortfolioBar(raw, ana){
  const el = $('portfolioBar'); if(!el) return;
  // fxRates 来自 /stock/fx-status，是 1 CNY 兑外币（如 USD 0.139）。本币转 CNY 需除以该值。
  const fx = fxRates || { USD: 0.139, HKD: 1.087, KRW: 189 };
  const toCny = (val, mkt) => {
    const k = mkt === 'HK' ? 'HKD' : mkt === 'KR' ? 'KRW' : mkt === 'CN' ? null : 'USD';
    if(!k || !val) return val || 0;
    const rate = Number(fx[k]) || 1;
    return rate > 0 ? val / rate : val;
  };
  // 汇总持仓
  let totalMvCny = 0, totalPlCny = 0, hasPositionCount = 0, invalidPositionCount = 0;
  for(const w of wl){
    const mkt = (w.market || 'US').toUpperCase();
    const st = raw[w.symbol];
    const p = pos[w.symbol];
    if (p?.ledgerStatus === 'invalid') { invalidPositionCount++; continue; }
    if(!p || !Number(p.shares) || !Number(p.cost)) continue;
    hasPositionCount++;
    const price = st && st.price != null ? Number(st.price) : null;
    const shares = Number(p.shares), cost = Number(p.cost);
    const mvCny = price != null ? toCny(price * shares, mkt) : 0;
    const plCny = price != null ? toCny((price - cost) * shares, mkt) : 0;
    totalMvCny += mvCny;
    totalPlCny += plCny;
  }
  if(invalidPositionCount > 0){
    el.innerHTML = '<div class="pb-item"><span class="pb-k">持仓汇总待核对</span><span class="pb-v">'+invalidPositionCount+' 只标的账本异常</span></div>';
    el.style.display = 'flex';
    return;
  }
  if(hasPositionCount === 0){ el.style.display = 'none'; el.innerHTML = ''; return; }
  const plCls = totalPlCny >= 0 ? ' pos' : ' neg';
  let h = '<div class="pb-item"><span class="pb-k">持仓</span><span class="pb-v">' + hasPositionCount + ' 只</span></div>';
  h += '<div class="pb-item"><span class="pb-k">总市值</span><span class="pb-v">¥' + Math.round(totalMvCny).toLocaleString() + '</span></div>';
  h += '<div class="pb-item"><span class="pb-k">总浮盈</span><span class="pb-v' + plCls + '">' + (totalPlCny>=0?'+':'-') + '¥' + Math.round(Math.abs(totalPlCny)).toLocaleString() + '</span></div>';
  el.innerHTML = h;
  el.style.display = 'flex';
}

// 今日行动队列：只列出正式执行动作与待报价确认的风险退出。
function renderActionQueue(raw, ana){
  const el = $('actionQueueBar'); if(!el) return;
  const actions = [];
  for(const w of wl){
    const ai = ana && ana[w.symbol];
    const sw = ai && ai.swingDecision;
    if(!sw) continue;
    const hasPos = Number(pos[w.symbol]?.shares) > 0;
    const st = raw[w.symbol] || {};
    const name = st.name || w.symbol;
    let priority = -1, label = '', reason = '';
    // exit_pending 保留风险提醒，但后端已明确要求先取得有效报价；不能被前两项误列为可立即执行。
    if(sw.dataGate && sw.dataGate.status === 'exit_pending'){ priority = 1; label = '待确认退出'; reason = sw.reason || '风险退出等待有效报价'; }
    else if(hasPos && sw.executionAction === 'CLOSE'){ priority = 0; label = '清仓'; reason = sw.summary || '风险退出'; }
    else if(hasPos && sw.executionAction === 'REDUCE'){ priority = 0; label = '减仓'; reason = sw.summary || '风险减仓'; }
    else if(sw.executionAction === 'OPEN' && sw.actionable){ priority = 2; label = '试仓'; reason = sw.summary || ''; }
    else if(sw.executionAction === 'ADD' && sw.actionable){ priority = 2; label = '加仓'; reason = sw.summary || ''; }
    if(priority < 0) continue;
    actions.push({ symbol: w.symbol, name, label, reason, priority, action: sw.executionAction });
  }
  if(actions.length === 0){ el.style.display = 'none'; el.innerHTML = ''; return; }
  actions.sort((a, b) => a.priority - b.priority);
  const cls = ['aq-exit', 'aq-pending', 'aq-entry'];
  let h = '<span class="aq-title">今日行动</span>';
  for(const a of actions){
    h += '<button type="button" class="aq-item ' + cls[a.priority] + '" title="' + esc(a.reason) + '" onclick="selectStock(\'' + esc(a.symbol) + '\')">';
    h += '<span class="aq-label">' + esc(a.label) + '</span>';
    h += '<span class="aq-name">' + esc(a.name) + '</span>';
    h += '</button>';
  }
  el.innerHTML = h;
  el.style.display = 'flex';
}

let stockManageMode = false;

function toggleStockManageMode(){
  stockManageMode = !stockManageMode;
  const btn = $('toggleManageBtn');
  if (btn) {
    btn.setAttribute('aria-pressed', String(stockManageMode));
    btn.textContent = stockManageMode ? '完成' : '管理列表';
  }
  renderGrid(lastRaw, lastAna, extData);
}

function onStockSortChange(){
  const sel = $('sortSel');
  if (sel) {
    try { localStorage.setItem('stock_sort_mode', sel.value); } catch(e){ /* localStorage 可能禁用 */ }
  }
  reSort();
}

function removeSelectedStock(){
  if (selectedSym) delStock(selectedSym);
}

function renderGrid(raw, ana, ext){
  // 排序：交易中/行动优先（默认）/ 代码 / 现价 / 涨跌幅 / 手动顺序
  let rows = wl.slice();
  const mode = ($('sortSel') ? $('sortSel').value : 'auto') || 'auto';
  const numSort = (key, dir) => (a, b) => {
    const va = raw[a.symbol] && raw[a.symbol][key], vb = raw[b.symbol] && raw[b.symbol][key];
    const na = va == null || !Number.isFinite(va), nb = vb == null || !Number.isFinite(vb);
    if (na && nb) return 0;
    if (na) return 1;
    if (nb) return -1;
    return dir === 'asc' ? va - vb : vb - va;
  };
  if (mode === 'code_asc') rows.sort((a,b)=> (a.symbol||'').localeCompare(b.symbol||''));
  else if (mode === 'code_desc') rows.sort((a,b)=> (b.symbol||'').localeCompare(a.symbol||''));
  else if (mode === 'price_asc') rows.sort(numSort('price','asc'));
  else if (mode === 'price_desc') rows.sort(numSort('price','desc'));
  else if (mode === 'chg_asc') rows.sort(numSort('changePct','asc'));
  else if (mode === 'chg_desc') rows.sort(numSort('changePct','desc'));
  else if (mode === 'added') rows.sort((a,b)=> (a.added_at||0)-(b.added_at||0));
  else {
    // auto：行动优先（持仓卖出/待确认 -> 可买/加仓 -> 风险复核 -> 普通持仓 -> 交易中 -> 休市），同级保留手动顺序
    const priorityOf = (w) => {
      const ai = ana[w.symbol], sw = ai && ai.swingDecision, act = sw?.executionAction;
      const held = Number(pos[w.symbol]?.shares) > 0;
      if (held && (['CLOSE', 'REDUCE'].includes(act) || sw?.dataGate?.status === 'exit_pending')) return 0;
      if (['OPEN', 'ADD'].includes(act) && sw?.actionable) return 1;
      if (stockActionGroup(act, sw) === 'risk') return 2;
      if (held) return 3;
      return isOpen(w.symbol) ? 4 : 5;
    };
    rows = rows.map((w, idx) => ({ w, idx, pri: priorityOf(w) }))
      .sort((a, b) => (a.pri - b.pri) || (a.idx - b.idx))
      .map(x => x.w);
  }
  const {query,filter}=stockListControls.view();
  const groupCounts = {};
  rows=rows.filter(w=>{
    const st=raw[w.symbol]||{}, ai=ana[w.symbol], eff=swingTier(ai), action=eff?.action;
    const text=(w.symbol+' '+(w.label||'')+' '+(st.name||'')).toUpperCase();
    if ((query && !text.includes(query)) || !activeMarkets.has(w.market||'US')) return false;
    const group = stockActionGroup(action,eff?.swing);
    groupCounts[group] = (groupCounts[group] || 0) + 1;
    return filter === 'all' || group === filter;
  });
  stockListControls.setCount(rows.length,wl.length);
  $("empty").textContent=wl.length?(rows.length?'':'没有符合筛选条件的股票'):'还没有添加股票。点击「+ 添加」加入。';
  $("empty").style.display=rows.length?'none':'block';
  const cards = [];
  for (const w of rows){
    const s = w.symbol, mkt = w.market || "US";
    const st = raw[s], ai = ana[s];
    const price = (st && st.price != null) ? fmtPrice(st.price, mkt) : "--";
    const chg = (st && st.changePct != null) ? (st.changePct>=0?"+":"") + st.changePct.toFixed(2) + "%" : "--";
    const chgCls = (st && st.changePct != null) ? (st.changePct > 0 ? "up" : st.changePct < 0 ? "down" : "") : "";
    const plan = activeProfileStrategy(ai);
    const eff = swingTier(ai) || {};
    const sig = eff.action;
    const sigLabel = compactSignalLabel(eff);
    const sigSub = [eff.swing?.directionAssessment?.label,eff.swing?.timingAssessment?.label].filter(Boolean).join(' · ')
      || plan?.setup?.label || plan?.regime?.label || '';
    const pInfo = pos[s];
    const hasHeld = Boolean(pInfo && Number(pInfo.shares) > 0);
    let holdingNote = '', holdingTone = '';
    if (hasHeld && Number(pInfo.cost) > 0 && st && st.price != null) {
      const pp = (st.price - pInfo.cost) / pInfo.cost * 100;
      holdingNote = '浮盈 ' + (pp >= 0 ? '+' : '') + pp.toFixed(1) + '%';
      holdingTone = pp >= 0 ? 'disc' : 'prem';
    } else if (hasHeld) {
      holdingNote = Number(pInfo.shares).toLocaleString() + ' 股';
    }
    const qMf = eff.swing?.quantMf;
    const shortNote = qMf?.covered
      ? ('#' + qMf.rank + '/' + qMf.nScored + ' · ' + (qMf.aboveMa100 ? '站稳 MA100' : '低于 MA100'))
      : (sigSub || (sig ? '' : '决策数据待更新'));
    const codeLine = s + ' · ' + mktTag(mkt) + (isOpen(s) ? ' · 交易中' : '');
    cards.push({key:s, code:codeLine, name:st?.name || w.label || s,
      value:price, secondary:chg, tone:chgCls, stateLabel:sig ? sigLabel : '待更新',
      note:shortNote, held:hasHeld, holdingNote, holdingTone,
      group:stockActionGroup(sig,eff.swing)});
  }
  InstrumentBoard.render(
    [["risk","风险复核"],["entry","进场信号"],["hold","持有跟踪"],["observe","继续观察"]],
    cards,
    selectStock,
    groupCounts,
    {
      manageMode: stockManageMode,
      onRemove: delStock,
      onReorder: finishWatchReorder,
      canReorder: dragAllowed,
      onReorderBlocked: () => flash('清除搜索后才能拖动排序', '#a15c00'),
    }
  );
}

function dragAllowed(){
  // 有搜索查询时禁止拖拽（结果通常只有1个，无意义）；筛选器不影响拖拽
  const v=stockListControls.view();
  return !v.query;
}
async function finishWatchReorder(domSymbols){
  if(!Array.isArray(domSymbols)||!domSymbols.length)return;
  dragJustFinished=true;setTimeout(()=>dragJustFinished=false,120);
  // 部分渲染时：可见行按 DOM 顺序，不可见行保持原 wl 相对顺序
  const domSet=new Set(domSymbols);
  const hiddenSyms=wl.filter(w=>!domSet.has(w.symbol)).map(w=>w.symbol);
  let domIdx=0,hiddenIdx=0;
  const newOrder=wl.map(w=>domSet.has(w.symbol)?domSymbols[domIdx++]:hiddenSyms[hiddenIdx++]);
  // 先持久化到服务端，成功后再更新本地 wl
  try{
    const r=await fetch('/stock-watchlist',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'reorder',symbols:newOrder})});
    if(!r.ok)throw new Error('HTTP '+r.status);
    const rank=new Map(newOrder.map((s,i)=>[s,i+1]));
    wl.sort((a,b)=>(rank.get(a.symbol)||999)-(rank.get(b.symbol)||999));
    wl.forEach(w=>w.added_at=rank.get(w.symbol)||w.added_at);
    const curMode=$('sortSel')?$('sortSel').value:'auto';
    if(curMode!=='auto' && curMode!=='added'){ stockListControls.useManualOrder(); }
    flash('自选顺序已保存','#087a4f');
  }catch(e){flash('排序保存失败，正在恢复','#c9372c');await loadWL();renderGrid(lastRaw,lastAna,extData);}
}

function reSort(){ renderPortfolioBar(lastRaw, lastAna); renderActionQueue(lastRaw, lastAna); renderGrid(lastRaw, lastAna, extData); }
function cycleSort(key){
  const sel = $('sortSel');
  if (!sel) return;
  const cur = sel.value;
  // 三态循环：未激活 → 降序 → 升序 → 回到 auto（交易中置顶）
  const next = cur === key + '_desc' ? key + '_asc'
             : cur === key + '_asc' ? 'auto'
             : key + '_desc';
  sel.value = next;
  try { localStorage.setItem('stock_sort_mode', next); } catch(e){ /* localStorage 可能禁用 */ }
  reSort();
}
function updateSortButtons(){}
function restoreSortMode(){
  try {
    let v = localStorage.getItem('stock_sort_mode');
    if (v === 'code') v = 'code_desc';
    else if (v === 'chg') v = 'chg_desc';
    else if (v === 'auto' || !v) v = 'auto';
    const sel = $('sortSel');
    if (sel) {
      localStorage.setItem('stock_sort_mode', v);
      sel.value = v;
      if (sel.value !== v) sel.value = 'auto';
    }
  } catch(e){ /* localStorage 可能禁用 */ }
}

const stockNavigation = DashboardDetailHistory(['symbol'], symbol => {
  if (wl.some(item => item.symbol === symbol)) selectStock(symbol);
  else requestedSymbol = symbol;
}, () => { requestedSymbol = null; InstrumentBoard.close(); });
function showDetailPanel(opts = {}){
  if (opts.syncHistory !== false) stockNavigation.enter(selectedSym);
  InstrumentBoard.open(selectedSym, opts);
}
function hideDetailPanel(){ stockNavigation.back(); }
function selectStock(s, opts = {}){
  const changing=selectedSym!==s;
  selectedSym = s;
  const rmBtn = $('d_remove_btn');
  if (rmBtn) rmBtn.hidden = !s;
  const detailScroller=document.querySelector('.split-detail');if(detailScroller)detailScroller.scrollTop=0;
  if(changing)prepareStockCharts(s);
  loadDetail(s,{full:true});
  showDetailPanel({ syncHistory: !opts.auto, auto: !!opts.auto });
  if(changing)requestAnimationFrame(()=>{const sc=document.querySelector('.split-detail');if(sc)sc.scrollTop=0;});
}

// 关闭选中时显示占位提示（不再隐藏整个面板）
function closeDetail(){
  selectedSym = null;
  const rmBtn = $('d_remove_btn');
  if (rmBtn) rmBtn.hidden = true;
  riskRadarEarnings = null;
  stockOptionRenderKey = '';
  stockShortRenderKey = '';
  stockChartKey = '';
  stockHeavySymbol = null;
  stockHeavyAt = 0;
  stockChartRequestId++;
  if(stockChartController)stockChartController.abort();
  stockChartController=null;
  // 标题栏：复位为 idle
  $("d_head_idle").style.display = "block";
  $("d_head_main").style.display = "none";
  // 段 1 决策卡清空（同时复位 tone-* 类，避免下次渲染前残留）
  const dc = $("d_decision"); if(dc){ dc.className = "decision-card"; dc.innerHTML = ""; }
  // 段 2 关键风险卡清空
  const rc = $("d_risk_card"); if(rc){ rc.className = "risk-card"; rc.innerHTML = ""; }
  // 段 3 决策依据清空
  const basis = $("d_basis"); if(basis){ basis.innerHTML = ""; }
  // 段 6 深度情报子板块清空
  const opt = $("d_opt"); if(opt){ opt.innerHTML = ""; }
  const ec = $("d_earnings_cal"); if(ec){ ec.style.display = "none"; ec.innerHTML = ""; }
  const ir = $("d_group_risk"); if(ir){ ir.innerHTML = ''; }
  // fold-meta 计数复位
  ["d_basis_meta","d_group_risk_meta"].forEach(id=>{
    const el = $(id); if(el) el.textContent = "";
  });
  clearStockCharts(false);
}

let stockChartResizeObserver = null;
function ensureStockCharts(){
  if (!chPrice) {
    const host = $('chPrice');
    host.replaceChildren();
    chPrice = echarts.init(host);
    if (!stockChartResizeObserver && window.ResizeObserver) {
      stockChartResizeObserver = new ResizeObserver(() => {
        requestAnimationFrame(() => { try { chPrice && chPrice.resize(); } catch(e){} });
      });
      stockChartResizeObserver.observe(host);
    }
  }
  // chChg 已移除（涨跌图合并进主图），不再 init
}

function clearStockCharts(loading=true){
  if (!window.echarts || !chPrice && !$('stockStudy').open) {
    $('chPrice').textContent = loading ? '正在加载图表…' : '';
    return;
  }
  ensureStockCharts();
  stockChartKey='';
  chPrice.hideLoading();
  chPrice.clear();
  const summary=$('stockChartStudySummary');if(summary)summary.innerHTML='';
  if(loading){
    const loadingOpts={text:'正在加载图表…',color:'#155eef',textColor:'#64748b',maskColor:'rgba(255,255,255,.92)',fontSize:12,showSpinner:true};
    chPrice.showLoading('default',loadingOpts);
  }
}

function prepareStockCharts(s){
  syncStockChartProfileUI();
  stockChartRequestId++;
  if(stockChartController)stockChartController.abort();
  stockChartController=null;
  const cached=stockChartCache.get(stockChartCacheKey(s,stockChartProfile));
  if(cached && $('stockStudy').open)drawCharts(s,cached.study,cached.history,cached.ai,cached.position,cached.market,true);
  else clearStockCharts(true);
}

function stockChartCacheKey(symbol,profileId){return String(symbol||'')+'|'+String(profileId||'balanced');}
function syncStockChartProfileUI(formalProfileId='balanced'){
  document.querySelectorAll('[data-chart-profile]').forEach(button=>button.classList.toggle('active',button.dataset.chartProfile===stockChartProfile));
  const note=$('stockChartProfileNote');
  if(note)note.textContent='图表视角：'+({responsive:'敏捷观察',balanced:'均衡决策',confirmed:'稳健确认'}[stockChartProfile]||stockChartProfile)+' · 正式决策：'+({responsive:'敏捷观察',balanced:'均衡决策',confirmed:'稳健确认'}[formalProfileId]||formalProfileId);
}
function setStockChartProfile(profileId){
  const next=['responsive','balanced','confirmed'].includes(profileId)?profileId:'balanced';
  if(next===stockChartProfile)return;
  stockChartProfile=next;
  const ai=selectedSym?lastAna[selectedSym]:null;
  syncStockChartProfileUI(ai?.signalProfiles?.effectiveProfileId||'balanced');
  if(!selectedSym)return;
  const market=ai?.market||wl.find(item=>item.symbol===selectedSym)?.market||'US';
  const cached=stockChartCache.get(stockChartCacheKey(selectedSym,next));
  if(cached)drawCharts(selectedSym,cached.study,cached.history,ai||cached.ai,pos[selectedSym]||cached.position,market,true);
  else loadStockCharts(selectedSym,ai,pos[selectedSym],market,true);
}

function loadStockCharts(s,ai,position,mkt,replace=false){
  if(selectedSym!==s)return;
  const requestId=++stockChartRequestId;
  if(stockChartController)stockChartController.abort();
  const controller=new AbortController();stockChartController=controller;
  const requestedProfile=stockChartProfile;
  Promise.all([
    fetch("/stock-history?symbol="+encodeURIComponent(s)+"&minutes=240",{signal:controller.signal}).then(r=>r.json()),
    fetch("/stock/chart-studies?symbol="+encodeURIComponent(s)+"&profile="+encodeURIComponent(requestedProfile)+"&days=320",{signal:controller.signal}).then(r=>r.ok?r.json():Promise.reject(new Error('chart studies HTTP '+r.status))),
    DashboardCharts.load()
  ]).then(([history,study])=>{
    if(selectedSym!==s||requestId!==stockChartRequestId||requestedProfile!==stockChartProfile)return;
    const payload={history:Array.isArray(history)?history:[],study,ai,position,market:mkt,at:Date.now()};
    stockChartCache.set(stockChartCacheKey(s,requestedProfile),payload);
    syncStockChartProfileUI(study?.formalProfileId||ai?.signalProfiles?.effectiveProfileId||'balanced');
    drawCharts(s,study,payload.history,ai,position,mkt,replace);
  }).catch(e=>{
    if(e.name==='AbortError'||selectedSym!==s||requestId!==stockChartRequestId)return;
    if(!stockChartCache.has(stockChartCacheKey(s,requestedProfile))){
      clearStockCharts(false);
      if (!chPrice || !$('stockStudy').open) { $('chPrice').textContent='日K暂时无法加载'; return; }
      chPrice.setOption({title:{text:'日K暂时无法加载',left:'center',top:'middle',textStyle:{fontSize:12,color:'#8a9099'}}});
    }
  }).finally(()=>{if(requestId===stockChartRequestId)stockChartController=null;});
}

async function loadDetail(s,opts={}){
  selectedSym = s;
  const newSymbol=stockHeavySymbol!==s;
  const heavy=opts.full===true||newSymbol||(Date.now()-stockHeavyAt>=60000);
  if(heavy){stockHeavySymbol=s;stockHeavyAt=Date.now();}
  // 切换股票时立即清空 5 个情报子板块与 fold-meta，避免上一支股票的数据残留
  if(newSymbol){
    ["d_group_risk","d_earnings_cal"].forEach(id=>{
      const el = $(id); if(el) el.innerHTML = "";
    });
    ["d_basis_meta","d_group_risk_meta","d_signals_meta"].forEach(id=>{
      const el = $(id); if(el) el.textContent = "";
    });
    riskRadarEarnings = null;
    // 切换股票时，如果当前在信号 tab，自动加载新股信号
    const activeTab = document.querySelector('.detail-tab.active');
    if(activeTab && activeTab.dataset.tab === 'signals') loadSignalHistory(s);
  }
  if(heavy){ ++stockDetailRequestId; }
  try {
    // 复用 loadAll 已拉取的全量快照/分析，避免每次点击重新请求全量数据
    let raw = lastRaw, ana = lastAna;
    if (!raw || !ana || !raw[s] || !ana[s]) {
      raw = await fetch("/stock-snapshot").then(r => r.json());
      ana = await loadAnalysisSnapshot();
      lastRaw = raw; lastAna = ana;
    }
    if(selectedSym!==s)return;
    const w = wl.find(x => x.symbol === s) || {};
    const mkt = w.market || "US";
    const st = raw[s], ai = ana[s];
    const plan = activeProfileStrategy(ai);
    const eff = swingTier(ai) || {};
    const sw = swingPlan(ai);
    const displayName = w.label || (st && st.name) || s;
    // === 段 0：标题栏（名称 / 代码 / 市场标 / 财报标 / 分组标 / 动作徽章 / 现价 / 涨跌%） ===
    $("d_head_idle").style.display = "none";
    $("d_head_main").style.display = "flex";
    $("d_h_name").textContent = displayName;
    $("d_h_code").textContent = s;
    const mktBadge = $("d_h_mkt");
    mktBadge.textContent = mktTag(mkt);
    mktBadge.className = "mkt-badge mkt-" + mkt;
    $("d_h_earn").innerHTML = earningsTagFor(s, mkt);
    // 分组标：显示归属分组（支持多分组，每个分组一个 chip），点击可调整
    // 优先用后端返回的 groupKeys 数组；为空时回退到单个 group 字段
    const gr = ai && ai.groupRisk ? ai.groupRisk : {};
    const groupKeys = Array.isArray(gr.groupKeys) && gr.groupKeys.length
      ? gr.groupKeys.map(k => String(k || '').trim()).filter(Boolean)
      : String(gr.group || '').split(',').map(k => k.trim()).filter(Boolean);
    const groupFlagBox = $("d_h_group");
    if (groupKeys.length > 0) {
      groupFlagBox.innerHTML = groupKeys.map(k => '<span class="head-group-flag" title="点击调整分组">'+esc(k)+'</span>').join('');
      groupFlagBox.querySelectorAll('.head-group-flag').forEach(el => {
        el.addEventListener('click', () => configureGroup(s, mkt, groupKeys.join(',')));
      });
    } else {
      groupFlagBox.innerHTML = '<span class="head-group-flag unset" title="点击设置分组">未分组</span>';
      groupFlagBox.querySelector('.head-group-flag').addEventListener('click', () => configureGroup(s, mkt, ''));
    }
    // 动作徽章：唯一动作标识
  const algoSlot = $("d_h_algo"); if(algoSlot) algoSlot.innerHTML = "";
    const headAction = $("d_h_action");
    function updateHeadBadge(label, cls) {
      headAction.textContent = label || "";
      headAction.className = "badge " + (cls || "b-null");
    }
    if (sw){
      updateHeadBadge(swingDisplay(sw).label, swingBadgeClass(sw));
    } else { updateHeadBadge("", "b-null"); }
    // 现价 + 涨跌%
    $("d_h_price").textContent = (st && st.price != null) ? fmtPrice(st.price, mkt) : "--";
    const chgEl = $("d_h_chg");
    if (st && st.changePct != null) {
      chgEl.textContent = (st.changePct>=0?"+":"") + st.changePct.toFixed(2) + "%";
      chgEl.className = "head-chg " + (st.changePct>=0 ? "up" : "down");
    } else { chgEl.textContent = "--"; chgEl.className = "head-chg"; }
    // === 层 1：决策与执行（决策卡，含执行计划） ===
    const groupRiskData = (ai&&ai.groupRisk)||null;
    refreshSelectedRisk();
    // === 层 3：决策依据（折叠区） ===
    if(heavy)preserveStockScroll(()=>renderDecisionBasis(ai, plan, sw));
    if(heavy)loadSignalTransition(s);
    // === 层 4：K 线图 ===
    const p = pos[s];
    if(heavy && $('stockStudy').open)loadStockCharts(s, ai, p, mkt, newSymbol);
    // === 层 5：深度情报（6 个子板块，风险计数已移至「关键风险」卡） ===
    if(heavy)preserveStockScroll(()=>{
      renderGroupRisk(groupRiskData);
    });
    // 财报节奏：独立接口，6h 刷新一次，非阻塞；返回后更新风险雷达与风险卡
    if(heavy){
      const earningsRequestId=stockDetailRequestId;
      fetch("/stock/earnings-next?symbol=" + encodeURIComponent(s) + "&market=" + encodeURIComponent(mkt)).then(r=>r.json()).then(j=>{
        if(selectedSym!==s||earningsRequestId!==stockDetailRequestId)return;
        preserveStockScroll(()=>{
          renderEarningsCadence(j, mkt, s);
          riskRadarEarnings = j;
          rememberRiskDetail(s,'earnings',j);
          refreshSelectedRisk();
        });
      }).catch(()=>{ const el=$("d_earnings_cal"); if(el){ el.style.display='none'; el.innerHTML=''; } });
      // 持仓 tab：操作事件历史（非阻塞）
      if(newSymbol) loadTradeHistory(s);
    }
    // 持仓卡片更新
    updatePL(st ? st.price : null, mkt, s);
  } catch(e){ console.warn('[stock]', e?.message||e); }
}

// 旧 backtest/forward/lifecycle 渲染相关函数已全部废弃：内容移至实验室页面的 renderAlgoAudit

// 持仓状态由操作事件推算，onPosInput/savePos 已废弃（持仓编辑区移除）

function updatePL(price, mkt, sym){
  const s = sym || selectedSym;
  const p = pos[s] || {};
  if (p.ledgerStatus === 'invalid') {
    for (const id of ['pos_card_shares','pos_card_cost','pos_card_pl','pos_card_mv']) {
      const el = $(id);
      if (el) { el.textContent = '待核对'; el.className = 'pos-v muted'; el.title = p.ledgerError || ''; }
    }
    return;
  }
  const shares = p.shares || 0;
  const cost = p.cost || 0;
  // 同步更新持仓 tab 的 4 指标卡片
  renderPositionCards(shares, cost, price, mkt);
}

// === 持仓 tab：4 指标卡片 ===
function renderPositionCards(shares, cost, price, mkt){
  const sym = curSym(mkt);
  const elShares = $("pos_card_shares"), elCost = $("pos_card_cost"), elPl = $("pos_card_pl"), elMv = $("pos_card_mv");
  if(!elShares) return;
  if(shares > 0){
    elShares.textContent = shares + " 股";
    elShares.className = "pos-v";
    elCost.textContent = sym + (cost>0 ? cost.toFixed(2) : "—");
    elCost.className = "pos-v";
    if(price != null && cost > 0){
      const pl = (price - cost) * shares;
      const pp = (price - cost) / cost * 100;
      elPl.textContent = sym + (pl>=0?"+":"") + pl.toFixed(0) + " · " + (pp>=0?"+":"") + pp.toFixed(2) + "%";
      elPl.className = "pos-v " + (pl>=0?"disc":"prem");
      elMv.textContent = sym + (price * shares).toFixed(0);
      elMv.className = "pos-v";
    } else {
      elPl.textContent = "—"; elPl.className = "pos-v muted";
      elMv.textContent = price != null ? sym + (price * shares).toFixed(0) : "—"; elMv.className = "pos-v";
    }
  } else {
    elShares.textContent = "空仓"; elShares.className = "pos-v muted";
    elCost.textContent = "—"; elCost.className = "pos-v muted";
    elPl.textContent = "—"; elPl.className = "pos-v muted";
    elMv.textContent = "—"; elMv.className = "pos-v muted";
  }
}

// === 操作事件：录入 + 历史 ===
async function addTradeEvent(){
  const s = selectedSym; if(!s) return;
  const type = $("t_type").value;
  const shares = parseInt($("t_shares").value) || 0;
  const price = parseFloat($("t_price").value) || 0;
  const fee = parseFloat($("t_fee").value) || 0;  // 可选，默认 0
  const date = $("t_date").value || new Date().toISOString().slice(0,10);
  const note = $("t_note").value.trim();
  if(shares <= 0 || price <= 0){ flash("请填写股数和单价", "#e0483a"); return; }
  const w = wl.find(x => x.symbol === s) || {};
  const market = w.market || "US";
  try {
    const r = await fetch("/stock/trade-events", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol: s, market, event_type: type, shares, price, fee, date, note }) });
    if(!r.ok) throw new Error("HTTP " + r.status);
    const j = await r.json();
    flash("已记录 ✓", "#1a9d5a");
    // 清空表单
    $("t_shares").value = ""; $("t_price").value = ""; $("t_fee").value = ""; $("t_note").value = "";
    // 刷新持仓（由事件推算）+ 历史
    await loadPos();
    updatePL(lastRaw[s] ? lastRaw[s].price : null, market, s);
    await loadTradeHistory(s);
  } catch(e){ flash("记录失败：" + e.message, "#e0483a"); }
}

async function loadTradeHistory(symbol){
  const el = $("d_trade_history"); if(!el) return;
  const myId = ++stockTradeHistoryRequestId;
  // 立即清空：避免切换股票时残留上一支的记录（慢速环境下 fetch 期间旧 DOM 仍可见）
  el.innerHTML = '<div class="detail-note soft compact">加载操作事件中…</div>';
  try {
    const r = await fetch("/stock/trade-events?symbol=" + encodeURIComponent(symbol));
    if(!r.ok) throw new Error("HTTP " + r.status);
    const events = await r.json();
    // 响应返回时校验：若用户已切到其他股票或发起新请求，丢弃本次响应
    if (selectedSym !== symbol || myId !== stockTradeHistoryRequestId) return;
    if(!Array.isArray(events) || !events.length){
      el.innerHTML = '<div class="detail-note soft compact">暂无操作事件。</div>';
      return;
    }
    const typeLabel = { buy: "买入", sell: "卖出", cost_adjust: "成本调整" };
    const typeCls = { buy: "ev-buy", sell: "ev-sell", cost_adjust: "ev-cost" };
    const sourceLabel = { imported: "导入", manual: "手动", migration: "迁移", signal_journal: "执行账本" };
    const w = wl.find(x => x.symbol === symbol) || {};
    const sym = curSym(w.market || "US");
    el.innerHTML = '<table><thead><tr><th>日期</th><th>类型</th><th class="num">股数</th><th class="num">单价</th><th class="num">费用</th><th>来源</th><th>备注</th><th class="op-col">操作</th></tr></thead><tbody>'
      + events.map(e => {
        const voided = !!e.voided_at;
        const note = voided ? ((e.note ? e.note + ' · ' : '') + '已作废：' + (e.void_reason || '用户作废')) : (e.note || '');
        const action = voided ? '<span class="muted">已作废</span>' : (e.source==='signal_journal' ? '<span class="muted">账本锁定</span>' : '<button class="del-event-btn" title="作废该记录（保留审计链）" onclick="voidTradeEvent(\''+esc(symbol)+'\','+e.id+',this)">作废</button>');
        return '<tr data-id="'+e.id+'"'+(voided?' style="opacity:.55"':'')+'><td>'+esc(e.date)+'</td><td class="'+(typeCls[e.type]||'')+'">'+esc(typeLabel[e.type]||e.type)+'</td><td class="num">'+e.shares+'</td><td class="num">'+sym+Number(e.price).toFixed(2)+'</td><td class="num">'+(e.fee!=null?sym+Number(e.fee).toFixed(2):'—')+'</td><td>'+esc(sourceLabel[e.source]||e.source||'—')+'</td><td>'+esc(note)+'</td><td class="op-col">'+action+'</td></tr>';
      }).join('')
      + '</tbody></table>';
  } catch(e){
    if (selectedSym !== symbol || myId !== stockTradeHistoryRequestId) return;
    el.innerHTML = '<div class="detail-note soft compact">加载失败：'+esc(e.message)+'</div>';
  }
}

async function voidTradeEvent(symbol, id, btn){
  if(!symbol || !id) return;
  if(!confirm("确定作废该操作事件？原始记录会保留，持仓将按未作废事件重新推算。")) return;
  try {
    const r = await fetch("/stock/trade-events/void", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ symbol, id, reason: "用户在股票详情作废" }) });
    const j = await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(j.error || "HTTP " + r.status);
    flash("已作废 ✓", "#1a9d5a");
    // 刷新持仓（由事件推算）+ 历史
    await loadPos();
    updatePL(lastRaw[symbol] ? lastRaw[symbol].price : null, wl.find(x=>x.symbol===symbol)?.market || "US", symbol);
    await loadTradeHistory(symbol);
  } catch(e){ flash("作废失败："+e.message, "#e0483a"); }
}

function latestFinite(values){
  for(let index=(values||[]).length-1;index>=0;index--){const value=Number(values[index]);if(Number.isFinite(value))return value;}
  return null;
}
function renderStockStudySummary(study,ai){
  const el=$('stockChartStudySummary');if(!el)return;
  const studies=study?.studies||{},snapshot=study?.snapshot||{},metrics=snapshot.metrics||{};
  const rsi=latestFinite(studies.rsi?.values),macd=latestFinite(studies.macd?.histogram),ratio=latestFinite(studies.volume?.ratio);
  const profileId=study?.profile?.id||stockChartProfile;
  const volumeText=profileId==='balanced'
    ? (Number.isFinite(Number(metrics.volumePriceCorrelation))?'量价相关 '+Number(metrics.volumePriceCorrelation).toFixed(2):'量价相关 —')
    : (ratio!=null?'量比 '+ratio.toFixed(2):'量比 —');
  let relativeFast=metrics.relativeFast;
  let relativeSlow=metrics.relativeSlow;
  if(profileId==='balanced'){
    relativeFast=ai?.relativeStrength?.rel20;
    relativeSlow=ai?.relativeStrength?.rel60;
  }
  const relFast=Number(relativeFast),relSlow=Number(relativeSlow);
  const relCls=v=>v>0?'up':v<0?'down':'';
  const relativeHtml=Number.isFinite(relFast)
    ? '相对强弱 <span class="'+relCls(relFast)+'">'+relFast.toFixed(1)+'%</span>'+(Number.isFinite(relSlow)?' / <span class="'+relCls(relSlow)+'">'+relSlow.toFixed(1)+'%</span>':'')
    : '相对强弱 —';
  const macdParams=studies.macd?.parameters||{};
  const items=[
    esc(`RSI${studies.rsi?.period||'—'} ${rsi!=null?rsi.toFixed(1):'—'}`),
    esc(`MACD ${macdParams.fast||'—'}/${macdParams.slow||'—'}/${macdParams.signal||'—'} ${macd!=null?(macd>=0?'+':'')+macd.toFixed(2):'—'}`),
    esc(volumeText),relativeHtml,
  ];
  el.innerHTML=items.map(html=>'<span>'+html+'</span>').join('');
}
function stageLevelVisual(role,active){
  const base=role==='invalidate'?{color:'#e0483a',type:'solid'}
    :role==='confirm'?{color:'#1a9d5a',type:'dashed'}
      :role==='review'?{color:'#7a8494',type:'dotted'}
        :{color:'#3276b1',type:'dashed'};
  return {...base,opacity:active===false?0.45:0.95};
}

// The browser renders backend studies verbatim. It no longer recalculates a
// standalone MA20 or maintains a second indicator parameter set.
function drawCharts(symbol,study,h,ai,position,mkt,replace=false){
  const bars=Array.isArray(study?.bars)?study.bars:[],lastK=bars.at(-1),lastH=h&&h.length?h[h.length-1]:null;
  if(selectedSym!==symbol)return;
  const profileId=study?.profile?.id||stockChartProfile;
  const currentDecision=ai?.profileDecisions?.[profileId]||(ai?.swingDecision?.profileId===profileId?ai.swingDecision:null);
  const stagePlan=currentDecision?.stagePlan||study?.stagePlan||null;
  const chartKey=JSON.stringify([symbol,profileId,lastK&&lastK.date,lastK&&lastK.close,lastK&&lastK.volume,lastH&&lastH.ts,position&&position.cost,stagePlan]);
  if(!replace&&chartKey===stockChartKey)return;
  stockChartKey=chartKey;
  ensureStockCharts();chPrice.hideLoading();
  renderStockStudySummary(study,ai);
  syncStockChartProfileUI(study?.formalProfileId||ai?.signalProfiles?.effectiveProfileId||'balanced');
  const updateOpts={notMerge:true,lazyUpdate:true,silent:true};
  if(!bars.length){
    const times=(h||[]).map(row=>new Date(row.ts).toLocaleTimeString());
    chPrice.setOption({animation:false,title:{text:'盘中价格',left:10,textStyle:{fontSize:12}},grid:{left:52,right:14,top:34,bottom:24},tooltip:{trigger:'axis'},xAxis:{type:'category',data:times},yAxis:{type:'value',scale:true},series:[{type:'line',data:(h||[]).map(row=>row.price),showSymbol:false,lineStyle:{width:2,color:'#155eef'}}]},updateOpts);
    return;
  }
  const studies=study.studies||{},dates=bars.map(row=>row.date),candles=bars.map(row=>[row.open,row.close,row.low,row.high]);
  const markLines=[];
  const addLevel=(name,value,role='observe',active=true)=>{
    if(!isChartPrice(value))return;
    const visual=stageLevelVisual(role,active);
    markLines.push({name,yAxis:Number(value),lineStyle:{color:visual.color,type:visual.type,width:1.4,opacity:visual.opacity},label:{formatter:(active===false?'未激活 · ':'')+name+' {c}',color:visual.color,fontSize:10.5,fontWeight:700,position:'insideEndTop',backgroundColor:'rgba(255,255,255,.88)',padding:[2,5],borderRadius:3}});
  };
  if(position&&position.shares&&position.cost)addLevel('成本',position.cost,'review',true);
  for(const item of stagePlan?.levels||[])addLevel(item.label,item.value,item.role,item.active);
  const entryArea=stagePlan?.entryRange&&isChartPrice(stagePlan.entryRange.low)&&isChartPrice(stagePlan.entryRange.high)
    ? [[{name:'入场区间',yAxis:Number(stagePlan.entryRange.low),itemStyle:{color:'rgba(26,157,90,.09)'}},{yAxis:Number(stagePlan.entryRange.high)}]] : [];
  const volumes=bars.map(row=>({value:row.volume||0,itemStyle:{color:Number(row.close)>=Number(row.open)?'rgba(8,122,79,.55)':'rgba(201,55,44,.48)'}}));
  const maColors=['#7b61a8','#1f77b4','#8a5a20'];
  const priceSeries=[{name:'K线',type:'candlestick',data:candles,itemStyle:{color:'#087a4f',color0:'#c9372c',borderColor:'#087a4f',borderColor0:'#c9372c'},markLine:{silent:true,symbol:'none',data:markLines},markArea:{silent:true,data:entryArea}}];
  Object.entries(studies.movingAverages||{}).forEach(([period,values],index)=>priceSeries.push({name:'MA'+period,type:'line',data:values,showSymbol:false,smooth:true,lineStyle:{width:1.35,color:maColors[index%maColors.length]},connectNulls:false}));
  const boll=studies.bollinger||{};
  priceSeries.push(
    {name:'BOLL中',type:'line',data:boll.middle||[],showSymbol:false,lineStyle:{width:1,color:'#a87bb5',type:'dotted'},connectNulls:false},
    {name:'BOLL上',type:'line',data:boll.upper||[],showSymbol:false,lineStyle:{width:1,color:'rgba(122,132,148,.7)',type:'dashed'},connectNulls:false},
    {name:'BOLL下',type:'line',data:boll.lower||[],showSymbol:false,lineStyle:{width:1,color:'rgba(122,132,148,.7)',type:'dashed'},connectNulls:false}
  );
  const rsiBands=studies.rsi?.bands||{};
  const rsiMarkLines=[];
  [['超卖',rsiBands.hardLow,'#1a9d5a'],['偏低',rsiBands.softLow,'#7fbf9f'],['偏高',rsiBands.softHigh,'#d3a64b'],['超买',rsiBands.hardHigh,'#e0483a']].forEach(([name,value,color])=>{if(Number.isFinite(Number(value)))rsiMarkLines.push({name,yAxis:Number(value),lineStyle:{color,type:'dotted',width:1,opacity:.65},label:{show:false}});});
  const macdHist=(studies.macd?.histogram||[]).map(value=>({value,itemStyle:{color:Number(value)>=0?'rgba(8,122,79,.65)':'rgba(201,55,44,.62)'}}));
  const oldZoom=!replace&&chPrice.getOption&&chPrice.getOption().dataZoom?.[0];
  const defaultStart=Math.max(0,100-(90/bars.length*100));
  const xAxis=[0,1,2,3].map((gridIndex)=>({type:'category',gridIndex,data:dates,boundaryGap:true,axisLabel:{show:gridIndex===3,fontSize:10,hideOverlap:true},axisLine:{lineStyle:{color:'#d9dee5'}},axisTick:{show:false}}));
  const series=[...priceSeries,
    {name:'成交量',type:'bar',xAxisIndex:1,yAxisIndex:1,data:volumes,barMaxWidth:7},
    {name:'RSI'+(studies.rsi?.period||''),type:'line',xAxisIndex:2,yAxisIndex:2,data:studies.rsi?.values||[],showSymbol:false,lineStyle:{width:1.4,color:'#d08b00'},markLine:{silent:true,symbol:'none',data:rsiMarkLines}},
    {name:'MACD柱',type:'bar',xAxisIndex:3,yAxisIndex:3,data:macdHist,barMaxWidth:6},
    {name:'DIF',type:'line',xAxisIndex:3,yAxisIndex:3,data:studies.macd?.line||[],showSymbol:false,lineStyle:{width:1,color:'#d08b00'}},
    {name:'DEA',type:'line',xAxisIndex:3,yAxisIndex:3,data:studies.macd?.signalLine||[],showSymbol:false,lineStyle:{width:1,color:'#3276b1'}}
  ];
  chPrice.setOption({
    animation:false,
    legend:{top:2,left:8,data:priceSeries.slice(1).map(item=>item.name),textStyle:{fontSize:10,color:'#64748b'}},
    grid:[{left:58,right:24,top:30,height:'40%'},{left:58,right:24,top:'48%',height:'9%'},{left:58,right:24,top:'62%',height:'12%'},{left:58,right:24,top:'79%',height:'15%'}],
    tooltip:{trigger:'axis',axisPointer:{type:'cross'}},axisPointer:{link:[{xAxisIndex:[0,1,2,3]}]},
    xAxis,
    yAxis:[
      {type:'value',scale:true,gridIndex:0,axisLabel:{fontSize:10},splitLine:{lineStyle:{color:'#edf0f4'}}},
      {type:'value',gridIndex:1,axisLabel:{show:false},splitLine:{show:false}},
      {type:'value',gridIndex:2,min:0,max:100,axisLabel:{fontSize:9},splitLine:{lineStyle:{color:'#f0f2f5'}}},
      {type:'value',gridIndex:3,scale:true,axisLabel:{fontSize:9},splitLine:{lineStyle:{color:'#f0f2f5'}}},
    ],
    dataZoom:[{type:'inside',start:oldZoom?.start??defaultStart,end:oldZoom?.end??100,xAxisIndex:[0,1,2,3]}],
    series,
  },updateOpts);
}

async function addStock(btn){
  const sym = $("f_sym").value.trim().toUpperCase();
  if (!sym){ alert("请填写代码"); return; }
  const mkt = $("f_mkt").value || "US";
  const old = btn ? btn.textContent : "保存";
  if (btn){ btn.disabled = true; btn.textContent = "保存中…"; }
  try {
    const r = await fetch("/stock-watchlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "add", symbol: sym, market: mkt }) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    $("f_sym").value = ""; $("f_label").value = ""; marketManuallySelected=false;
    setAddFormOpen(false);
    flash("已添加 ✓", "#1a9d5a");
    invalidateAnalysisSnapshot();
    await loadAll();
  } catch(e){
    alert("添加失败：" + e.message + "\n请确认是通过 http://127.0.0.1:8080/stock 打开本页（不要用 file:// 直接打开文件）。");
  } finally {
    if (btn){ btn.disabled = false; btn.textContent = old; }
  }
}

async function delStock(sym){
  if (!confirm("确定取消追踪 " + sym + "？历史数据保留。")) return;
  try {
    const r = await fetch("/stock-watchlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "remove", symbol: sym }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
    if (selectedSym === sym) {
      if (document.body.classList.contains('reading-instrument')) hideDetailPanel();
      closeDetail();
    }
    // 清理该股票的本地缓存，避免内存随使用时长累积
    for(const key of stockChartCache.keys())if(key.startsWith(sym+'|'))stockChartCache.delete(key);
    delete clientAlertState[sym];
    delete sessionRiskAlertState[sym];
    flash("已取消追踪", "#8a9099");
    invalidateAnalysisSnapshot();
    await loadAll();
  } catch(e){ alert("删除失败：" + e.message); }
}

window.addEventListener("resize", () => { if (chPrice) chPrice.resize(); });

$('stockStudy').addEventListener('toggle', () => {
  if (!$('stockStudy').open || !selectedSym) return;
  const market = wl.find(row => row.symbol === selectedSym)?.market || 'US';
  chPrice?.resize();
  loadStockCharts(selectedSym, lastAna[selectedSym], pos[selectedSym], market, true);
});
DashboardDetailState.bind(document.querySelector('.detail-panel'),'stock-detail');
restoreDetailTab();
restoreSortMode();
// 应用看板设置：默认筛选 + 列显隐
applyDefaultFiltersOnLoad();
// 保存按钮绑定：统一保存设置（含风险配置；通知档位即时保存）
const _settingsSaveBtn = $('settingsSaveBtn');
if (_settingsSaveBtn) _settingsSaveBtn.addEventListener('click', saveSettingsModal);
// 风险配置：恢复默认按钮（独立保存按钮已移除，统一走"保存设置"）
const _riskResetBtn = $('settingsRiskResetBtn');
if (_riskResetBtn) _riskResetBtn.addEventListener('click', resetSettingsRiskConfig);
// Webhook 按钮事件已迁至控制中心（/control.html）
setConnState('wait');
loadAll();
// 分时动态刷新：任一市场开盘 → 高频 5s；全休市 → 暂停行情轮询。
// 市场状态和数据健康也按最近开盘点/最长 30 分钟低成本唤醒，不再固定 30/60 秒请求。
let _loadTimer = null;
let _marketStatusTimer = null;
let _dataHealthTimer = null;
let _marketWasOpen = null;
function closedMarketWakeDelay(){
  const now=Date.now();
  const statuses=Object.values(DashboardMarketStatus.cache()||{});
  const nextOpen=statuses.map(item=>Number(item?.next_open_at)).filter(value=>Number.isFinite(value)&&value>now).sort((a,b)=>a-b)[0];
  return Number.isFinite(nextOpen)?Math.max(5000,Math.min(30*60*1000,nextOpen-now+2000)):30*60*1000;
}
function anyDashboardMarketOpen(){
  return marketState("US").open || marketState("HK").open || marketState("KR").open || marketState("CN").open;
}
async function scheduleMarketStatusLoad(){
  try{await loadMarketStatus();}catch(e){/* load 内部保留上次状态 */}
  const anyOpen=anyDashboardMarketOpen();
  if(_marketWasOpen===false&&anyOpen){
    if(_loadTimer)clearTimeout(_loadTimer);
    try{await loadAll();}catch(e){console.warn('[stock]',e?.message||e);}
    scheduleLoad();
  }
  _marketWasOpen=anyOpen;
  _marketStatusTimer=setTimeout(scheduleMarketStatusLoad,anyOpen?60*1000:closedMarketWakeDelay());
}
async function scheduleDataHealthLoad(){
  try{await loadDataHealth();}catch(e){/* UI 已展示读取失败 */}
  _dataHealthTimer=setTimeout(scheduleDataHealthLoad,anyDashboardMarketOpen()?30*1000:closedMarketWakeDelay());
}
function scheduleLoad() {
  const anyOpen = anyDashboardMarketOpen();
  if (anyOpen) {
    _loadTimer = setTimeout(async () => { try { await loadAll(); } catch (e) { console.warn('[stock]', e?.message||e); } scheduleLoad(); }, 5000);
  } else {
    _loadTimer = setTimeout(scheduleLoad, closedMarketWakeDelay());
  }
}
scheduleMarketStatusLoad();
scheduleDataHealthLoad();
scheduleLoad();
loadAlertSettings();
