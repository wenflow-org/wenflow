# 设计文档索引

> 类型：索引导航（doc/ 全量文档的分类导航、推荐阅读路径与仓库结构地图）
> 摘要：`doc/` 只收现行有效的规范、设计方案与参考资料；本页是唯一入口，按「读者任务」和「文档类型」两个维度组织，每篇文档在此登记且仅登记一次。

> 收录范围：`doc/` 只收**现行有效**的规范、设计方案与参考资料。过程材料（报告、审计、调研快照、设计过程稿、路线图与积压清单）留在本机 `doc/local/`、`docs/` 或 `doc/architecture/REFACTOR_*.md`（已 gitignore，不入库）。新增文档须满足 [CONTRIBUTING.md 附录 A](../CONTRIBUTING.md) 的格式要求，并由 `npm run docs:format:check` 校验。

---

## 1. 按读者任务找文档

| 我要…… | 先看 | 再往深读 |
|---|---|---|
| 快速跑起来 / 部署 | [仓库 README](../README.md) · [部署指南](../DEPLOYMENT.md) | 2.2 的 DEV_SCRIPTS（脚本与跑批） |
| 用 AI 辅助二开 / 快速了解边界 | [AGENTS.md](../AGENTS.md) | 2.1 的 FREEZE_BASELINE、DECISION_LEDGER |
| 新建或改造一个 Skill | 2.2 的 SKILL_DEVELOPMENT_GUIDE | 2.1 的 AGENT_SKILL_MANUAL、SKILL_PROTOCOL_V4 |
| 调整提示词 | 2.2 的 PROMPT_ADJUSTMENT_GUIDE | 2.2 的 PROMPT_CACHE_OPTIMIZATION、2.1 的 MODEL_GATEWAY_DESIGN |
| 用学习端 / 给学习者做支持 | 2.2 的 USER_MANUAL（学习者使用手册） | 2.3 的 ADMIN_OPERATIONS_MANUAL |
| 懂教学链路与学习者模型 | 2.1 的 LEARNER_MODEL_ARCHITECTURE | 2.1 的 LEARNER_STATE_AND_EVALUATION、GOAL_PATH_CLARIFICATION_CONTRACT |
| 改管理后台 | 2.3 的 ADMIN_OPERATIONS_MANUAL | 2.3 的 ADMIN_VISUAL_LAYER_SPEC |
| 查环境变量 | 2.3 的 ENVIRONMENT_VARIABLES | [部署指南](../DEPLOYMENT.md) |
| 用虚拟学习者做评测 | 2.4 的 VIRTUAL_LEARNER_DESIGN | 2.4 的 VIRTUAL_LEARNER_CHAIN、VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT |
| 找教育学依据 | 2.5 的 EDUCATIONAL_THEORY_MAP | 2.5 的 DIAGRAM_PEDAGOGY_RESEARCH |
| 查封板基线、冻结债务与变更控制 | 2.1 的 FREEZE_BASELINE | 2.1 的 DECISION_LEDGER |

## 2. 按文档类型浏览

### 2.1 核心架构与契约（[architecture/](architecture/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [SKILL_PROTOCOL_V4.md](architecture/SKILL_PROTOCOL_V4.md) | 活规范 | Skill 协议 SSOT（`prompts/core/*.yaml` / 内存编译 / 字段路由与守门） |
| [AGENT_SKILL_MANUAL.md](architecture/AGENT_SKILL_MANUAL.md) | 活规范 | Agent / Skill 全景与设计缘由 |
| [LLM_GUARDRAIL_AND_DECISION_POLICY.md](architecture/LLM_GUARDRAIL_AND_DECISION_POLICY.md) | 活规范 | LLM 门禁与决策模型架构规范（四层边界、红线与微模型实验流程） |
| [CORE_PROTOCOL_INVARIANTS.md](architecture/CORE_PROTOCOL_INVARIANTS.md) | 活规范 | 核心协议与领域不变量清单（含属性测试索引与已修复反例） |
| [MODEL_GATEWAY_DESIGN.md](architecture/MODEL_GATEWAY_DESIGN.md) | 活规范 | 模型网关 SSOT（注册表、路由解析、生成参数、可靠性与传输层） |
| [GOAL_PATH_CLARIFICATION_CONTRACT.md](architecture/GOAL_PATH_CLARIFICATION_CONTRACT.md) | 活规范 | Goal / Path 澄清契约：字段、服务端门控与 Path 消费方式 |
| [PATH_PRODUCTION_REPLAN_CONTRACT.md](architecture/PATH_PRODUCTION_REPLAN_CONTRACT.md) | 活规范 | 路径生产与重规划契约 |
| [KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md](architecture/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md) | 活规范 | 概念身份与知识图谱设计 |
| [LEARNER_MODEL_ARCHITECTURE.md](architecture/LEARNER_MODEL_ARCHITECTURE.md) | 活规范 | 学习者模型架构、快照契约与多路径信号作用域 |
| [LEARNER_STATE_AND_EVALUATION.md](architecture/LEARNER_STATE_AND_EVALUATION.md) | 活规范 | 学习者状态融合、负荷/疲劳模型、诊断层、BKT 与校准闭环 |
| [PEDAGOGICAL_ROUTING_DESIGN.md](architecture/PEDAGOGICAL_ROUTING_DESIGN.md) | 设计方案 | 基于四大 Agent 现状与前置决策模型的教学动态路由实施路径（含 T0/T1/T2 时间线切分与 Skill 模型分层） |
| [FREEZE_BASELINE.md](architecture/FREEZE_BASELINE.md) | 活规范 | v0.4.0 结构冻结证书：基线事实、冻结债务（SCC / 反向依赖 / DB 白名单 / 大文件）与变更控制 |
| [DECISION_LEDGER.md](architecture/DECISION_LEDGER.md) | 结果台账 | v0.4.0 封板拍板、历史决议作废/确认与发布待办 |

