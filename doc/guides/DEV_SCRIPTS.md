# 开发脚本手册（DEV_SCRIPTS）

> 类型：活规范（脚本目录定位、虚拟学习者跑批链路与可复用工具索引）｜索引见 [doc/README.md](../README.md)。
> 摘要：仓库脚本的目录约定、虚拟学习者跑批链路与可复用工具索引，含新增脚本规范。

> 面向开发者与二次开发：汇总仓库中正式工具、门禁校验与虚拟学习者跑批脚本的目录约定与用法。
> 具体参数以各脚本文件头注为准。

---

## 0. 一句话导航

| 你想干的事 | 去哪 |
|---|---|
| 找**正式工具**（门禁 / 审计 / 探针 / 评测 / 运维） | `backend/src/scripts/` —— 头部均注明「用途 + 用法 + 参数」 |
| 跑**虚拟学习者**（造人 / 跑批 / 看结果 / 救场） | `scripts/` —— 见 §2 |
| 想知道 CI 为什么红 | `npm run ci:status`（= `scripts/ci-status.mjs`） |

---

## 1. 目录与命名约定

### 1.1 目录定位

| 目录 | 定位 |
|---|---|
| `backend/src/scripts/` | **正式工具**：门禁 / 只读审计 / E2E 探针 / 评测 / 运维（历史一次性回填已于 2026-12-08 退役） |
| `scripts/`（仓库根） | **虚拟学习者 / 跑批 / 巡检 / 开发入口**；渲染层巡检统一走 `ui-audit.mjs --mode={admin,v4-ui,mobile-density,learner-align}`（实现放 `scripts/ui-audit/`）。`admin` 模式支持 `--dpr=<1–4>`，用 Playwright `deviceScaleFactor` 模拟 HiDPI / 系统缩放；布局仍由 CSS 视口宽度决定，DPR 只影响发丝线与取整。 |
| `backend/scripts/` | **开发与工程辅助**：`scaffold-skill.ts`、`sync-one-prompt.ts`、`check-route-db-boundary.mjs`、`run-jest-with-env.mjs` 等 |
| `frontend/scripts/` | 前端设计系统守卫 |

### 1.2 两种调用方式

```bash
# ① backend/src/scripts/*.ts —— 从 backend/ 目录跑
cd backend && npx ts-node --transpile-only src/scripts/<名字>.ts [参数]

# ② scripts/*.mjs | *.js —— 从仓库根跑
node scripts/<名字>.mjs [参数]
```

### 1.3 命名前缀 → 用途

| 前缀 | 含义 | 典型行为 |
|---|---|---|
| `check-*` / `verify-*` | 门禁 / 校验 | 多数已挂 `npm run`，进 CI 或本地门禁 |
| `audit-*` | **只读**数据审计 | 不写库、不迁移、不调 LLM |
| `probe-*-e2e` | **真模型**端到端探针 | 走生产入口、真实调用 LLM |
| `backfill-*` / `repair-*` / `cleanup-*` / `dedupe-*` / `consolidate-*` | 数据回填 / 修复 | **默认 dry-run**，`--apply` 才写库 |
| `eval-*` | 离线评测 | 不落库、不写 DB |
| `run-vl-*` / `vl-*` / `vlab-*` | 虚拟学习者 | 见 §2 |
| `simulate-*` / `kc-multipath-*` | 跨日 / 多路径模拟 | 见 §2 |
| `migrate-*` / `vacuum-*` / `purge-*` / `prune-*` / `wake-*` | 运维 | 多为**破坏性**，执行前先读头部说明 |

### 1.4 通用纪律

1. **默认 dry-run**：回填/清理类脚本默认只打印计划，`--apply` 才修改数据（`prune-virtual-learners.ts` 还会自动备份主库到 `data/backups/`）。
2. **只读脚本不写库**：`audit-*` 全部为只读审计，可安全执行。
3. **`--strict` 控制失败退出**：门禁类脚本默认 warn + 退出码 0，`--strict` 退出码 1（CI 使用 strict）。
4. **别名优先**：优先使用根 `package.json` 暴露的 `npm run` 入口（见 §6）。
5. **启动入口唯一**：本地开发只保留 `npm run dev`（Windows 走 `start-dev.ps1`，其他系统走 `start-dev.sh`），生产只保留 `docker-start.sh`。`dev:win` / `dev:unix` / `dev:nginx` / `dev:lan` 已移除；Nginx 模式用 `npm run dev -- -UseNginx`，局域网模式用 `npm run dev -- -Lan [-LanIP <ip>]`。`start-lan.ps1` 仅作历史排查存档，不再有 npm 别名。

