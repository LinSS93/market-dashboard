# 架构边界与清理清单

运行边界按第 3.7 节及后续记录维护，较早的分批清理记录保留决策历史。现行前端导航、列表和响应式详情见[布局架构](architecture.md#布局架构)。生产环境静态文件版本和浏览器实测见[2026-11-21 验收记录](workspace-glass-2026-11-21.md)。

本文件是功能归属的唯一清单。新代码必须先归入下列三类之一；没有归属的 UI、路由或算法不得进入正式页面。

## 1. 三类运行边界

| 类别 | 可以做什么 | 当前归属 | 不可以做什么 |
|---|---|---|---|
| 正式（production） | 输出看板的正式信号、低频买区与配额闸门、雷达直接交易计划与持仓归入、风险闸门、持仓事件、提醒与可审计配置（含通知文案模板） | `stock_engine.mjs`、`low_frequency_signals.mjs`、`low_frequency_review.mjs`、`tracker_signal.mjs`、`tracker_engine.mjs`、`radar_*.mjs`、`radar_trade_plan.mjs` 与 `app/control.*` | 读取尚未晋升的实验结论来放宽买入、自动修改评分权重 |
| Shadow / 研究（research） | 盘后冻结情景、历史重放、采集健康、信号漂移及独立盘中均值回归观察 | `/stock/scenario-research/*`、`stock_backtest.mjs` 的历史重放、`stock_mean_reversion_*.mjs` | 写正式风险配置、下单、把机会阶段升级为 `READY` 或生成 `OPEN/ADD`、自动写入 production profile、自动调节 Radar V2 反馈参数 |
| 兼容（compatibility） | 读取历史记录、迁移旧设置或让已打开的旧页面平滑过渡 | `risk_budget` 旧数据库键读取迁移、历史雷达文本翻译 | 新 UI 或新功能继续依赖它；兼容层不得成为第二个业务实现 |

## 1.1 决策覆盖层

- `grouping.mjs` 属于正式层，但它是**保守覆盖层**而非第二套评分模型：只读取已落盘的 LLM 新闻语义，不调用模型、不抓全市场新闻、不修改技术分数。
- 只有用户显式设置的 `stock_watchlist.group_key` 才允许同行新闻参与；同行事件必须由 LLM 标为 `industry`、`supply_chain` 或 `macro`，不能因同一行业、相似标题或价格同步而推断传导。
- 高分组风险只在风险雷达与风险卡显著标注，提示用户延后新的 `OPEN/ADD`；不得升级入场、修改雷达排名、削弱 `REDUCE/CLOSE`，也不得在缺少 LLM 覆盖时宣称风险正常。
- 机会雷达 `radar_trade_plan.mjs` 与 `POST /radar/execute-buy` 属于用户确认后的自选与持仓建档工作流，不将雷达综合分反向注入股票技术评分。股票正式信号仍完全由生产链独立计算。

## 2. 研究结论的回归路径

- 股票 ATR / 长期趋势敏感性：已于 2026-07-25 全部删除（详见 3.2 节）。今后参数调优与回测在 trae 中探索，不再在系统中堆叠实验模块。
- 信号漂移与盘中规则审计：只在实验室以冻结样本评估展示；不进入当前分析或正式动作链。
- 雷达候选研究、财务、证据和 outcome：仅由 Radar V2 档案库承载；它们不等同于交易动作。
- Radar V2 反馈只作用于其研究排序，不能越过股票正式信号门控。
- RSI6 均值回归观察拥有独立的 `stock_mean_reversion_*` 表族与稳定 observation schema；它只记录盘中候选、确认、到期和后续表现，不写 `stock_signal_log`、正式漂移报告或仓位状态。股票详情页可以展示当前候选，但必须明确标为“影子研究”，不得伪装为新的正式动作档位。
- `stock_feature_snapshot_*` 是跨引擎版本的输入事实与 policy 评估层：`live_completed_daily` 和 `historical_daily_proxy` 必须保留不同来源；其结果可用于研究新规则，但不得写回正式可靠度、正式漂移或正式动作。任何新策略都应先以新的 policy id/version 写入该层，而不是删除旧引擎数据。

## 2.1 主动研究池（已于 2026-08-10 随 Radar V1 退役）

- 原 Radar V1 的 `radar_research_items.origin=manual` 手工主动研究池及 `opportunity_candidates` 运行路径已随 3.5 节清理删除，数据库遗留表仅保留历史归档。
- 现行工作流中，机会雷达 `/radar` 只展示 Radar V2 候选池与研究档案库；针对自选外港美普通股候选，由 `radar_trade_plan.mjs` 计算建议买区、止损位与建议股数，用户确认执行 `POST /radar/execute-buy` 后直接加入 `stock_watchlist` 并写入 `stock_trade_events` 归入持仓跟踪。

## 3. 2026-07-22 已完成的清理

- 删除实验室旧版风险预算表单及其 `loadRiskBudget` / `saveRiskBudget` 逻辑。
- 删除仅供该表单使用的 `/stock/risk-budget` 读写接口；实时风险配置保留 `/stock/risk-config`（自 2026-07-25 起从控制中心迁入 `/stock` 看板设置模态框，由 `app/stock.js` 的 `loadSettingsRiskConfig` / `renderSettingsRiskConfig` 承载）。
- 实验室的规范页面路径为 `/lab`，由 `app/scenario-research.*` 承载；旧页面入口 `/scenario-research` 仅重定向到 `/lab`。`/lab/*` API 兼容别名仍保持删除，且当前 `/research/*` 下不再暴露任何参数敏感性实验接口。
- 实验室作为独立只读页面呈现线上影子账本；它不承载正式配置。

## 3.1 2026-07-25 已完成的清理（第一批）

- **删除盘中影子确认、分钟数据覆盖、ATR 系数调参、算法验证（V1 vs V2）四个研究模块**：盘中影子确认长期停留在“中性等待”、分钟数据覆盖只是数据采集状态、ATR 调参所有分组均“不显著”、算法验证 V1/V2 切换场景已不存在，均无前瞻价值。删除范围包括：
  - 后端：`stock_engine.mjs` 中 `/stock/minute-coverage`、`/stock/intraday-confirmation`、`/stock/intraday-model-audit`、`/stock/entry-execution-audit`、`/research/atr-sensitivity` 路由；`stock_backtest.mjs` 中 `buildAtrSensitivityReport` / `evaluateAtrExperiment`；`stock_kline.mjs` 中 `minuteCoverage`。
  - 前端：`app/lab.html` 中对应 DOM；`app/lab.js` 中 `renderShadow` / `renderMinute` / `renderAtrSensitivity` / `renderAlgoAudit` / `appendMarketStateCalibration` 及相关 fetch；`app/stock.js` 与 `app/radar.js` 中 `renderExperimentSummary` 的 ATR 行移除。
  - 校验：`scripts/health-check.mjs` 删除 minute-coverage / intraday-confirmation 断言；`scripts/architecture-boundary-check.mjs` 改为断言这些路由/引用不存在。
  - 保留：`stock_minute_bars` 表与 `/stock/minute-bars` 路由（运维排查用）；`/stock/minute-bars` 仍可用于历史复盘。
- 研究控制台精简为 3 个模块：机会雷达 Shadow 实验中心、信号效果与漂移、长期趋势参数敏感性实验。

## 3.2 2026-07-25 已完成的清理（第二批）

- **删除长期趋势参数敏感性实验模块**：调参与回测工作完全迁移至 trae 中进行，不在系统中堆叠实验代码。删除范围包括：
  - 后端：`stock_engine.mjs` 中 `/research/long-term-sensitivity` 与 `/stock/experiment-summary` 路由；`stock_backtest.mjs` 中 `buildLongTermSensitivityReport` / `evaluateLongTermExperiment` / `buildLabExperimentSummary` / `experimentResult`，以及随之变成死代码的 `stdArr` / `tTestPValue` / `normalCdf` import。
  - 前端：`app/lab.html` 中“按股票下钻”和“长期趋势参数敏感性实验”两个 section；`app/lab.js` 重写为只剩 Shadow + 漂移两个模块；`app/stock.js` 中 `experimentStatusLabel` / `renderExperimentSummary` / `loadExperimentSummary` / `stockExperimentCache` / `stockExperimentRequestId`；`app/radar.js` 中 `loadRadarExperimentSummary` / `radarExperimentPayloads` / `radarExperimentSlot`；`app/stock.html` 中 `d_experiment_summary`；`app/stock.css` 中 `.experiment-summary` 样式块。
  - 校验：删除 `scripts/lab-experiment-check.mjs`；从 `package.json` 的 `npm run check` 中移除该脚本；`scripts/architecture-boundary-check.mjs` 改为断言 `/research/long-term-sensitivity` 与 `/stock/experiment-summary` 路由不存在。
- 研究控制台最终精简为 2 个模块：机会雷达 Shadow 实验中心、信号效果与漂移。

- **风险配置迁移**：将风险配置模块从控制中心 `app/control.*` 完整迁移至股票看板设置 `app/stock.*`，包括 UI、事件绑定及后端逻辑。账户金额基准货币明确为人民币（CNY），通过新浪外汇 API（`fx_susdcny/fx_susdhkd/fx_susdkrw`，5 分钟 TTL 缓存）实时转换为各市场本币（USD/HKD/KRW）。汇率模块封装于 `fx_rate.mjs`，提供 `refreshFxRates()` 与 `getFxStatus()`，由 `server.mjs` 启动时调用并暴露 `/stock/fx-status` 端点。
- **控制中心清理**：删除控制中心的财报日历风控面板及后端 POST 接口，保留默认策略；删除详情页分组事件中的"调整分组"按钮，标题栏分组标为唯一入口。
- **历史决策与展示分离**：v1.4 曾采用“通用 ATR 价位、结构点位仅展示”的混合模式；v1.5 的结构点位融合因止损过紧而回滚。自 2026-08-31 起，当前运行时删除 `computeSwingZones`，改由 `stock_price_plan.mjs` 使用人格形态锚点生成确认、失效与复核位；缺少锚点时不产生价位，旧 ATR 公式不得作为兜底。动作仲裁与安全覆盖完成后，`stock_stage_price_plan.mjs` 再按 `NO_SETUP / FORMING / AWAIT_CONFIRMATION / BLOCKED / READY / RISK_OFF` 生成唯一的展示合同：等待阶段只能给观察参考，受阻阶段价位必须标为未激活，空仓风险回避不得泄露看多入场价。前端不再读取原始 `zones` 推导含义。`computeStructureLevels` 仍仅用于证据展示。
> 算法补注（2026-09-06 历史基线）：当时引擎为 `stock-signal-v2026.09.08-position-protection-v1`。三人格各自先产出方向、时机与风险三项判断，再由唯一动作仲裁器生成机会阶段与执行动作；RSI、布林位置和单日涨幅只描述时机，不再反向改写趋势方向。当前正式人格默认仍为均衡，通过 `effectiveProfileId` 保留未来切换入口。运行时不读取顶层 `score / signal / tradePlan`，旧动作日志不导入当前实验账本。历史数据库记录保留以便审计，但不参与当前信号、实验室汇总或执行判断。线上结果账本与当前人格回测统一遵循 `next-session-open-v1`。

> 低频信号与雷达直达补注（2026-11-25 现行生产契约）：当前引擎为 `stock-signal-v2026.11.23-low-frequency-v1`。港美普通股在人格仲裁后经 `low_frequency_signals.mjs` 执行大盘多头状态门（`SPY` / `02800`）、中线平滑龙头与 `RSI5` 回踩冻结买区校验，同日最多保留前 2 个高把握买点，2 倍杠杆 ETF 保持在 `/tracker` 单独看；`low_frequency_review.mjs` 维护 30 天双基准观察账本（`lf_*` 表族）；`radar_trade_plan.mjs` 与 `POST /radar/execute-buy` 为自选外港美普通股提供直接交易计划与原子买入归入，不改变既有防守退出与实验室隔离边界。

> 图表补注（2026-09-02）：股票详情的“人格解释图”由后端 `buildSignalProfileChartStudies` 按人格定义生成至少 320 根日线的均线、布林带、RSI、MACD 与成交量序列。浏览器只渲染结果；切换敏捷、均衡或稳健仅改变图表解释视角，不切换正式决策人格，也不得维护第二套指标参数。

> 持仓与账本补注（2026-09-08）：当前引擎新增持仓防守保护，使用独立引擎版本隔离此前正式结果。有效持仓的失效位保存在 `stock_position_profile_bindings.invalidation_price`，仅允许同一正式人格收紧；形态消失、加仓或进程重启不能降低/清空已有防守位。实际平仓结束绑定，作废平仓恢复原防守位，新的独立持仓重新建立。旧持仓没有保存过的原始失效价无法凭空恢复，从首次有效分析建立保护。历史研究继续使用自身的冻结输入，不能读取今天的持仓保护。

> 交易写入与日历补注（2026-09-08）：手工录入、CSV 导入和作废都必须在事务中验证完整时间顺序的长仓余额，超额卖出不能用截零处理。已有异常账本保持原事件不动，股票与 ETF 读取均标为待核对，并停止依赖错误仓位的正式动作；持仓数量与成本返回 null。交易日历未核验的年份统一返回 `calendar_unverified`，不能宣称开盘或生成正式日样本。跨年前应依据交易所公告更新 `market_calendar.mjs` 的核验年份、节假日和提前收市表，未发布的日历不猜测。

> 运行与展示补注（2026-09-05）：股票行情轮询和全量信号重算都由市场状态驱动。任一市场开盘时，行情按 5 秒轮询、正式信号最多每 60 秒重算一次；全部休市时停止行情请求和信号重算，只在最近市场开盘时或最多 30 分钟后做一次安全唤醒，并在市场刚收盘时完成最后一次重算。设置、持仓与股票池变更通过显式事件触发重算，不依赖休市轮询兜底。最终展示状态只允许由 `stock_decision_presentation.mjs` 统一生成；前端不得再次根据 `opportunityStage` 或 `executionAction` 推导标签、颜色或新增“信号暂停”等别名。

## 3.3 2026-07-25 已完成的清理（第三批）

- **看板设置剥离通知总控**：从 `app/stock.html` `#settingsModal` 通知设置 sec 移除浏览器/飞书开关、Webhook URL、通知文案 textarea（这些是全局总控，归控制中心）。看板设置仅保留股票档位 `stockTiers`（股票专用）+ 风险配置 + "前往控制中心"跳转按钮。消除"两个 UI 写同一事实源"的冲突——通知开关与文案是全局总控，不应在股票专用设置中重复。
- **控制中心新增通知文案模板**：`app/control.html` 通知总控 sec 新增 stock + etf 两个 textarea + 保存文案按钮，对应 `/stock/alert-template` 接口（保留路由，控制中心使用）。看板设置不再暴露文案配置。
- **控制中心删除真实执行账本**：删除 `app/control.html` 的真实执行账本 section。后端同步删除 `GET/POST /signal-journal` 路由、`/control/status` 中的 `signalJournal` 字段、`stock_audit.mjs` 中的 5 个账本函数（`ensureSignalExecutionJournal` / `buildJournalTradeEvent` / `getSignalExecutionJournal` / `updateSignalExecutionJournal` / `journalOutcomes`），并清理 `server.mjs` / `stock_engine.mjs` / `tracker_engine.mjs` 中的相关 import。删除 `scripts/execution-journal-check.mjs` 测试脚本。
- **保留项**：`signal_execution_journal` 表的 `CREATE TABLE` / `INDEX` / `ALTER` 语句保留（历史数据）；`/stock/alert-template` 路由保留（控制中心使用）；`/stock/risk-config` 路由保留（看板设置使用）。持仓事件由股票详情页"操作事件"直接录入（`POST /stock/trade-events`），不再经过账本转写。

## 3.4 2026-07-29 已完成的清理（第四批：UI 布局重构）

- **共享布局类抽取**：`.split-layout / .split-list / .split-detail` 共享布局类定义在 `app/shared.css`，stock / tracker 看板同构套用。PC 端双区独立滚动（列表和详情各自 `overflow-y: auto`），手机端 master-detail 切换（列表全屏，点击后详情滑入全屏）。radar 看板对齐 760px 断点。
- **布局规则归属约定**：
  - `app/shared.css`：跨看板共享的布局类（`.split-layout` / `.split-list` / `.split-detail` / `.back-btn` / `.global-index-bar`）、响应式断点规则（`@media (max-width:760px)` master-detail 切换）
  - `app/workspace-theme.css`：各看板专属的 `workspace-app` 作用域样式（`.stock-workspace` / `.tracker-workspace` / `.radar-workspace`）、列表表格 grid 模板（`@media (max-width:900px)` 和 `@media (max-width:760px)` 的列宽/列隐藏规则）、决策卡/swing-grid 等组件样式
  - `app/stock.css` / `app/tracker.css` / `app/radar.css`：各看板页面专属的组件样式，**不再定义布局规则**（布局规则由 shared.css 的 `.split-*` 类接管）
- **废弃的旧布局规则**（已删除）：`@media (max-width:1200px) { flex-direction:column }` 上下堆叠、`@media (max-width:760px) { list 45vh + detail 55vh sticky }` 分屏。新代码**不要**在 stock.css / tracker.css / workspace-theme.css 中重复定义 `.detail-panel` / `.list-panel` 的 `position` / `max-height` / `overflow`。
- **手机端列表表格列宽**：`@media (max-width:760px)` 断点为 `.stock-grid-table` / `.tracker-grid-table` 重写 grid 模板，隐藏拖拽手柄（触屏不需要拖拽排序）。规则在 `workspace-theme.css` 的各 workspace 作用域内。

## 3.5 2026-08-10 已完成的清理（Radar V1 全面退役）

- 删除 V1 运行模块、旧路由依赖、旧回测/运维脚本及其 `npm` 入口。
- V2 已迁出共享事件分类规则，财务页面只读 `radar_v2_financial_facts`；页面加载不再借用旧抓取器。
- 历史数据库表不做物理删除：仅允许一次性导入到 V2 事实表，以保留审计与可恢复性；在线服务不会读取或写入它们。
- `scripts/architecture-boundary-check.mjs` 会断言 V1 源文件不存在且 `server.mjs` 没有 V1 import。

## 3.6 2026-08-09 已完成的清理（第六批：旧实验控制台退役 + V2 三市场通道统一 + 候选池重设计；实验室路由结论已被 3.7 取代）

- **旧实验控制台退役（历史记录）**：当日删除的是 `app/lab.html` / `app/lab.js` 及其参数敏感性、旧反馈面板，并一度让 `/lab` 转向控制中心。这个路由结论已在 2026-08-10 被第 3.7 节替代：当前 `/lab` 是 `app/scenario-research.*` 的只读实验室入口，导航恢复为五项；不得再把本条当作当前实现说明。
- **v2 三市场通道能力与生产范围**：趋势 producer 的代码能力已扩展至 US/HK/CN，且生产环境通过显式运行配置启用三市场趋势 Shadow；事件通道覆盖三市场。基本面 producer 的代码可处理三市场，但 HK 现有披露缺少可靠的可得时间，故生产环境只启用 US/CN 基本面，HK 基本面必须保持关闭直至时间字段可验证。不得将“代码支持”或单市场 Shadow 误称为三市场三通道已完成验证。
- **v2 候选池重设计（分数截断模型）**：候选池按“分数截断 + 经验证的困境反转”展示。服务端 `radar_query_api.mjs` 使用 `POOL_SCORE_THRESHOLD = 60`：仅展示综合评分 ≥ 60 的非风险标的；`risk_review` 仅在同时存在仍有效的正向证据时进入候选池，最多 10 条，且与高分集合互斥。无评分标的（unscored/audit_pending）不进候选池，留在档案库供回溯。
- **v2 分桶重命名（简洁功能型）**：

  | 内部 key | 旧名称 | 新名称 | 判定 |
  |---|---|---|---|
  | risk_review | 风险待核验 | 困境反转 | 有负面非趋势信号 + 同时有正向证据 |
  | cross_confirm | 已覆盖评分的多通道研究 | 高置信机会 | hasCurrentScore=true AND freshPositiveChannelCount>=2 AND compositeScore>=70 |
  | new_signal | 新信号，待评分 | 待确认信号 | hasCurrentScore=true AND (channelCount=1 OR compositeScore<70) |
  | audit_pending | 待资产审计 | 待审计 | hasCurrentScore=false AND audit_category='common_stock_provisional' |
  | unscored | 待评分研究 | 无评分 | hasCurrentScore=false AND audit_category='common_stock' |

- **困境反转组筛选收紧**：原 risk_review 始终进候选池（94 个标的），其中绝大多数是单纯 PROFIT WARNING / 现金流恶化，无抄底价值。改为只有“负面非趋势信号 + 仍有效的正向证据”并存的标的才进候选池困境反转组（约 5-7 个），且不得因高分绕过此限制。单纯风险标的留在档案库，不干扰机会候选池。
- **历史候选池分组**：当时按组使用彩色色带。现行雷达按已载入候选提供分类筛选，记录共用一个列表，详情以文字说明入池依据。当前规则见[前端布局架构](architecture.md#布局架构)。
- **v2 US 新浪资讯隔离**：US sina_7x24 资讯不再产生 ticker 级 event_facts/dossiers，但保留原始 `news_articles`。错误关联的 event_facts/dossiers 标记为 retracted/archived 并保留审计记录（`radar_v2_event_fact_retractions` / `radar_v2_dossier_retractions`），禁止物理删除。StockTitan 纳入 V2 event-fact producer 查询作为 US 市场可靠 ticker 信息补位源。CN/HK sina_7x24 不受影响。黑名单方案（`BAD_SINA_US_TAGS`）被认定为治标不治本，本质是 NLP 规则不够精细导致翻译匹配错误（如 "Deluxe → 豪华" 错关联 DLX）。
- **V2 事件类型体系统一**：统一使用小写下划线命名事件类型（如 `earnings_announcement`、`major_transaction`），废弃旧大写体系（如 `ROUTINE_DISCLOSURE`）。`event_triage_rules.mjs` 按源分组规则并对齐中英文源，正则使用前缀 `\b` 实现词干匹配（如 `acqui` 匹配 acquire/acquisition）。`EXCLUDE_PATTERNS` 过滤板块异动、会议通知、ETF 上市等噪音；未知历史类型标为 `legacy_unclassified`，不作为可交易事件。

## 3.7 2026-08-10：实验室重新作为只读影子账本入口

- 2026-08-09 删除的是旧 `app/lab.html` / `app/lab.js` 研究控制台及其参数敏感性、反馈等过时模块，不是“实验室”这个名称本身。
- 新 `/lab` 由 `app/scenario-research.html` / `app/scenario-research.js` 承载，范围只限盘后冻结的情景样本、采集健康、信号效果与漂移以及历史基线；它不读取或写入正式风险配置，不改变 `swingDecision`、正式动作、仓位、提醒或下单。
- 信号漂移的正式基线只接受当前引擎的 `live_frozen` 样本。冷启动的 `warming_up` 与不可变 early-live `provisional_drift` 仅供人工观察；历史重放必须单列为研究参考，三者均不得触发自动调权或改变正式动作。
- 控制中心是设置页，不呈现实验室采集健康或模型效果/漂移，也不在 `/control/status` 返回实验室或漂移状态；采集异常与模型评估只在实验室内审计。页面按“通知与推送 → 接入与维护 → 按需展开的运行与审计”组织，避免把实验室与日常设置混在同一层级。
- `/scenario-research` 仅保留为旧技术入口到 `/lab` 的重定向；`/lab/*` API 仍不存在，避免复活旧研究控制台的接口边界。实验室读取的当前命名空间是 `/stock/scenario-research/status|observations|coverage|dashboard|summary`，而不是 `/research/*` 或旧 `/lab/*`；任何手工补结算操作也只能补充影子样本，不能写正式动作。

## 3.8 杠杆 ETF 追踪的产品与样本边界

- `tracker_pairs` 的产品身份（发行方、跟踪标的、每日复位、核验来源）只可来自 `tracker_product_registry.mjs` 中的发行方/交易所产品资料，**不得**由 ETF 名称、用户手填资料或杠杆倍率推断。系统按 ETF 代码、市场和正股一致性自动核验；未收录或信息冲突的配对保持 `provisional`，只作研究观察。反向或非正倍率产品在当前版本一律 `blocked`，不能借用正向产品的方向、止损或阈值规则。
- 杠杆 ETF 的方向只继承对应正股当前生效人格的正式 `opportunityStage / executionAction`。折价不能单独制造买点，一般溢价也不能把正股看多直接翻成清仓；ETF 层只允许依据产品身份、NAV 日期与质量、流动性、溢折价、杠杆回撤、跨市场错位和财报窗口维持或降低动作，明确的杠杆风险退出除外。
- `tracker_intraday_history` 只保存盘中观察曲线；`tracker_premium_daily.finalized_at IS NOT NULL` 才是收盘封口的独立交易日样本。动态溢价带、分位展示和 NAV 次日收敛只读取后者，历史盘中每分钟审计记录不得被当作独立日样本。
- 收盘日样本不足 60 个交易日时，动态溢价带不得激活，ETF 执行层退回保守固定阈值；样本不足本身不再否决正股已经形成的正式入场动作。产品待核验、市场已收盘与关键数据缺失仍是独立安全边界，“有计算结果”不等于“此刻可执行”。
- 已持仓的 `TRIM` / `EXIT` 风险结论不因产品待核验或收盘样本不足而被静默吞掉；在 ETF 非正常交易时段必须明确标记为“风险动作待开盘”，不得伪装为可立即成交。
- `tracker_signal_audit.final_signal` 记录经过数据门、市场时段与 ETF 风险覆盖后的最终执行动作；30 分钟反向冷却只读取 ETF 正常交易时段的这类最终动作，盘后研究状态和中间溢价信号不得参与冷却。
- `tracker_history.json` 仅作为一次性迁移源保留，不再被运行期写入；迁移后的 SQLite 历史按 14 天留存。删除该 JSON 文件前须确认 `app_meta.tracker_history_json_migrated_v2` 已存在且 SQLite 记录可读取。

## 3.9 股票监控同股时机评估边界

- `stock_watchlist_membership_events` 和 `stock_entry_observations` 只追加点时研究证据，不改变自选股展示顺序、人格、`swingDecision` 或正式信号日志。移除自选股保留其日 K 与已冻结价格证据，以便固定期限结算。
- `stock_entry_alpha.mjs`、统计模块和 `scripts/audit-stock-entry-alpha.mjs` 是离线只读研究链，既不向股票监控提供交易动作，也不读取雷达评分。CLI 需显式完整身份与冻结协议；绝对收益旧脚本不构成同股超额证据。
- 采集可用 `STOCK_ENTRY_ALPHA_CAPTURE_ENABLED=0` 停用；停用后保留追加表与原始信号、成交记录，缺口在报告中标明。本轮没有新增 HTTP 路由或自动调权。

## 4. 删除准入规则

删除任何模块前，必须同时满足：

1. 静态无 import、无路由、无页面引用；
2. 运行期无访问或已存在明确替代；
3. 不读取历史 SQLite/JSON 数据，也不是迁移或兼容路径；
4. 删除后通过 `npm run check` 和服务健康检查。

不满足上述规则的内容应先标记为兼容或 Shadow，而不是直接删除。尤其不得删除冻结信号 outcome、策略回放、雷达回测报告、历史文本翻译和用户成交审计。
