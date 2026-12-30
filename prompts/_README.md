# Prompts 目录

这是 WenFlow 平台所有核心 skill prompt 的 **File-as-Truth** 目录（SKILL_PROTOCOL_V4，机制详见 `doc/architecture/SKILL_PROTOCOL_V4.md`）。

## 两级模型（2026-12-01 起无产物层）

- **真源（SSOT）**：`prompts/core/<skillId>.yaml` —— 业务逻辑唯一人工编辑入口，进 git。`coreVersion` 直接写在 yaml 里（发布流水号，不参与 `coreHash`）。
- **数据库**：`agent_prompts` 表是运行时镜像（ACTIVE 版本），由启动或手动 sync 从 core.yaml **内存编译**后刷新，可随时重建。
- **无编译产物**：`prompts/skill.<skillId>.md` 已随产物层删除；运行时默认实现、seed、门禁、对账全部直接读 core.yaml。唯一保留的 md 是 `skill.teaching-board-design.md`（v2 遗留能力，无 core 源，登记为例外）。

## 目录结构

```text
prompts/
├── core/                # v4 核心文件（YAML，唯一人工编辑入口，业务 SSOT）
├── orchestration/       # 字段路由编排文件（数据面声明源，见 orchestration/_README.md）
├── manifests/           # skill 契约（promptContract / runtimeContract），发布时写入 DB metadata
├── field-lineage.yaml   # 字段消费者血缘注册表（管理端编辑分级；失效时回退内置静态表）
├── skills.yaml          # skill 户口簿（跨阶段技能注册唯一声明源，F1–F12 门禁实现见 backend/src/scripts/check-skills-file.ts）
├── skill.teaching-board-design.md  # 唯一遗留 md（无 core 源，技能登记 promptArtifact）
├── agent-snapshots.md   # 自动生成的 Prompt 说明书快照（prompts:snapshots）
├── AGENTS_SELF_INTRO.md # 自动生成的 Agent/Skill 自述手册（prompts:self-intro）
├── _README.md           # 本说明
```

## 契约与字段血缘

`manifests/<skillId>.yaml` 声明每个 skill 的 `promptContract`（执行/交互模式、输入输出传输信封与 `failurePolicy`）与 `runtimeContract`（`contextMode` / `businessState` / `contextUpdate` / `outputEnvelope`，**不含模型参数**——模型参数唯一写源是 `prompts/core/<skillId>.yaml` 的 `params`）。发布时（`POST /api/admin/prompts/lab/publish-core`）从 manifest 读取并写入 DB `agent_prompts` ACTIVE 行的 `metadata.promptLab`。

`field-lineage.yaml`（可人工编辑）声明字段 → 消费者映射，供管理端「字段路由」展示爆炸半径。由 `field-lineage.ts` 读取，失效或缺失时回退内置静态表。

## 如何修改 Prompt

 > 完整调整指引（管理台动线 / CLI 流 / 参数与模型 / 字段契约调整 / 验证清单 / 已知坑）见 **`doc/guides/PROMPT_ADJUSTMENT_GUIDE.md`**。

1. **编辑核心文件**：修改 `prompts/core/<skillId>.yaml`（这是唯一编辑入口；不再有编译产物可改）。
2. **校验**：在仓库根执行 `npm --prefix backend run prompts:lint`，或调用 `prompt-lab` 的 compile-core 接口（dry-run 预览 + 守门三查：结构合法 / 字段冻结 / 含义冻结）。编译是纯函数、内存执行，不落盘。
3. **发布**：守门通过后执行 publish-core，系统会把 `coreVersion` 回写到 `prompts/core/<skillId>.yaml`、在 DB 创建新 ACTIVE 版本（旧版归档），不再生成任何 md 文件。
4. **提交 git**：`git add prompts/ && git commit -m "update: xxx prompt"`。
5. **回滚**：调用 `POST /api/admin/prompts/lab/core/:skillId/rollback`（兼容旧前缀 `/api/admin/prompt-lab/...`），会恢复历史 coreSnapshot（含 coreVersion）并同步 DB，无需手工处理。

## 同步到 DB

- 自动：后端每次启动执行 `ensureCoreAgentPrompts(prisma, 'sync')`。
- 手动（仓库根执行）：
  - `npm --prefix backend run prompts:sync-core` —— 以 core.yaml 内存编译结果为准对齐 ACTIVE（不一致则新建版本并切换）
  - `npm --prefix backend run prompts:backfill-core` —— 只补缺失节点，不覆盖已有 ACTIVE

## 校验与对账

- `npm --prefix backend run prompts:lint` —— 核心文件 schema 与编译后五块结构校验（内存编译，不读盘上产物）
- `npm --prefix backend run prompts:core:check` —— coreHash 两方对账（核心文件与 DB ACTIVE 对账）
- `npm --prefix backend run prompts:skills:check` —— skill 户口簿（`prompts/skills.yaml`）F1~F12 全量门禁：
  schema/唯一性/stage 归属/mainline contracts 铁律/parentAgent 合法性/handlerRef 与 coreFile
  存在性/退役互斥/alias 冲突/coordinator 挂接点/注册存在性/manifest 双向一致 + agentMembers
  派生等价（已挂入 `prompts:check:all`）。F1–F12 门禁实现见 `backend/src/scripts/check-skills-file.ts`。
- 字段路由编排文件（`prompts/orchestration/*.yaml`，数据面配置）由 bootstrap 灌入 DB 三表，为字段路由唯一声明源（seed TS 已退役），详见 `orchestration/_README.md`

## 注意事项

- 下划线开头的文件（如 `_README.md`）不会被 sync 脚本识别为 prompt。
- `archetype=code-only` 的 skill（如 structured-output-parser）没有 core 文件，由代码内联，不参与编译。
- 核心文件已改但未发布时，健康中心的「W4 漂移」会报 coreHash 不一致；一键修复 = 从 core.yaml 重新 sync DB（不生成文件）。
- 在线编辑（Admin UI 直接改 prompt 内容）已禁用；正式修改必须走 core.yaml → 校验 → publish 链路。
- 多轮稀疏条件条款（`teaching-turn`、`path-task-design`）在 `core.yaml` 中使用 `{ when, scope: session|path|turn, text }`，由 `prompts:check:all` 静态校验语法与 `inputs` 路径声明，详见 `doc/architecture/SKILL_PROTOCOL_V4.md` §2.4.5。