---

## 2. 虚拟学习者跑批

### 2.1 链路总图

> 跑批入口只保留 3 个：`simulate-learner-e2e.ts`（全链/跨日）、`vl-batch-path.mjs`（批量造数到路径）、`vl-preset-run.mjs`（固定 preset 回归）。旧的 `run-vl-*` / `vlab-*` 驱动已退役。
> 根目录别名：`npm run vl:e2e` / `vl:batch-path` / `vl:preset-run`（`vl:preset-stories` 为 preset 回归的前置准备）。

```
[准备]  prune-virtual-learners.ts        清理临时 VL（默认 dry-run + 自动备份）
        vl-preset-stories.mjs            给基准 preset 追加故事（通过接口，不直写库）
   ↓
[造数据/生成路径]
        vl-batch-path.mjs --tag=vl50     批量创建 N 个互不相同的 VL → 推进到 path 生成完成（不进学习）
        vl-preset-run.mjs                用内置 preset 跑 Goal→Path（并发 1 + 指数退避，对网关友好）
        simulate-learner-e2e.ts          ★ 可丢弃学习者 + 等就绪 + 断点续跑 + 自动清理（推荐）
   ↓
[推进学习]
        simulate-learner-e2e.ts          ★ 已覆盖 Goal → 路径 → 逐日学习 → 跨日（断点续跑 + 自动清理）
        kc-multipath-run.ts              同一学习者 N 条路径 × 跨日（观察概念图消费与动态调整轨迹）
        kc-resume-case.ts --session=<id> 失败后续跑（保留 goal 与路径，只补课）
   ↓
[观察]
        vl-report.mjs --mode=paths --tag=<tag>    人设 + 故事池 + 路径 全景 HTML（输出 backend/vlab-runs/*.html）
        vl-report.mjs --mode=dataset --tag=<tag>  数据集汇总（规模分布 / scope_size / targetMilestones 落点）
        vl-report.mjs --mode=blocktype --tag=<tag> 源头问题类型标注覆盖率与分布（`npm run vl:report --` 同源）
        vl-ai-audit.mjs                  AI 独立盲评（分诊判定不给模型看系统产出的路径）
   ↓
[救场]
        wake-hanging-sessions.ts         收束悬挂会话（默认只列，--apply 才收束）
        who-running.mjs                 查看在跑会话 / 批次是否卡住
        terminate-stuck.mjs <id> --force  应急强杀（直写库，优先用 wake-hanging-sessions）
```

### 2.2 关键前置条件与注意事项

| 项 | 说明 |
|---|---|
| **管理员凭据** | 跑批脚本读取 `backend/.env` 的 `INIT_ADMIN_NAME` / `INIT_ADMIN_PASSWORD`；可用 `E2E_ADMIN_NAME` / `E2E_ADMIN_PASSWORD` 覆盖 |
| **基准 preset 位置** | `virtual-learners/presets.yaml`（内置 preset：`builtin_*@preset.local`，`prune` 会**保留**它们） |
| **网关限流** | `vl-preset-run.mjs` 默认并发 1 + 学习者间隔 + 失败指数退避，请勿盲目提高并发 |
| **"未就绪"不是失败** | 路径生成窗口内 `advance-day runTasks` 会拒跑（不消耗模拟日）——`simulate-learner-e2e.ts` 会自动等待就绪 |
| **后端重启会中断在途请求** | 通过 `node backend/restart.mjs` 重启后端会打断长链路在途请求，请使用带 `--state=` 的脚本断点续跑 |
| **不要用真实学习者跑数** | 避免污染真实画像/统计；`simulate-learner-e2e.ts` 使用可丢弃学习者并自动清理 |
| **直查库口径** | `vl-*.mjs` 多用 `node:sqlite` **只读**直查，跑批动作统一走 admin API |

