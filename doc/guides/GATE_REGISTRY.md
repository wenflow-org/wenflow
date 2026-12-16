# 门禁登记表（Gate Registry）

> 类型：活规范（门禁登记、状态与执行强度、新增门禁流程与反模式）｜索引见 [doc/README.md](../README.md)。
> 摘要：每条门禁替哪个决定站岗、状态与执行强度、现行门禁清单与新增门禁的三步流程。

> 目的：每条门禁都必须说清**它在替哪个决定站岗**。没有登记的门禁不进 CI。
> 规则未定时，门禁只能警告；把"未定的偏好"写成阻断，等于让工具替人拍板。

## 1. 状态与执行强度

| 状态 | 含义 | PR | 合并到 develop / main |
|---|---|---|---|
| `settled` | 决策已冻结，规则表达的是不变量 | 阻断 | 阻断 |
| `provisional` | 方向已定、细节仍在调整（阈值 / 阶梯 / 口径） | 警告 | 阻断 |
| `shadow` | 只观测，不设退出码 | 记录 | 记录 |

升到 `settled` 需要一条 decision record：commit message 里带 `decision:`，或在 `doc/` 下留一段结论。复审到期未复审的 `provisional` 自动降为 `shadow`（人工执行，后续可脚本化）。

## 2. 现行门禁

| 门禁 | 替哪个决定站岗 | 状态 | PR | 主线 | 复审条件 | 豁免方式 |
|---|---|---|---|---|---|---|
| `local/no-silent-empty-catch` | 失败必须可表达：失败 ≠ 空结果（`ADMIN_VISUAL_LAYER_SPEC` §2.2） | settled | 阻断 | 阻断 | `usePageData` 覆盖全部取数页后复审 | 内联 `eslint-disable-line` + 原因 |
| `test:integration` | 真实 DB 契约（Prisma 校验 / 事务 / 唯一约束 / outbox）；默认隔离到临时库，显式 `ALLOW_DB_INTEGRATION_ON_MAIN=1` 或显式非默认地址才用主库 | settled | 阻断 | 阻断 | — | 门控套件自身维护 |
| `pipeline:map:check` | 生成物与源一致，且不依赖代码行号 | settled | 阻断 | 阻断 | — | 运行 `npm --prefix backend run pipeline:map` |
| `agent-catalog` 读取 | 配置必须可解析；读/解析失败留痕，不静默重置 | settled | 阻断 | 阻断 | — | 修 BOM / 修解析 |
| `route-input:check` | 路由 handler 在读取 `req.body` 前必须经过 Zod/等价校验 | settled | 阻断 | 阻断 | — | 基线只降不升 |
| `route-error:check` | 路由错误统一走 `AppError` + 全局错误信封 | settled | 阻断 | 阻断 | — | 基线只降不升 |
| `route-skill-coupling:check` | 路由层不得继续新增对 skills 实现的直接 import（存量按文件冻结） | provisional | 阻断 | 阻断 | skill 编排下沉 services 后复审 | `route-skill-coupling-baseline.json`，`--update` 只许收缩 |
| `boundaries:check`（route-db） | 路由层不得直接访问主库/系统库/生成客户端 | settled | 阻断 | 阻断 | — | 0 基线，默不允许豁免 |
| `telemetry:boundary:check` | 业务代码不得通过主库 prisma 直连遥测三表（须走 `telemetryPrisma`）；已扩圈到 services/scripts/tools/experiments/tools/ops/routes/agents/coordinators，并带 `--selftest` | settled | 阻断 | 阻断 | 独立遥测库启用后继续保持 | 确需直连须登记脚本白名单 |
| `schema:sync:check` | 主库与遥测库重复定义的三张遥测表结构必须一致（含 `--selftest`） | settled | 阻断 | 阻断 | 独立遥测库启用后继续保持 | 同步修改 `prisma/schema.prisma` 与 `prisma/telemetry/schema.prisma` |
| `layering:check` + `--selftest` | 目录级反向依赖与单文件体积棘轮（含 oversized 预算/历史 directionExempt） | settled | 阻断 | 阻断 | 基线只降不升 | `layering-budget-baseline.json`；增长需 `--update --allow-grow` 且受硬顶约束 |
| `domain-coupling:check` | services 领域间 runtime import 只降不增（防 SCC 继续扩大） | provisional | 阻断 | 阻断 | 拆环出清后复审阈值/规则 | `service-domain-coupling-baseline.json`，`--update` 只许收缩 |
| `skills-coupling:check` | skills 与 services 跨层 runtime / type-only 引用计数只降不增 | provisional | 阻断 | 阻断 | 拆环出清后复审阈值/规则 | `skills-services-coupling-baseline.json`，`--update` 只许收缩 |
| `prompts:lineage:check` | `prompts/field-lineage.yaml` 与 TS 内置 `FIELD_LINEAGE` 兜底表一致，且 skillId 均在活跃清单 | settled | 阻断 | 阻断 | — | 以 YAML 为真源同步 TS 兜底表 |
| `frontend filesize:check` | 前端非测试 `.vue/.ts/.css` 超 500 行文件只降不增 | provisional | 阻断 | 阻断 | 存量巨石拆完后复审 | `frontend/filesize-baseline.json`，`--update` 只许收缩 |
| `frontend storage:access:check` | 前端不得裸调 localStorage/sessionStorage，统一走安全封装 | settled | 阻断 | 阻断 | — | 0 基线 |
| `llm:calls:check` | 业务 LLM 调用统一走 `callPrompt`（仅 allowlist 例外） | settled | 阻断 | 阻断 | — | `check-llm-call-boundary.ts` 的显式 allowlist |
| `gates:catalog:check` | 门控目录与遥测发射点一致，避免健康面缺失 | settled | 阻断 | 阻断 | — | 修改目录/发射点后同步登记 |

