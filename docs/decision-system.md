# 决策系统契约

更新：2026-11-25

本文件定义股票监控与机会雷达如何各自形成结论，以及它们之间哪些信息可以交接、哪些绝不能混用。

## 当前低频信号

港美普通股自选的正式入场提示须同时通过大盘状态门、中线平滑趋势与短线回踩择时、常规交易时段、1 分钟内实时报价、当日冻结买区和建议股数检查，且同日最多保留前 1～2 个高把握买点；2 倍杠杆 ETF 保持在 `/tracker` 单独查看。机会雷达在自选外筛选港美普通股新机会并直接给出建议买区、止损保护位与建议股数，记录买入后自动加入自选并归入持仓跟踪。首个 30 天按市场评估提示后可执行收益、日收盘回撤与双基准表现。[验证口径与实测记录](low-frequency-signals-2026-11-23.md)

## 0. 改版前的风险管理定位（2026-10-21）

经过 2026-09-27、2026-10-20、2026-10-21 三轮独立验证，**入场端不具备可报告的正向 alpha**，因此看板定位固定为风险管理与节奏工具，不再以"跑赢随机买入"为设计目标：

| 输出 | 定位 | 证据 |
|---|---|---|
| `REDUCE / CLOSE` | **主结论**：风险与节奏管理（保险型，5 日尺度） | Session 0/2 只读回放（2026-10-22 口径修正）：H20 净预警价值 **-7.71pp**（101 笔，剔除 SQQQ），drawdown_avoided **+9.17pp**（`mean(mfe_pct)`）；λ=1.0 效用 **+1.47pp**（95% CI **[-4.42, +5.97]**，**跨零不显著**）。H5 效用 **+4.43pp**（CI **[3.03, +6.06]**，显著为正）。旧 `-mae` 口径的 +10.71pp（CI [8.30, 13.38]）为**旧口径（已废弃）**，不得再作为保护价值引用。 |
| `OPEN / ADD` | **研究候选提示**，不构成买入理由 | 同日配对超额为负；20 日仅 41.5% 跑赢当日池；同股随机超额区间跨零 |
| `FORMING` | **不可抢跑** | 前瞻收益比随机基线低 0.5~1.9pp（1,069 样本） |
| 三人格技术方向 | 解释性技术状态 | 2026-09-04~10-19 窗口 H5 均值为负，超额亦为负；负值主要来自板块级集中事件 |
| 雷达总分 | 研究排序，不是选股依据 | 横截面 IC 在 purge 与期限匹配后归零；唯一正读数为重叠窗口假象 |
| RSI6 极低 + 布林下轨 | 不是入场信号 | 同股随机择时 5 日净超额 -6.37pp，区间 [-9.51, -3.00] |

> 2026-10-21 Session 2 修正：旧版本引用的“+1.7~+5.5pp / 20 日 apt 率 68.9% / t=1.96”在仓库内找不到可复现来源，已由 Session 0/2 的只读回放替代。风控侧定位为**保险**：不以方向 alpha 验收，改用 `risk_averse_value = net_warning_value + λ × drawdown_avoided`（λ=1.0）。依据见 `docs/session-2-risk-signal-candidates-2026-10-21.md` §9。
>
> **2026-10-22 D2 口径修正**：`drawdown_avoided` 由 `mean(-mae_pct)` 改为 `mean(mfe_pct)`。旧口径实际测的是退出后路径的最大上行偏移，不是多头最大回撤。修正后 H20 λ=1.0 效用 CI 跨零、不再显著；只有 H5 显著为正。旧 +10.71pp / 99.01% 正效用为**旧口径（已废弃）**。依据见 `docs/risk-insurance-kpi-caliber-correction-2026-10-22.md`。

**重新开启入场 alpha 研究的条件**（三条全部满足才立项）：

1. 有**新的信息维度**，不是对现有技术指标调阈值（例如点时财报日历支撑的事件驱动、或真正的外部数据源）；
2. 该信息维度在同股/同日配对下，滚动训练段与独立留出段方向一致，且 1.5 倍成本仍为正；
3. 单票贡献 ≤15%、单状态 ≤80%、单时间块 ≤60%，逐票剔除后仍为正。

在此之前，任何"调 RSI 阈值 / 换均线周期 / 加快确认速度"的尝试都视为重复已被证否的路径，不予立项。