---

## 3. 可复用工具索引（`backend/src/scripts/` 为主）

### 3.1 门禁 / 校验（已挂 `npm run`，进 CI）

> 每条门禁替哪个决定站岗、PR/主线的执行强度与复审条件，见 [GATE_REGISTRY.md](./GATE_REGISTRY.md)。

| 脚本 | 用途 | 入口 |
|---|---|---|
| `check-core-hash-parity.ts` | core 与 内存编译 与 DB 的 hash 对账 | `npm run prompts:core:check` |
| `check-input-handoffs.ts` | inputs 声明 与 字段路由 handoff 双向对账 + 声明边 与 抽取器对账 | `prompts:check-handoff` / `:strict` |
| `check-core-fields-sync.ts` | 产出字段 与 core fields 一致性 | `prompts:fields-sync:check` |
| `check-payload-prefix-stability.ts` | 稳定键前置护栏（KV 前缀缓存）；strict 需真实遥测，缺任一 skill 样本即失败，不随空库 `prompts:check:all` 执行 | `prompts:payload-prefix:check[:strict]` |
| `check-skills-file.ts` | Skill 注册表 `prompts/skills.yaml` 全量门禁 | `prompts:skills:check` |
| `check-yaml-vocabulary.ts` | YAML 词表一致性 | `prompts:yaml:check` |
| `check-data-source.ts` | `dataSource` 声明校验 | `prompts:data-source:check` |
| `check-retired-skill-lists.ts` | 退役名单不变量（防双名单漂移） | `retired:check` |
| `lint-prompts.ts` | 提示词 lint | `prompts:lint` |
| `field-routing-drift-probe.ts --check` | 字段路由漂移探测 | `prompts:drift-check` |
| `check-llm-call-boundary.ts` | LLM 调用边界 | `llm:calls:check` |
| `check-constants-provenance.ts` | 常量出处 | `constants:check` |
| `check-prompt-runtime-contract-metadata-parity.ts` | 运行时契约元数据 parity | `prompts:runtime-contract:check` |
| `check-route-db-boundary.mjs`（在 `backend/scripts/`） | 路由层不得直连 DB | `boundaries:check`（`--update` 仅允许收缩） |
| `check-telemetry-db-boundary.mjs`（在 `backend/scripts/`） | 业务/脚本/工具层不得用主库直连遥测三表 | `telemetry:boundary:check` / `:selftest` |
| `check-schema-sync.mjs`（在 `backend/scripts/`） | 主库与遥测库重复遥测表结构一致 | `schema:sync:check` / `:selftest` |
| `check-services-layering.mjs`（在 `backend/scripts/`） | 目录反向依赖与单文件体积棘轮 | `layering:check` / `:selftest`（`--update` 只许收缩） |
| `check-service-domain-coupling.mjs`（在 `backend/scripts/`） | services 域间 runtime import 只降不增 | `domain-coupling:check` / `:update` |
| `check-skills-services-coupling.mjs`（在 `backend/scripts/`） | skills 与 services 跨层 runtime/type-only 引用棘轮 | `skills-coupling:check` / `:update` |
| `check-field-lineage.ts` | `field-lineage.yaml` 真源与 TS 兜底表一致且 skillId 活跃 | `prompts:lineage:check` |
| `check-route-skill-coupling.mjs`（在 `backend/scripts/`） | 路由层直接 import skills 的存量按文件冻结、只降不增 | `route-skill-coupling:check` / `:update` |

> 注：上表中若干门禁（constants / core-fields-sync / core-hash-parity / yaml-vocabulary / runtime-contract / agent-snapshots）的核心实现位于 `backend/src/services/prompt-manifest/`，脚本作为 CLI 入口调用。

### 3.2 只读审计（`audit-*`，安全只读）

`audit-churn-signals`（休眠/流失分档）· `audit-degradation-rate`（降级率 DNR）· `audit-difficulty --mode={ledger,fairness,cohorts}`（难度台账/个体公平/分层公平）· `audit-topology --mode={handoff,field-hit}`（编排交接边用量 / 字段运行时命中率·死字段）· `audit-learning-metrics-scale`（指标量纲）· `audit-retention-curve`（保持率×间隔）· `audit-review --mode={loop,quality}`（复习闭环参数 / 选点质量）· `audit-session-cost`（按会话 token 成本）· `audit-skill-latency`（skill 延迟分位）· `audit-checkpoint --mode={band,calibration}`（成功率带 / 阈值校准，`calibration:audit`）· `audit-sensitive-storage`（敏感存储权限，`--apply` 才改）

