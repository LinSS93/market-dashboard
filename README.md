# Market Dashboard

Market Dashboard 是一个本地运行的市场研究看板，把港美股自选、持仓、2 倍杠杆 ETF、机会雷达和市场环境放在同一工作台。行情分析与研究记录保存在本机 SQLite，交易在你自己的券商完成。

## 2026-12-03 更新

- **全站 UI 与设计系统统一**：由 `app/workspace-theme.css` 与自动守卫脚本统一全站视觉令牌、毛玻璃顶栏、控件尺寸、表格/标签基类与页面标题格式，并新增品牌图标（`app/assets/favicon.svg`）。
- **机会雷达与 Quant 多因子桥接**：新增 `src/quant_mf_bridge.mjs` 与 `src/quant_scheduler.mjs`，接入 Quant 多因子评分与筛选结果，并与雷达候选详情及建议买区、止损位、建议股数联动。
- **杠杆 ETF 官方 NAV 校准**：接入港交所官方收盘 NAV 口径，支持折溢价校准与日度残差对比。
- **MCP 只读接口增强**：`src/mcp_server.mjs` 新增 `rsi6_state`、`rsi6_events`、`rsi6_symbol_detail` 只读工具，支持直接查询 RSI6 超卖扫描与单股状态。
- **架构精简与审计修复**：下线已退役的 `/lab` 实验室与 LLM 旁路模块，修复审计问题并完善架构边界检查。

## 快速开始

安装 [.nvmrc](.nvmrc) 指定的 Node.js 版本，在源码目录运行。

```sh
npm ci
npm start
```

打开 <http://127.0.0.1:8080>。Windows 上也可以在源码目录双击 `Start-Market-Dashboard.cmd`。首次启动会创建本地数据库，定时采集和告警后台任务默认关闭。数据源与运行参数见[本地配置说明](docs/open-source-setup.md)。

在全新测试目录中可用虚构雷达样本体验候选和档案页面，步骤见[使用说明](docs/user-guide.md)。

后端源码在 `src/`，页面资源在 `app/`，RSI6 扫描器在 `rsi6/`，启动和维护脚本在 `scripts/`。运行数据仍保存在项目根目录的 `data/`。

## 看板

| 页面 | 用途 |
| --- | --- |
| 市场工作台 `/` | 全球指数、市场概览和自选涨跌分布 |
| 股票监控 `/stock` | 自选与持仓、日 K 决策、成交登记与信号复盘 |
| 杠杆 ETF 追踪 `/tracker` | 2 倍杠杆 ETF 的正股方向、溢折价、NAV 与执行风险 |
| RSI6 `/assets/rsi6.html` | 港美股超卖筛选与事件记录 |
| 机会雷达 `/radar` | 自选外机会、研究档案、交易计划与发现复盘 |
| 宏观 `/macro` | 期权压力、市场广度、信用资金与三地波幅 |
| 控制中心 `/control` | 通知、调度、数据源状态和审计 |

## 演示截图

截图来自本次更新的本地页面，标的、报价和持仓均为虚构演示数据。

### 市场工作台

![市场工作台，虚构演示数据](docs/images/home-local-first.png)

### 股票监控

![股票监控详情，虚构演示数据](docs/images/stock-monitoring.png)

[查看 30 天复盘截图](docs/images/stock-review.png)

### 杠杆 ETF 追踪

![杠杆 ETF 追踪，虚构演示数据](docs/images/leveraged-etf-tracking.png)

### 机会雷达

![雷达交易计划与成交登记，虚构演示数据](docs/images/radar-candidate-pool.png)

[查看研究档案截图](docs/images/radar-archive.png)

## 文档

- [使用说明](docs/user-guide.md)
- [本地配置和数据源](docs/open-source-setup.md)
- [决策系统与风险边界](docs/decision-system.md)
- [架构边界](docs/architecture-boundaries.md)
- [常见问题](docs/faq.md)
- [MIT 许可证](LICENSE)