> **2026-11-25 立项验证完成补注**：基于标普 500 与恒指历史成分无幸存者偏差 PIT 库、点时财报 `pit_facts.db` 与南向 CCASS 增减持数据，中线平滑趋势（90 日指数回归斜率×$R^2$ + 6 个月去近 5 日超额）叠加 `SPY`/`02800` 大盘空仓门与 `RSI5` 回踩买区在独立样本外及 1.5 倍费率下通过验证（见 [low-frequency-signals-2026-11-23.md](low-frequency-signals-2026-11-23.md)），形成上方「当前低频信号」契约（`stock-signal-v2026.11.23-low-frequency-v1`）。

## 三层结构

| 层 | 归属 | 输出 | 不做什么 |
|---|---|---|---|
| 人格策略 | `stock_signal_profiles.mjs`、`stock_profile_strategy.mjs` | 敏捷、均衡、稳健各自的技术方向、执行形态、有效期和调仓节奏 | 不把三个人格投票成第四个结论；不复制安全门或动作状态机 |
| 动作仲裁 | `stock_decision_arbiter.mjs` | 每套人格都可经过同一仲裁器生成完整决策；只有当前人格输出正式 `swingDecision` | 不让研究排序分单独决定方向或动作 |
| 保守覆盖 | `low_frequency_signals.mjs`、数据质量、财报、事件、杠杆产品风险 | 对仲裁结果作单向安全降级与同日低频买点配额收敛 | 不升级买入、不自动改参数、不削弱退出 |
| 雷达发现与研究工作流 | `radar_*.mjs`、`radar_trade_plan.mjs`、研究档案库、实验室 `/lab` | 候选优先级、港美普通股直接交易计划（买区/止损位/建议股数）、Shadow/后验结论 | 不让雷达总分或实验结论越权改写 `/stock` 正式动作，也不未经用户确认自动下单 |

股票页同时展示三套完整策略判断，但只有当前生效人格写正式信号、提醒和建议股数。每套人格先生成自己的技术方向与执行形态，再由同一个仲裁器结合持仓事实生成动作。数据、低频状态门、事件和产品风险覆盖层只能单向降级；它们不是第二套技术评分。

## 决策与展示分离（当前 setup-aware plan）

当前信号版本采用“人格指标 → 人格形态/节奏 → 形态锚定价位 → 共享动作仲裁 → 共享安全覆盖”的单向链路，避免多套状态机互相改写：

- **价位计算**：`stock_price_plan.mjs` 是股票页人格价位所有者（港美普通股低频回踩形态同步结合 `low_frequency_signals.mjs` 的平滑龙头冻结买区 `[buyLow, buyHigh]` 与止损保护位；机会雷达自选外候选由 `radar_trade_plan.mjs` 按同源中线平滑龙头规则输出直接交易计划）。趋势回踩锚定人格快线或 `MA50` 支撑缓冲，突破跟随锚定前 20 日高点，超跌修复锚定人格布林下轨；ATR 只作为人格缓冲和风险距离的尺度。形态缺少必需锚点时不生成价位，不再回退到旧的通用 ATR 区间。
- **执行含义**：确认、失效和复核位均冻结于形态锚点及人格参数，不随每次实时报价漂移。只有当前价站上确认位且其他执行条件通过，偏多形态才可升级；持仓跌破失效位仍优先退出。建议股数使用同一 `entryReference - invalidation` 风险距离。
- **决策首屏展示**：`stock_stage_price_plan.mjs` 在动作仲裁与安全覆盖全部完成后，把底层 `zones` 翻译成阶段价位合同 `stagePlan`。前端只读取 `explanation` 与 `stagePlan`，依次展示当前动作、同源解释、阶段价位和三人格比较，不再自行判断哪些价位应当激活。评分、状态变化、短线反转观察与结构证据统一放入“更多研究信息”。
- **结构化点位与人格图表**：`computeStructureLevels` 输出的 pivot / gap / POC / Value Area 只作附近支撑阻力证据；`buildSignalProfileChartStudies` 复用三人格的指标参数，在后端统一生成均线、布林带、RSI、MACD 与成交量序列。前端人格按钮只切换解释视角，不改变正式人格；图中阶段线直接来自所选人格的 `stagePlan`，不得在浏览器重新计算 MA 或价位。

历史 v1.5 的结构化点位融合回测出现止损过紧、趋势行情频繁出局的问题，因此没有恢复这一路径；结构化点位仍只用于展示。该历史结果不能外推成当前版本的收益承诺，详见 `docs/algorithm-validation.md` 的历史记录。