### 3.3 端到端探针（`probe-*-e2e`，**真模型**）

| 脚本 | 验证内容 |
|---|---|
| `probe-motivation-fields-e2e` | 动机字段 `motivation_signal` / `mi_frames` 落库 |
| `probe-replan-payload-e2e` | 重规划载荷含评审反馈 + 旧路径 |
| `probe-stage-e2e` | stage 节点（materials 单一投递 / 无资料不核对） |
| `probe-adjustments-e2e` | 用户「补充说明重新生成」链路 |
| `probe-peer-contract-e2e` / `probe-opening-e2e` | 课堂各 skill |
| `probe-triage-advisory-e2e` | 分诊只落库 |
| `probe-material-{upload,path-e2e,teaching-turn,learn-wiring}` | 附件 → 路径 → 任务 → 课堂 全链 |
| `probe-teaching-visual-courses` | 教学配图时机（逐节真实开课） |
| `probe-refactor-cross-size` | 跨体量路径生成（6 例：单点操作→整科；校验阶段/任务数、学时=任务分钟、`codeOverrides` 留痕） |
| `probe-classroom-advance-trace` | 课堂阶段推进原因码落库（真实开课 N 回合，校验 `advanceCounts` / `lastAdvance` / `advances` 时间线） |
| `probe-session-eval-shadow` | 会话评估影子（真实数据，不调 LLM） |

> 探针共同设计：**走生产入口** + **只读或可清理**（`--keep` 控制是否保留数据）。

### 3.4 数据维护（默认 dry-run）

`memory-maintenance --mode={misconceptions,dedupe,kt-ghost}`（误解台账归并 / 按归一键合并痕迹 / KT 幽灵痕）· `skills-maintenance --mode={orphans,retired}`（注册表僵尸行 / 退役 skill 残留）· `kc-maintenance --mode=annotation`（用当前已发布契约重跑既有路径，默认拒绝重跑有痕迹的路径；默认 dry-run）· `kc-maintenance --mode=retry-sample`（受控批量重跑 path-kc-mapping：`--ids`/`--log` 必填，上限 100 条，可断点续跑）· `teaching-storage-reclaim`（调试信封/双份存储回收）

> 两条 `--mode` 都默认 dry-run，`--apply` 才写库；`skills-maintenance --mode=retired --apply` 须在服务停机时执行。

> 历史一次性迁移/回填脚本（`backfill-*`、`cleanup-old-learning-data`、`repair-learning-metric-scale`、`kc-identity-migrate` 等）已于 2026-12-08 退役；需要时从 git 历史取回。

### 3.5 离线评测

`eval-path-review`（真实路径跑 `path-reviewer`，`--replan` 可 dry 跑重规划）· `eval-goal-material --mode={gate,ingest,packing,retrieval,answerability}`（goal 资料门/落库/打包/检索/可答性，共用语料缓存）· `referee --mode={judge,export-md}`（mini-batch 课堂逐节裁决 / 逐轮导出 Markdown）· `eval-concept-load`（LLM 概念负荷档位评测）· `eval-goal-web --mode={finalturn,multiturn}`（goal 联网 A/B）· `eval-material-ab --mode={semantic,path-pack}`（资料语义层 A/B 对照）· `eval-material-semantic`（资料语义层回归，`material:semantic:eval`）· `eval-systemone --eval={cognition,triage,triage-v2}`（外部模型离线对照）· `eval-decision --eval={wholeflow,kc-promotion}`（决策模型离线评测）· `offline-eval/run.mjs --target=classroom|path|all`（课堂/路径 LLM 判读统一入口，`--selftest` 不调模型）

### 3.6 运维 / 数据库

