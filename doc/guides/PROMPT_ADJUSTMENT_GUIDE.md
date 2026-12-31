# Prompt 调整指引（PROMPT_ADJUSTMENT_GUIDE）

> 类型：活规范（提示词调整的操作动线、字段与模型调整、验证步骤）｜索引见 [doc/README.md](../README.md)。
> 摘要：提示词调整的操作动线、参数与模型调整、结构变更与改完后的分级验证步骤。

> 面向需要调整提示词的开发者与运营人员。Prompt 体系**只有一个真源入口**：所有内容调整统一修改
> `prompts/core/<skillId>.yaml`，由 v4 确定性编译器在**内存**编译后同步写入数据库，
> 机制详见 `doc/architecture/SKILL_PROTOCOL_V4.md` 与 `prompts/_README.md`。

## 1. 一句话原则

**一切文本调整统一从 `prompts/core/<skillId>.yaml` 进入**。编译是纯函数、只在内存执行（loader / lint /
seed / 发布守门），编译结果同步写入数据库（`agent_prompts` ACTIVE 行）后对线上生效。运行时直接读取
DB 镜像中的 `systemPrompt` 原文。

**定位边界**：管理台面向**已有 Skill 的轻运营调整**（改文案/参数、发布、回滚、试跑、健康巡检）；
**从 0 新建 Skill 属于代码级操作**（除脚手架骨架外还需三处代码接线），统一走 CLI / 代码开发流
（详见 `doc/guides/SKILL_DEVELOPMENT_GUIDE.md`）。

| 层 | 位置 | 能否手改 |
|---|---|---|
| 真源 SSOT | `prompts/core/*.yaml` | 唯一人工编辑入口 |
| 只读例外 | `prompts/skill.teaching-board-design.md`（无 core 源） | 勿手改 |
| DB 镜像 | system 库 `agent_prompts` | 直改会被 `prompt-file-truth` 中间件拦截（409） |

## 2. 动线 A：本地 CLI + 管理台检视（推荐）

`prompts/core/<skillId>.yaml` 是唯一编辑入口；管理台「引擎编排 → Skill 目录」→ Skill 详情页为**只读检视器**（查看编译结果、字段、运行概览与在线试跑），「版本与信息」页签管理在线 A/B 变体，不提供直接编辑或核心文件回滚。

```bash
# 1. 编辑 prompts/core/<skillId>.yaml（coreVersion 随发布自动递增）

# 2. core.yaml → DB 镜像（内存编译后写入 DB；仓库根执行）
npm --prefix backend run prompts:sync

# 3. 改过字段或声明时重生成说明书快照
npm --prefix backend run prompts:snapshots

# 4. 提交 git（提交变更的 yaml 与声明文件）
```

- **通过 API 发布/回滚**：如需走语义评审、审批门或回滚历史版本，可调用 `prompt-lab` 管理端 API（如 `POST /api/admin/prompt-lab/publish-core`、`POST /api/admin/prompt-lab/core/:skillId/rollback`）。
- **发布同步**：发布会自动递增并回写 `coreVersion` 到 `prompts/core/<skillId>.yaml`，发布后记得提交该 yaml 文件。
- **新建 Skill**：在 `backend/` 下执行 `npx ts-node --transpile-only scripts/scaffold-skill.ts --skill-id=... --kind=...`，然后按 `doc/guides/SKILL_DEVELOPMENT_GUIDE.md` §4 完成三处接线。

## 3. 快捷同步与健康巡检

改完 yaml 后，除执行 `npm --prefix backend run prompts:sync` 外，也可在管理台**健康中心**点击漂移项的「一键修复」（从 `core.yaml` 重新同步 DB，并修复字段路由等漂移项）。服务启动时的 bootstrap seed 也会兜底刷新镜像，但开发调试建议显式同步。

## 4. 参数与模型（不动文本）

- **temperature / maxTokens**：修改 `core.yaml` 的 `params` 段（唯一运行参数源）；若该 Skill 仍保留代码侧 `skills/<skill>/definition.ts` 镜像，同步对齐以避免健康中心 `params-consistency` 告警。
- **换模型**：模型绑定与提示词解耦，在管理台「引擎编排 → Skill 目录」（批量模型配置或 Skill 详情「运行概览」）调整单 Skill 覆盖；全局连接与默认模型在「系统设置 → 模型与外部接入」配置。