## 当前动作仲裁与研究排序

三套人格是同一决策框架的三组受控参数。当前生效人格默认固定为 `balanced`；`responsive` 的有效期更短、失效更紧且首次试错更小，`confirmed` 等待持续确认并采用更慢的调仓节奏。切换只改变参数集，不复制动作状态机。空仓允许修改偏好；实际首次买入后，`stock_position_profile_bindings` 锁定该持仓的人格和版本，平仓才自动释放。

`signal_scoring.mjs` 只计算研究排序分：

```text
researchScore = max(0, technicalScore) × (0.55 × reliabilityQuality + 0.45 × executionQuality)
```

该分数只决定研究排序，不再映射动作或仓位。`OPEN / ADD / REDUCE` 比例由用户的统一风险设置传入仲裁器，推荐股数只执行该结果，不再另算一套比例。正式结论由 `stock_decision_arbiter.mjs` 同时生成两个正交字段：

| 维度 | 取值 | 含义 |
|---|---|---|
| 机会阶段 `opportunityStage` | `DATA_UNAVAILABLE / NO_SETUP / FORMING / AWAIT_CONFIRMATION / BLOCKED / READY / RISK_OFF` | 标的当前是否具备可研究、可确认或需风险退出的形态；不直接代表已执行交易 |
| 执行动作 `executionAction` | `NONE / OPEN / ADD / HOLD / REDUCE / CLOSE` | 结合当前持仓后，此刻允许执行的仓位动作 |

| 规则 | 机会阶段 | 空仓动作 | 持仓动作 |
|---|---|---|---|
| 当前人格明确偏空 | `RISK_OFF` | `NONE` | `REDUCE` |
| 偏多但形态仍在形成 | `FORMING` | `NONE` | `HOLD` |
| 偏多且等待价格确认 | `AWAIT_CONFIRMATION` | `NONE` | `HOLD` |
| 偏多但被质量、事件或执行风险拦截 | `BLOCKED` | `NONE` | `HOLD` |
| 偏多且执行形态已确认 | `READY` | `OPEN` | `ADD` |
| 跌破失效位 | `RISK_OFF` | `NONE` | `CLOSE 100%` |
| 临界执行风险（55） | `RISK_OFF` | `NONE` | `REDUCE`（按用户减仓设置） |
| 长期下行、反弹至 MA120 附近 | `BLOCKED / RISK_OFF` | `NONE` | `REDUCE` |
| 防追高或盘后风险 | `BLOCKED` | `NONE` | `HOLD` |

市场状态已经进入技术人格的技术证据，不再在研究分中重复加权；对港美普通股，仲裁之后 `low_frequency_signals.mjs` 另按 `SPY` / `02800` 大盘多头状态门、中线平滑龙头与冻结买区执行单向低频入场门控，并在同日超过 2 个买点时只保留排序靠前的高把握买点。数据质量、低频入场门、财报、事件和杠杆产品风险在仲裁后只能把机会阶段或执行动作安全降级，不能升级 `READY/OPEN/ADD`，也不能削弱 `REDUCE/CLOSE`。

每个最终决策同时产出 `supportingReasons / blockingReasons / downgradeReasons / nextUpgradeCondition / invalidationReason`。这些字段只是同一次人格仲裁的解释合同，不是第四套评分或二次裁决器。实验室再按 `profile_version + strategy_version` 冻结动作、仓位、有效期和关键价位，验证完整策略路径，但绝不回写当前动作。

## 决策依据卡片

前端 `app/stock.js` 的 `renderDecisionBasis` 忠实展示唯一正式链路，不重新评分：

| 顺序 | 内容 | 数据来源 |
|---|---|---|
| 1 | 当前人格所处的市场背景 | `signalProfiles.profiles[effectiveProfileId].strategy.regime` |
| 2 | 六项技术证据与人格形态 | 当前人格 profile/strategy |
| 3 | 执行条件与风险检查 | `executionReadiness`、失效位、防追高、扩展时段及保守覆盖层 |
| 4 | 最终机会阶段和执行动作 | `swingDecision` |

回测可靠度、研究排序和漂移不随 `/stock-analysis` 返回，也不在股票决策卡展示；它们只在实验室按需计算。底部旧“决策依据明细”“相对参考”和第二套评分结论均已删除。

## 分组事件覆盖

### 配置与输入