## 3. 迁移工具（不是门禁）

| 工具 | 用途 | 为什么不在 CI |
|---|---|---|
| `tests:prompt-literals`（2026-12-11 撤除） | 曾用「≥10 汉字 + 生产源码逐字命中」的正则/字符串启发式，拦截测试里逐字锁提示词文案 | 对 LLM 业务无意义：提示词文案是模型行为的一部分，质量应由离线 Judge / 实录评审判断；正则拦截只能误伤正常措辞调整，也挡不住行为回归。已从质量链移除，脚本与 baseline 一并删除。 |
| `tokens:literals:check` | 批量盘点 / 收缩 `border-radius`、`gap`、`font-size` 的 px 字面量，辅助 token 迁移 | `ADMIN_VISUAL_LAYER_SPEC` §5 已明确 2026-12-09 移除源码文本扫描型设计守卫：它只拦改动本身、不验证渲染结果，挡不住真实缺陷却会误伤正常改造。执行口径由渲染层测试与评审负责。 |

默认严格模式仅用于本地批处理；`--update` 只许收缩基线。视觉尺寸是否该 token 化、用哪一档，仍由设计规范（§2.3 圆角 / §2.5 字号与节奏）和评审决定。间距的 6px / 10px 已定为历史半档漂移，不新增 2px token，存量按页面视觉评审收敛。

## 4. 新增一条门禁的三步

1. **写决定**：它替哪个决定站岗？决策是 `settled` 还是 `provisional`？
2. **写强度**：`settled` 直接阻断；`provisional` 在 PR 上只警告（脚本支持 `--warn` 或 `*_GATE_MODE=warn`）。
3. **写出口**：误报怎么豁免、基线怎么收缩、什么时候复审。门禁消息里必须同时出现"为什么"和"怎么豁免"。

## 5. 反模式

- 决策没定就上 `error`，逼着人为了过门禁去选一个不合适的方案。
- 只有"不许"，没有"为什么"和"怎么豁免"。
- 棘轮只许升不许降，最后没人敢碰。
- 门禁与它守护的决定脱钩：决定改了，门禁还在拦。

---

## 相关文档

- [DEV_SCRIPTS.md](./DEV_SCRIPTS.md)：脚本目录定位、虚拟学习者跑批链路与可复用工具索引
- [ADMIN_VISUAL_LAYER_SPEC.md](../admin/ADMIN_VISUAL_LAYER_SPEC.md)：管理端视觉语言、令牌、共享原语与表格契约
- [CONTRIBUTING.md](../../CONTRIBUTING.md)：开发约定、质量门禁与文档治理规则
- [设计文档索引](../README.md)：全量文档导航与格式约定