## 5. 字段/契约调整（结构变更）

字段增删在 `core.yaml` 字段表维护（字段冻结由编译器构造性保证），同时需同步对齐：

1. 编排文件 `prompts/orchestration/<stage>.yaml`（字段路由数据面）；
2. 契约 `prompts/manifests/*.yaml`；
3. 下游消费方字段（可通过 `prompts/field-lineage.yaml` 查血缘）；
4. 执行 `npm run prompts:seed-routings`，并在健康中心「字段路由」完成对账；
5. 执行 `npm run prompts:snapshots` 重生成说明书快照。

跨层字段改动建议先阅读 `prompts/orchestration/_README.md` 与 `SKILL_PROTOCOL_V4.md` 的字段契约章节。

## 6. 改完怎么验证（按成本递增）

1. **守门巡检**：在 `backend/` 下执行 `npm run prompts:lint`、`prompts:drift-check`；`npm run prompts:check:all` 一键跑 7 项运行时安全校验，重型基线与快照审计另跑 `npm run prompts:audit:advisory`（含 `prompts:snapshots:check` 等 8 项）；
2. **单 skill 试跑**：设计页「在线试跑」页签，使用真实输入与真实模型执行，支持最近调用一键重跑；
3. **回归 eval**：在 Skill 详情页「在线试跑」页签验证，或调用 `POST /api/admin/prompt-ops/run-eval`（`goal-conversation` / `path-planning` / `path-task-design` 内置 `evalAdapter`，其余 skill 使用试跑验证）；
4. **真模型/契约烟测**：在 `backend/` 运行 `npm run test:live:plan`（计划）与 `npm run test:live`（真实上游 LLM 契约烟测）；按需再用 `npm run vision:probe` / `npm run decision:check`；
5. **长链路回归**：`npm --prefix backend run test:e2e:long`（真实 HTTP 长课收束 E2E，需先启动后端）；虚拟学习者端到端可用 `npm run vl:e2e`。

## 7. 常见注意事项

1. `prompts:sync` 是**全量**对账，会把工作区中所有未提交的 `core.yaml` 同步进共享 `system.db`；单点微调请在 `backend/` 目录运行 `npx ts-node --transpile-only scripts/sync-one-prompt.ts --dry` 预览后再同步；
2. 修改字段声明后必须运行 `prompts:snapshots`，否则 `prompts:snapshots:check` 会报说明书漂移；
3. 字段种子默认**只建不更新**：本地旧库修改编排字段描述后若残留旧值导致 `prompts:drift-check` 报错，可在仓库根运行 `npm --prefix backend run prompts:orchestration:sync` 按编排文件对 `managedByCode` 行做全量对账更新（`managedByCode=false` 的 admin 覆盖行会跳过）；
4. 直改 DB 中的 `agent_prompts` 会被 `prompt-file-truth` 中间件返回 409 拦截，所有改动须经 `core.yaml` 或管理台发布链路；
5. 多人协作时先检查 `git status`，按路径精确 `git add`；PR 除单元测试外，建议过一遍真模型探针以确认措辞对模型行为的实际影响；
6. 多轮稀疏条件条款（`teaching-turn`、`path-task-design`）在 `core.yaml` 中使用结构化写法 `{ when, scope: session|path|turn, text }`，由 `prompts:check:all`（YAML/字段同步等）与 `prompts:audit:advisory` 的 `prompts:reachability:check` 等静态校验语法与 `inputs` 路径可达性（详见 `SKILL_PROTOCOL_V4.md` §2.4.5）。

## 相关文档

- `doc/guides/SKILL_DEVELOPMENT_GUIDE.md` —— 从零**新建/改造 Skill** 全流程（scaffold/接线/门禁/发布）
- `doc/architecture/SKILL_PROTOCOL_V4.md` —— 协议机制（五块结构/字段冻结/发布原子性）
- `prompts/_README.md` —— 目录结构与两级模型
- 健康中心三分语义与基准体系：见 `backend/src/services/platform/health-center.service.ts` 文件头注