- 用户在股票详情设置 `stock_watchlist.group_key`。分组按市场隔离；没有分组即为未覆盖，不能默认同业关系。
- 默认只给既有 US 半导体自选股 `MU/SNDK/MRVL/AMAT/INTC/LITE` 填入 `semiconductor`。其他标的必须由用户确认后设置。
- 数据源是已归档新闻对应的 `llm_news_interpretations`，读取窗口为近 7 天。点击“补充分组新闻解读”只会对本组已有归档新闻提交有界后台任务（最多 12 篇），不抓取市场全量新闻。
- LLM 必须给出 `risk_scope`（`issuer/industry/supply_chain/macro/none`）和 `risk_topics`。模型失败、旧缓存、未归档新闻或未设置组都会明确显示为待覆盖。
- 跨市场关联：LLM 解读时输出 `cross_market_peers`（格式 `SYMBOL.MARKET`），`grouping.mjs` 据此追加跨市场同业新闻，无需手动维护关联表。

### 传播判定与阈值

本标的新闻可进入风险层；同行新闻只有 `risk_scope` 为 `industry`、`supply_chain` 或 `macro` 才能传导。每条新闻还须同时满足：

- `sentiment <= -0.35`
- `relevance >= 0.55`
- `confidence >= 0.60`

近 48 小时内，影响等级为高、情绪不高于 `-0.65` 或范围为 `macro` 的合格事件定义为 `high`；其余合格事件为 `elevated`；有足够覆盖但没有合格事件才是 `normal`。

### 动作契约

| 风险等级 | `READY + OPEN/ADD` | `HOLD/REDUCE/CLOSE` | 技术评分 |
|---|---|---|---|
| `high` | 在风险雷达与风险卡显著标注，提示用户延后新增仓；不自动升级机会阶段 | 保持原动作，尤其不得弱化 `REDUCE/CLOSE` | 不变 |
| `elevated` | 仅提示人工复核 | 不变 | 不变 |
| `normal` | 不额外处理 | 不变 | 不变 |
| `unavailable` | 显示待覆盖，不借数据缺失阻断或放行 | 不变 | 不变 |

因此，“待覆盖”不代表没有风险；“高风险”也不代表自动卖出。最终仍由用户结合持仓和执行纪律处理。

## Radar V2 与股票决策

Radar V2 的候选综合分和档案用于跨股票研究优先级；Radar V1 的手工主动研究池、`radar_research_items` 和 `/radar/score-validation` 已退役。V2 页面读取已落盘的事件、趋势、基本面事实及档案，打开详情不会补抓全市场数据或调用 LLM；只有明确的公司简介生成操作才会触发 LLM。

针对自选外港美普通股候选，`radar_trade_plan.mjs` 直接计算建议买区 `[buyLow, buyHigh]`、止损保护位、复核位、建议股数与当前实时报价可执行状态；用户在雷达详情页确认提交 `POST /radar/execute-buy` 后，系统原子完成加入 `stock_watchlist`、同步日 K 线、写入 `stock_trade_events` 买入事件并锁定持仓防守止损位，后续纳入股票监控持续跟踪（`C8`）。雷达综合分、历史重放、影子 outcome 和任何未来 feedback 仍不得直接把股票页已有标的升级为 `READY + OPEN/ADD`，也不得降低 `REDUCE/CLOSE` 的优先级。

## 冻结快照与当前信号

股票详情的“最近收盘决策快照”来自 `stock_signal_log` / 信号生命周期记录。它是当日收盘时冻结的动作、价位、有效期及后续收盘跟进表现，用于审计，不会回写当前信号。

当前决策则显示数据质量、信号时效、低频冻结买区、财报门和分组事件门。两者必须并列而不能混为一条“现在应该买卖”的结论。

## 接口与验收

```text
GET  /stock/low-frequency-review
GET  /radar/trade-plan?market=US&symbol=DLTR
POST /radar/execute-buy
GET  /news/group-risk?symbol=MU&market=US
POST /stock/group-news/refresh
POST /stock-watchlist {"action":"set-group","symbol":"MU","groupKey":"semiconductor"}
GET  /stock/signal-lifecycle?symbol=MU&limit=1
```

`scripts/decision-risk-contract-check.mjs` 已进入 `npm run check` 主链，持续验证行业风险契约。上线 smoke test 仍应确认：服务健康；有分组的标的能返回 `high/elevated/normal/unavailable` 中之一；没有分组明确返回 `unavailable/not_configured`；高风险样例不会产生新增仓且退出信号不被改变。