| 脚本 | 说明 |
|---|---|
| `prune-virtual-learners.ts` | 清理临时 VL；`--apply` 前**自动备份**；保留 `builtin_*@preset.local` |
| `wake-hanging-sessions.ts` | 收束悬挂会话（默认只列，`--apply` 才走 `SessionFinalizationService`） |
| `terminate-stuck.mjs` | 注意：应急强杀：直写 `virtual_sessions` / 删租约，绕过收束状态机；必须带 `--force`，常态优先用 `wake-hanging-sessions.ts` |
| `purge-soft-deleted-users.ts` | 物理删除已软删用户（默认只统计，`--apply` 才删除） |
| `database:vacuum`（`operations/database-vacuum.cli.js`） | SQLite 空间回收（main+system，配置 `TELEMETRY_DATABASE_URL` 时含 telemetry；`--confirm-quiesced`、VACUUM 后 `quick_check`） |
| `migrate-database-secrets.ts --mode={db,mcp}` | 密钥迁移（db = 数据库各表，mcp = `config/mcp.json`；默认 audit） |
| `telemetry:migrate:deploy` / `migrate-telemetry-db.ts` | 遥测库结构由 `prisma/telemetry` 迁移管理（deploy 为纯 JS `scripts/deploy-telemetry-schema.js`，Docker runtime 可直接执行）；后者只做历史数据搬迁（默认 dry-run） |
| `adopt-prisma-baseline.ts` / `verify-prisma-clean-replay.ts` | Prisma baseline 采纳 / 干净重放 |
| `audit-sensitive-storage.ts --apply` | 权限审计 / 修复 |

### 3.7 提示词工程

| 脚本 | 说明 |
|---|---|
| `ensure-core-agent-prompts.ts` | `--sync` / `--bootstrap` / `--backfill`（= `prompts:sync` 等）；读 `core.yaml` 内存编译后写 DB |
| `sync-one-prompt.ts` | 单点同步一个 agent 的提示词（默认 dry-run，`--write` 才写 DB；`backend/scripts/`，无 npm 入口） |
| `refresh-call-site-anchors.ts` | 重算 `check-data-source.ts` 的 `CALL_SITE_MANIFEST` 行号锚点；`--verify` 只报漂移（无 npm 入口） |
| `seed-field-routings.ts` | 字段路由三表 seed（CI / 手动） |
| `field-routing-orchestration-sync.ts` | 编排文件 → 三表全量对账 upsert |
| `generate-agent-snapshots.ts --check` / `generate-agents-self-intro.ts` | 生成 `prompts/agent-snapshots.md` / `AGENTS_SELF_INTRO.md` |
| `check-material-collector.ts` | `material-collector` 真跑冒烟（真实 search / fetch / LLM；`npm run material:check`） |
| `export-material-demo.ts` | 附件→路径→任务→课堂 导出为自包含 HTML |
| `verify-kv-prefix-cache.ts` | 连调 goal 3 次验证 TTFT 与缓存命中 |

### 3.8 外挂能力冒烟与资料语义层评测

- **外挂能力冒烟**：`check-web-search`（`search:check`）· `check-web-fetch`（`fetch:check`）· `check-embedding`（`embedding:check`）· `check-mcp-client`（`mcp:check`）
- **资料语义层评测**：
  - `eval-material-semantic.ts`（`material:semantic:eval`）：真机评测（单/跨资料召回、rerank 精排、代表采样、开关降级、分块健全性），资料写临时目录，不污染用户数据。
  - `audit-material-semantic.ts`（`material:semantic:audit`）：只读审计真实资料库（静态分块分布扫描 + 抽样嵌入与小节标题召回自检，支持 `--rerank=1`）。

### 3.9 全链验证 / 重放

| 脚本 | 说明 |
|---|---|
| `verify-from-zero.ts` | **从零**验证：新建 VL → 生成路径 → 上课 → 跨天 → 再上课 |
| `simulate-learner-days.ts` | 日期模拟（路径隔离/总负担/信号区分可回归断言） |
| `simulate-learner-e2e.ts` | 端到端跑数 harness（见 §2） |
| `replay-path-planning.ts` | **只重放 path 一步**（复用历史 Goal 产出，跳过 Goal 对话）；只读、不落库 |
| `trigger-path-generation.ts` | 触发一次完整路径生成（生产同款函数） |
| `verify-warmup-loop.ts` / `verify-concept-dualwrite.ts` | 温故闭环 / 概念双写 |
| `verify-orchestration-{edit-side,http}.ts` | 编排编辑侧（进程内 / HTTP） |