### 2.2 开发指南与自动生成物（[guides/](guides/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [USER_MANUAL.md](guides/USER_MANUAL.md) | 活规范 | C 端学习者使用手册：目标规划、学习路径、课堂、课后反馈、学习状态与个人中心 |
| [SKILL_DEVELOPMENT_GUIDE.md](guides/SKILL_DEVELOPMENT_GUIDE.md) | 活规范 | 新建 / 改造 Skill 指南 |
| [PROMPT_ADJUSTMENT_GUIDE.md](guides/PROMPT_ADJUSTMENT_GUIDE.md) | 活规范 | 提示词调整操作指南 |
| [PROMPT_CACHE_OPTIMIZATION.md](guides/PROMPT_CACHE_OPTIMIZATION.md) | 活规范 | Prompt 缓存与稳定前缀优化 |
| [DEV_SCRIPTS.md](guides/DEV_SCRIPTS.md) | 活规范 | 脚本目录、跑批链路与工具索引 |
| [PIPELINE_MAP.md](PIPELINE_MAP.md) | 生成物 | 场景 → Agent → Prompt 全管线索引（`pipeline:map` 生成，勿手改；机器可读版为 [pipeline-map.json](pipeline-map.json)） |
| [PIPELINE_PROMPTS.md](PIPELINE_PROMPTS.md) | 生成物 | 全部提示词原文汇编（同上） |

### 2.3 管理端规范（[admin/](admin/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [ADMIN_OPERATIONS_MANUAL.md](admin/ADMIN_OPERATIONS_MANUAL.md) | 活规范 | 管理端运营操作手册 |
| [ADMIN_VISUAL_LAYER_SPEC.md](admin/ADMIN_VISUAL_LAYER_SPEC.md) | 活规范 | 管理端视觉规范、Quiet UI 语言、表格列宽与列头守卫 |
| [ENVIRONMENT_VARIABLES.md](admin/ENVIRONMENT_VARIABLES.md) | 活规范 | 生产代码读取但未进 `.env.example` 的运行期开关（含危险开关与行为开关分级） |

### 2.4 虚拟学习者实验室（[virtual-lab/](virtual-lab/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [VIRTUAL_LEARNER_DESIGN.md](virtual-lab/VIRTUAL_LEARNER_DESIGN.md) | 活规范 | 虚拟学习者主文档 |
| [VIRTUAL_LEARNER_CHAIN.md](virtual-lab/VIRTUAL_LEARNER_CHAIN.md) | 活规范 | 虚拟学习者链路 SoT |
| [VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md](virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md) | 活规范 | 虚拟日期模拟接口契约（含技能时间感知与负担评估矩阵） |

### 2.5 教育理论与教学研究（[pedagogy/](pedagogy/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [EDUCATIONAL_THEORY_MAP.md](pedagogy/EDUCATIONAL_THEORY_MAP.md) | 参考资料 | 教育理论地图（文献已核实） |
| [PEDAGOGY_BLINDSPOT_ATLAS.md](pedagogy/PEDAGOGY_BLINDSPOT_ATLAS.md) | 参考资料 | 领域探索过程资料与跨学科育人盲区查漏字典（45 条速查、12 条原典映射与冲突体检） |
| [DIAGRAM_PEDAGOGY_RESEARCH.md](pedagogy/DIAGRAM_PEDAGOGY_RESEARCH.md) | 参考资料 | 教学图证据分级与图型盘点 |

### 2.6 内容运营与开放专题包（[topic-pack/](topic-pack/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [TOPIC_PACK_DESIGN.md](topic-pack/TOPIC_PACK_DESIGN.md) | 活规范 | 开放专题包：声明契约、三源资料池、注入链路、验课口径与验收门限 |
| `fixtures/` | 验收素材 | S1–S4 合成教材包（导入即用；canary 词已埋入） |

## 3. 文档格式约定

所有 `doc/` 下的手写文档遵循同一套骨架，由 `npm run docs:format:check` 强制校验：

