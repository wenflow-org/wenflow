# 门禁登记表（Gate Registry）

> 目的：每条门禁都必须说清**它在替哪个决定站岗**。没有登记的门禁不进 CI。
> 规则未定时，门禁只能警告；把"未定的偏好"写成阻断，等于让工具替人拍板。

## 状态与执行强度

| 状态 | 含义 | PR | 合并到 develop / main |
|---|---|---|---|
| `settled` | 决策已冻结，规则表达的是不变量 | 阻断 | 阻断 |
| `provisional` | 方向已定、细节仍在调整（阈值 / 阶梯 / 口径） | 警告 | 阻断 |
| `shadow` | 只观测，不设退出码 | 记录 | 记录 |

升到 `settled` 需要一条 decision record：commit message 里带 `decision:`，或在 `doc/` 下留一段结论。复审到期未复审的 `provisional` 自动降为 `shadow`（人工执行，后续可脚本化）。

## 现行门禁

| 门禁 | 替哪个决定站岗 | 状态 | PR | 主线 | 复审条件 | 豁免方式 |
|---|---|---|---|---|---|---|
| `local/no-silent-empty-catch` | 失败必须可表达：失败 ≠ 空结果 | settled | 阻断 | 阻断 | `usePageData` 覆盖全部取数页后复审 | 内联 `eslint-disable-line` + 原因 |
| `tokens:literals:check` | 视觉尺寸走 token 的方向（不锁具体阶梯） | **provisional** | 警告 | 阻断 | 视觉 token 体系冻结（radius / 间距 / 字号定稿） | 基线只降；单行 `/* token-literal-ok */` |
| `tests:prompt-literals:check` | 测试锁状态机/结构，不锁给模型看的原文 | settled（2026-12-08） | 警告 | 阻断 | 离线 Judge 覆盖措辞评估后 | 改结构断言；baseline 仅收缩 |
| `test:integration` | 真实 DB 契约（Prisma 校验 / 事务 / 唯一约束 / outbox） | settled | 阻断 | 阻断 | — | 门控套件自身维护 |
| `pipeline:map:check` | 生成物与源一致，且不依赖代码行号 | settled | 阻断 | 阻断 | — | 运行 `npm --prefix backend run pipeline:map` |
| `agent-catalog` 读取 | 配置必须可解析；读/解析失败留痕，不静默重置 | settled | 阻断 | 阻断 | — | 修 BOM / 修解析 |

## 新增一条门禁的三步

1. **写决定**：它替哪个决定站岗？决策是 `settled` 还是 `provisional`？
2. **写强度**：`settled` 直接阻断；`provisional` 在 PR 上只警告（脚本支持 `--warn` 或 `*_GATE_MODE=warn`）。
3. **写出口**：误报怎么豁免、基线怎么收缩、什么时候复审。门禁消息里必须同时出现"为什么"和"怎么豁免"。

## 反模式

- 决策没定就上 `error`，逼着人为了过门禁去选一个不合适的方案。
- 只有"不许"，没有"为什么"和"怎么豁免"。
- 棘轮只许升不许降，最后没人敢碰。
- 门禁与它守护的决定脱钩：决定改了，门禁还在拦。