### 3.10 前端 / 设计系统

`frontend/scripts/wf-token-probe.mjs`（令牌别名解析快照 / `--diff`；`design:tokens`）。

`frontend/scripts/check-token-literals.mjs`（**迁移工具，不进 CI**：统计 `border-radius` / `gap` / `font-size` 等 token 属性的 px 字面量，`--update` 只许收缩基线）。执行口径按 `ADMIN_VISUAL_LAYER_SPEC` §5，由渲染层测试与评审负责，不再设源码文本扫描门禁。

> 2026-12-09：源码文本扫描型守卫（`check-design-system.mjs` / `check-admin-ui-contract.mjs` / `check-admin-typography.mjs` / `check-ui-copy.mjs` 及其基线）已全部移除。它们靠正则匹配 `.vue` 源码字符串，只拦「改动本身」而不验证渲染行为，反而挡住了正常文案与结构改造。界面口径改由渲染层测试与人工走查负责。

教学图审计/评审（产物写 `frontend/figure-out/`，已 gitignore）：`figure-contrast-audit.ts`（调色板 WCAG 对比度）· `figure-geometry-audit.ts`（真实浏览器文字越界/交叠）· `figure-review-html.ts --mode={review,pages,spotcheck,replay,replay-positionline}`（图库评审页 / 逐页截图 / 抽检 / 单图重放 / 位置线 SSR 重放）。六种基础图型的几何/文本基线已收进 `render.test.ts`（CI 守，不再需要手工落 JSON）。

> 这些脚本都要走 vite-node 跑（`npx --yes vite-node@6 scripts/<x>.ts …`，frontend 目录）；仓库不再装 `vite-node` 到 node_modules，旧文档里的 `node node_modules/vite-node/vite-node.mjs` 写法已失效。

---

## 4. 测试分层与新增约定

- **行为 / mount 优先**：能挂组件或用真实 router 驱动的，不写源码字符串锁；静态源码断言只用于「无法挂载但必须钉住接线」的场景。
- **一个页面一个 contract 套件**：同一页面的断言合并进 `<page>.contract.test.ts`，每个场景用独立函数作用域包住，避免 helper/常量重名。
- **门控测试必须可发现**：真实 DB / 真实模型的套件默认 `describe.skip`，通过 npm 入口触发——`npm --prefix backend run test:integration`（`RUN_DB_INTEGRATION_TESTS=1`）与 `test:llm`（`PROFILE_GOLDEN_LLM=1`）。新增门控套件统一复用 `backend/scripts/run-jest-with-env.mjs`。其中 `test:integration` 已由 CI 的 `test-integration` job 承接（真实迁移 + 真实 Prisma），改动相关契约时不用等人工本地跑。**安全默认（2026-12-16）**：仅设 `RUN_DB_INTEGRATION_TESTS=1` 不再放行 `.env` 主库——只有 `DATABASE_URL` 与 `SYSTEM_DATABASE_URL` 都显式给出且不是本地默认 `dev.db`/`system.db`（如 CI 的 `ci-main.db`/`ci-system.db` 或显式隔离库），或显式 `ALLOW_DB_INTEGRATION_ON_MAIN=1`，才在原库地址上跑；否则仍隔离到进程临时库。
- **全新部署自检**：`npm run health:fresh [-- --keep]` 从空库跑三库迁移 → 冷启动 → 管理员登录 → 注册设置首启回退断言（`/api/auth/registration-status` 与 `/api/admin/settings/registration` 均 200）→ 健康中心全绿；临时库与 `WENFLOW_RUNTIME_DIR` 都放在 `backend/prisma/.fresh-health-*`，不碰 `dev.db`/`system.db` 与 `backend/.runtime` 的钥匙环标记。CI 的 `fresh-deploy-health` job 使用同一入口。
- **覆盖率跑分片**：本地使用 `npm --prefix backend run test:coverage:sharded`（默认 3 片串行并合并校验阈值）；单进程 `test:coverage` 供 CI 单分片 job 使用。

---

## 5. 二次开发约定（新增脚本规范）

