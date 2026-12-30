# AGENTS.md

面向 AI Coding Agent 与二开开发者的仓库一页导航。基线：**v0.4.0 封板态**（冻结现状 + 上锁，只减不增）。

## 1. 先读这几份真源（不要满仓乱翻）

- [doc/architecture/FREEZE_BASELINE.md](doc/architecture/FREEZE_BASELINE.md)：结构冻结基线、19 域 SCC / 大文件 / DB 直连白名单与变更控制。
- [doc/architecture/DECISION_LEDGER.md](doc/architecture/DECISION_LEDGER.md)：已拍板结论与**已作废**的历史争议（避免重踩旧坑）。
- [doc/README.md](doc/README.md)：全仓文档总索引。
- [CONTRIBUTING.md](CONTRIBUTING.md)：分支模型（`develop` 日常开发、`main` 稳定发布）、依赖安装与 CI 门禁说明。

## 2. 零源码 / 低侵入扩展入口

优先走配置与声明面，不要一上来改核心业务源码：

| 扩展目标 | 入口 / 唯一真源 | 说明 |
|---|---|---|
| 换模型 / 接供应商（B 端 BYOK） | 管理端「模型与接入」或 [backend/config/llm-providers.json](backend/config/llm-providers.json) | Docker 持久化在 `/app/data/config/llm-providers.json`；公开默认模型为 `deepseek-flash`，详阅 [doc/architecture/MODEL_GATEWAY_DESIGN.md](doc/architecture/MODEL_GATEWAY_DESIGN.md) |
| 接外部 MCP 工具 | 管理端「MCP 与外部工具」或 [backend/config/mcp.json](backend/config/mcp.json) | 支持 Streamable HTTP / SSE / stdio；Docker 持久化在 `/app/data/config/mcp.json`；开启 `userAccessible` 必须配 `allowedTools`，否则 fail-closed |
| 调 Prompt / A/B 实验 | `prompts/core/<skillId>.yaml` | 正文与运行参数的唯一真源；详见 [doc/guides/PROMPT_ADJUSTMENT_GUIDE.md](doc/guides/PROMPT_ADJUSTMENT_GUIDE.md) 与 [doc/architecture/SKILL_PROTOCOL_V4.md](doc/architecture/SKILL_PROTOCOL_V4.md) §6 |
| 新增 Skill | 声明注册 + 契约校验 | 照 [doc/guides/SKILL_DEVELOPMENT_GUIDE.md](doc/guides/SKILL_DEVELOPMENT_GUIDE.md) 走流程；`prompts/orchestration/*.yaml` 管理字段路由 |
| 部署与环境变量 | [DEPLOYMENT.md](DEPLOYMENT.md) / `backend/.env.example` | 默认两库（main + system，telemetry 复用 main）；独立遥测库为可选形态 |

## 3. 写代码时的目录边界与避坑指南

**主调用链**：

```text
Express routes -> coordinators / composers / skills -> services / agents / gateway / modules/virtual-lab -> Prisma (main / system / telemetry)
```

- **前端新功能**：95 个超 500 行文件已冻结在 [frontend/filesize-baseline.json](frontend/filesize-baseline.json)。**不要往冻结大文件里继续堆代码**，优先新建子组件或 composable。
- **后端新功能**：
  - `gateway / composers / utils / middleware / events` 为 600 行**零容差**目录（如 `router.ts` 已在 601 行冻结线），新增逻辑请抽独立文件。
  - `services/` 有 19 域历史 SCC 已冻结在 [backend/service-domain-coupling-baseline.json](backend/service-domain-coupling-baseline.json)；**不要新增跨域 runtime `import`**（跨层共享契约优先下沉 `backend/src/core/` 或使用 `import type`）。
  - `skills <-> services` 耦合由 [backend/skills-services-coupling-baseline.json](backend/skills-services-coupling-baseline.json) 按目标模块集合做集合差校验（删旧加新也会被拦截）。
- **依赖与进程**：
  - 一律使用 `npm ci`（覆盖 `packages/contracts`、`backend`、`frontend`），禁止 `npm install` 改写 lockfile。
  - 重启后端统一用 `node backend/restart.mjs`（不要手工杀端口或裸跑 `ts-node`），常用脚本见 [doc/guides/DEV_SCRIPTS.md](doc/guides/DEV_SCRIPTS.md)。
- **PowerShell 5.1**：Windows 环境下命令分隔用 `;` 并检查 `$LASTEXITCODE`，不要用 `&&` / `||`。

## 4. 不可逾越的红线（CI 阻断）

1. **`routes/**` 严禁直接导入 DB 客户端**：必须下沉到 service/repository（`boundaries:check`）。
2. **业务 LLM 调用一律经 `callPrompt`**：禁止私自直调 SDK 或 HTTP（`llm:calls:check`）。
3. **遥测表只写 `telemetryPrisma`**：禁止通过主库客户端直连遥测表（`telemetry:boundary:check`）。
4. **不要恢复已退役口径**：不在 `agent-manifest.ts` 恢复 `defaultModelConfig`；不回流官方已停用的 `deepseek-chat` / `deepseek-reasoner`；不恢复已退出生效面的 `defaultEvaluationModel`。
5. **禁止绕过冻结门禁**：不得手改 baseline JSON 或用 `--allow-grow` 掩盖新增耦合/体积上涨，基线只减不增。
6. **严禁提交真实密钥**：所有 API Key / Token 只走环境变量或加密配置（`security:scan:current`）。
7. **不要触碰历史迁移做破坏性变更**：`system` 库遗留列仅标记 deprecated，不直接删列重建。

## 5. 改完后跑什么

```bash
# 日常开发快速自查（按变更面短路，固定附带运行时守卫）
npm run check:quality:fast

# 必过：结构棘轮 + 文档死链/格式/管线图（CI 阻断）
npm run freeze:check

# 严格只读全量质量检查（不 seed、不写 SQLite 文件头）
npm run check:quality:readonly

# 提交/合并前完整门禁（与 CI 主体一致）
npm run check:quality
npm run check:test
npm run check:build
```

单独跑后端定向 Jest 时，先切到 `backend/` 目录（例如 `npx jest --runInBand <path>`），确保加载 `backend/jest.config.js`。

## 6. 变更同步约定

- 改动结构边界、冻结基线、默认模型、Prompt 参数源或门禁规则时，**同一 PR** 同步更新 [doc/architecture/FREEZE_BASELINE.md](doc/architecture/FREEZE_BASELINE.md) 或 [doc/architecture/DECISION_LEDGER.md](doc/architecture/DECISION_LEDGER.md)。
- `audit-reports/` 与 `doc/local/` 是本机忽略的过程产物，不作为现行设计依据。