```text
# 标题

> 类型：<活规范|设计方案|参考资料|结果台账|生成物|索引导航>（一句话）｜索引见 [doc/README.md](../README.md)。
> 摘要：1–3 句结论，读者只看这一行也知道本文回答什么。

## 1. 一级章节（阿拉伯数字连续编号，附录用「## 附录 A：标题」）
### 1.1 二级章节

## 相关文档
- [相邻文档](相对路径)：为什么相关
```

规则细节与类型定义见 [CONTRIBUTING.md 附录 A](../CONTRIBUTING.md)；自动生成物（`PIPELINE_MAP.md`、`PIPELINE_PROMPTS.md`）由 `pipeline:map` 生成，不套正文结构规则。

## 4. 仓库结构

```text
AGENTS.md           面向 AI Coding Agent 与二开开发者的一页导航
packages/
  contracts/        前后端共享类型与契约包（@wenflow/contracts）
backend/            Node.js + Express + TypeScript 后端
  src/
    agents/         独立 Agent 实现（learner-model / simulation）
    skills/         Skill 实现（提示词真源在 prompts/，不在此处硬编码）
    coordinators/   业务流程编排（目标 / 路径 / 教学 / 学习者 / 仿真）
    gateway/        OpenAI 兼容模型网关
    routes/         HTTP 路由（用户端 / 管理端）
    services/       领域服务与数据访问
    core/           跨层基础协议（错误/校验/时钟/租约/共享 HTTP 工具）
    modules/virtual-lab/ 虚拟学习者实验室（仿真域物理隔离模块）
    events/         持久化事件与 outbox
    scripts/        正式工具：门禁 / 只读审计 / 探针 / 回填 / 运维
  prisma/           主库 schema 与 migrations；system/ 为 System DB
frontend/           Vue 3 + TypeScript + Vite 前端
  src/
    views/learner/             学习者端页面
    views/admin/ 管理端页面与场景清单 manifest.ts
    components/mk/        管理端共享原语（MkKpi / MkRowList / MkDistBand …）
    api/ · stores/ · router/ · composables/
prompts/            File-as-Truth 提示词：core/*.yaml 真源 → 内存编译 → DB
scripts/            仓库根脚本（跑批 / 巡检 / 演示 / 门禁），索引见 guides/DEV_SCRIPTS.md
virtual-learners/   虚拟学习者语料：presets.yaml + 学习者卡库 cards/
doc/                设计文档索引（本目录）
.github/workflows/  CI 门禁 quality-check.yml 与镜像门禁 docker-build.yml
```

## 5. 页面地图

### 5.1 学习者端

落地页 `/` 与 `/vision`，登录 `/login`、注册 `/register`、找回密码 `/reset-password`，登录后进入学习台。

学习台五个入口：

| 页面 | 路径 | 说明 |
|---|---|---|
| 学习台 | `/dashboard` | 今日行动、路径进度、连续学习天数 |
| 目标规划 | `/goal-conversation` | 多轮对话澄清真实目标 |
| 学习路径 | `/learning-paths` | 路径列表与进度 |
| 知识图谱 | `/knowledge-map` | 全部路径的知识聚合视图（学习页内只看当前路径） |
| 学习状态 | `/learning-state` | 学习负荷、学习疲劳与掌握进度 |

核心学习流：注册 / 登录 → `/onboarding` 引导 → `/goal-conversation` 澄清目标 → 用户确认后生成路径 → `/learning-paths` → `/learning-path/:id` 路径详情 → `/learn/:taskId` 回合式学习 → `/learn/:taskId/evaluation/:sessionId` 课后评估。

个人中心在 `/user/*`：账户、成就、学习历史、设置（账号安全：修改密码、停用账号）；头像菜单与账户页还可进「资料库」（`/library`，上传学习资料供目标规划挂载与课堂引用）。学员端不提供 API 接入、MCP 工具与调用日志入口。

### 5.2 管理端

管理后台在 `/admin`，数据全部来自真实 API：每次调用的 Token 成本、模型耗时、Agent 执行链路与重试时间线都能在这里查到。侧栏有两个置顶入口（**平台总览**、**运营中心**）及五个业务分组（另在顶栏帮助入口提供「运营术语表」）：

- **学习业务**：目标对话、学习路径、教学会话、学习状态、复习积压
- **仿真评测**：学习者卡库、虚拟学习者、会话评审报告
- **引擎编排**：字段流转、Skill 目录
- **观测排查**：健康中心、执行日志、成本分析
- **系统与安全**：用户账号、审计日志、系统设置（5 个页签：模型与外部接入（联网搜索并入本页「外部检索」）、数据导出、会话安全、访问与安全、运维工具（后台任务队列重排/取消、结算失败人工重试））

页面清单以 [`manifest.ts`](../frontend/src/views/admin/manifest.ts) 为准；页面新增、下线与旧链接重定向的历史见 [`CHANGELOG.md`](../CHANGELOG.md)。