1. **正式工具 → `backend/src/scripts/`**（TS + `npx ts-node --transpile-only`）。
2. **跑批/演示 → `scripts/`**（`.mjs`，从仓库根 `node` 跑）。
3. **头部必须写清四件事**：用途 / 用法（含示例）/ 参数 / 纪律（是否只读、是否默认 dry-run）。
4. **破坏性操作**：默认 dry-run，`--apply` 才写入；必要时先自动备份（参考 `prune-virtual-learners.ts`）。
5. **临时排查脚本不入库**：绑定具体本地账号/会话的一次性查询脚本不提交进仓库。
6. **常用链路**挂接根 `package.json` 的 `npm run` 别名，方便复用。
7. **敏感与产物不入库**：日志、临时产物、真实教学会话数据均不入库（见 `.gitignore` 与 `SECURITY.md`）。

---

## 6. 附：已有 npm 入口速查

| 命令 | 作用 |
|---|---|
| `npm run dev` | 跨平台开发入口（`scripts/dev-entry.mjs`） |
| `npm run vl:e2e` / `vl:batch-path` / `vl:preset-run` | 虚拟学习者 3 个主入口 |
| `npm run ci:status [-- --branch=develop --runs=5 --logs]` | CI 状态回看 |
| `npm run health:fresh [-- --keep]` | 全新部署健康自检（空库三库迁移 → 冷启动 → 注册设置首启回退断言 → 健康中心全绿；临时 DB 与 runtime 目录均隔离） |
| `npm run security:scan:current` / `:history` | 密钥扫描 |
| `npm run check:quality` / `check:test` / `check:build` / `check` | 与 CI 三个 job 一一对应 |
| `npm --prefix backend run test:coverage:sharded` | 本地后端覆盖率（默认 3 分片，避免单进程 OOM） |
| `npm --prefix backend run test:integration` / `test:llm` | 门控测试：真实 DB（默认隔离到临时库；主库需 `ALLOW_DB_INTEGRATION_ON_MAIN=1`）/ 真实模型 |
| `npm --prefix backend run offline:eval` / `offline:eval:selftest` | 课堂/路径离线判读（真实模型 / 自检） |
| `npm --prefix backend run test:live` / `test:live:plan` | 真实上游 LLM 契约烟测（live / 计划） |
| `npm --prefix backend run test:e2e:live` / `test:e2e:long` | 真实 HTTP 幂等 / 长课收束 E2E（需先启动后端） |
| `npm run prompts:check` | = `prompts:check:all`（提示词门禁串） |
| `npm run prompts:core:check` / `prompts:runtime-contract:check` | core hash / 运行时契约 |
| `npm run prompts:strict-activation:check` | 严格 schema 激活基线（防静默翻转重试率） |
| `npm run prompts:core-schema:check` | 字段契约兼容性（防老日志/老消费者与新声明脱节） |
| `npm run prompts:sync` / `prompts:bootstrap` / `prompts:backfill-core` | 提示词入库（core.yaml → 内存编译 → DB） |
| `npm run prompts:snapshots` / `prompts:self-intro` | 重生成快照 / 自述手册 |
| `npm run pipeline:map` / `pipeline:map:check` | 全管线索引 + 提示词汇编：生成 / 漂移校验 |
| `npm run boundaries:check` | 路由层 DB 边界 |
| `npm run verify:kv-prefix-cache` | KV 前缀缓存验证 |
| `npm run search:check` / `fetch:check` / `embedding:check` / `mcp:check` | 外挂能力冒烟 |
| `npm run material:semantic:eval` | 资料语义层真机评测 |

---

## 相关文档

- [GATE_REGISTRY.md](./GATE_REGISTRY.md)：门禁登记、状态与执行强度、新增门禁流程与反模式
- [SKILL_DEVELOPMENT_GUIDE.md](./SKILL_DEVELOPMENT_GUIDE.md)：新建/改造 Skill 的流程与规格：选型 → scaffold → 接线 → 加字段 → 门禁 → 发布 → 测试
- [CONTRIBUTING.md](../../CONTRIBUTING.md)：开发约定、质量门禁与文档治理规则
- [设计文档索引](../README.md)：全量文档导航与格式约定
