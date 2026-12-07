# 设计文档索引

> 收录范围：`doc/` 只收**现行有效**的规范、设计方案与参考资料。过程材料（报告、审计、调研快照、设计过程稿）留在本机 `doc/local/` 或 `docs/`（已 gitignore，不入库）。

---

## 目录导航

### 1. 核心架构与契约（[architecture/](architecture/)）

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
| [KC_MULTIPATH_AND_LEARNER_SIGNAL_SCOPE.md](architecture/KC_MULTIPATH_AND_LEARNER_SIGNAL_SCOPE.md) | 活规范 | 概念多路径与学习者信号作用域 |
| [LEARNER_CENTER_AND_STATE_FUSION.md](architecture/LEARNER_CENTER_AND_STATE_FUSION.md) | 活规范 | 学习者中心与状态融合（含负荷 / 疲劳 / 状态模型） |
| [LEARNER_MODEL_ARCHITECTURE.md](architecture/LEARNER_MODEL_ARCHITECTURE.md) | 活规范 | 学习者模型架构与快照契约 |
| [LEARNER_STATE_REVIEW_DESIGN.md](architecture/LEARNER_STATE_REVIEW_DESIGN.md) | 设计方案 | 学习者状态诊断层、探针置信更新与校准闭环（表名以代码为准） |

### 2. 开发指南与自动生成物（[guides/](guides/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [SKILL_DEVELOPMENT_GUIDE.md](guides/SKILL_DEVELOPMENT_GUIDE.md) | 活规范 | 新建 / 改造 Skill 指南 |
| [PROMPT_ADJUSTMENT_GUIDE.md](guides/PROMPT_ADJUSTMENT_GUIDE.md) | 活规范 | 提示词调整操作指南 |
| [PROMPT_CACHE_OPTIMIZATION.md](guides/PROMPT_CACHE_OPTIMIZATION.md) | 活规范 | Prompt 缓存与稳定前缀优化 |
| [DEV_SCRIPTS.md](guides/DEV_SCRIPTS.md) | 活规范 | 脚本目录、跑批链路与工具索引 |
| [PIPELINE_MAP.md](PIPELINE_MAP.md) | 生成物 | 场景 → Agent → Prompt 全管线索引（`pipeline:map` 生成，勿手改） |
| [PIPELINE_PROMPTS.md](PIPELINE_PROMPTS.md) | 生成物 | 全部提示词原文汇编（同上） |

### 3. 管理端规范（[admin/](admin/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [ADMIN_OPERATIONS_MANUAL.md](admin/ADMIN_OPERATIONS_MANUAL.md) | 活规范 | 管理端运营操作手册 |
| [ADMIN_VISUAL_LAYER_SPEC.md](admin/ADMIN_VISUAL_LAYER_SPEC.md) | 活规范 | 管理端视觉规范与 Quiet UI 语言 |
| [ADMIN_TERMINOLOGY_AUDIT.md](admin/ADMIN_TERMINOLOGY_AUDIT.md) | 活规范 | 管理端术语 SSOT |
| [ADMIN_TABLE_HEADER_SPEC.md](admin/ADMIN_TABLE_HEADER_SPEC.md) | 活规范 | 管理端表头区规范 |
| [ADMIN_COLUMN_WIDTH_SPEC.md](admin/ADMIN_COLUMN_WIDTH_SPEC.md) | 活规范 | 管理端列宽规范 |

### 4. 虚拟学习者实验室（[virtual-lab/](virtual-lab/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [VIRTUAL_LEARNER_DESIGN.md](virtual-lab/VIRTUAL_LEARNER_DESIGN.md) | 活规范 | 虚拟学习者主文档 |
| [VIRTUAL_LEARNER_CHAIN.md](virtual-lab/VIRTUAL_LEARNER_CHAIN.md) | 活规范 | 虚拟学习者链路 SoT |
| [VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md](virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md) | 活规范 | 虚拟日期模拟接口契约 |
| [VIRTUAL_LEARNER_SIMULATED_DAY_DESIGN.md](virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_DESIGN.md) | 设计方案 | 虚拟日期模拟设计（以实现与契约为准） |

### 5. 教育理论与教学研究（[pedagogy/](pedagogy/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [EDUCATIONAL_THEORY_MAP.md](pedagogy/EDUCATIONAL_THEORY_MAP.md) | 参考资料 | 教育理论地图（文献已核实） |
| [DIAGRAM_PEDAGOGY_RESEARCH.md](pedagogy/DIAGRAM_PEDAGOGY_RESEARCH.md) | 参考资料 | 教学图证据分级与图型盘点 |

### 6. 内容运营与开放专题包（[topic-pack/](topic-pack/)）

| 文档 | 类型 | 说明 |
|---|---|---|
| [TOPIC_PACK_DESIGN.md](topic-pack/TOPIC_PACK_DESIGN.md) | 活规范 | 开放专题包：声明契约、三源资料池、注入链路、验课口径与验收门限 |
| `fixtures/` | 验收素材 | S1–S4 合成教材包（导入即用；canary 词已埋入） |

---

## 仓库结构

```text
backend/            Node.js + Express + TypeScript 后端
  src/
    agents/         独立 Agent 实现（learner-model / simulation）
    skills/         Skill 实现（提示词真源在 prompts/，不在此处硬编码）
    coordinators/   业务流程编排（目标 / 路径 / 教学 / 学习者 / 仿真）
    gateway/        OpenAI 兼容模型网关
    routes/         HTTP 路由（用户端 / 管理端）
    services/       领域服务与数据访问
    virtual-lab/    虚拟学习者实验室
    events/         持久化事件与 outbox
    scripts/        正式工具：门禁 / 只读审计 / 探针 / 回填 / 运维
  prisma/           主库 schema 与 migrations；system/ 为 System DB
frontend/           Vue 3 + TypeScript + Vite 前端
  src/
    views/v2/             学习者端页面
    views/admin-redesign/ 管理端页面与场景清单 manifest.ts
    components/mk/        管理端共享原语（MkKpi / MkRowList / MkDistBand …）
    api/ · stores/ · router/ · composables/
prompts/            File-as-Truth 提示词：core/*.yaml 真源 → 内存编译 → DB（无 md 产物）
scripts/            仓库根脚本（跑批 / 巡检 / 演示 / 门禁），索引见 guides/DEV_SCRIPTS.md
virtual-learners/   虚拟学习者语料：presets.yaml + 学习者卡库 cards/
doc/                设计文档索引（本目录）
.github/workflows/  CI 门禁 quality-check.yml
```

## 页面地图

### 学习者端

落地页 `/` 与 `/vision`，登录 `/login`、注册 `/register`，登录后进入学习台。

学习台五个入口：

| 页面 | 路径 | 说明 |
|---|---|---|
| 学习台 | `/dashboard` | 今日行动、路径进度、连续学习天数 |
| 目标规划 | `/goal-conversation` | 多轮对话澄清真实目标 |
| 学习路径 | `/learning-paths` | 路径列表与进度 |
| 知识图谱 | `/knowledge-map` | 全部路径的知识聚合视图（学习页内只看当前路径） |
| 学习状态 | `/learning-state` | 学习负荷、学习疲劳与掌握进度 |

核心学习流：注册 / 登录 → `/onboarding` 引导 → `/goal-conversation` 澄清目标 → 用户确认后生成路径 → `/learning-paths` → `/learning-path/:id` 路径详情 → `/learn/:taskId` 回合式学习 → `/learn/:taskId/evaluation/:sessionId` 课后评估。

个人中心在 `/user/*`：账户、设置（含 API 接入）、调用日志、成就、学习历史；页内还可进「资料库」（`/library`，上传学某课 / 学某书的资料供课堂引用）。

### 管理端

管理后台在 `/admin`，数据全部来自真实 API：每次调用的 Token 成本、模型耗时、Agent 执行链路与重试时间线都能在这里查到。侧栏分五组，另有一个置顶的平台总览：

- **运营**：运营中心（反馈、成就、公告、站内通知）、系统设置（模型与接入、数据导出、会话安全、访问与注册）、用户账号
- **学习**：目标对话、学习路径、教学会话、学习状态、复习积压
- **仿真**：虚拟学习者、会话评审报告、学习者卡库
- **Skill**：字段流转、Skill 目录、插件
- **观测与排查**：执行日志、审计日志、成本分析、健康中心

页面清单以 [`manifest.ts`](../frontend/src/views/admin-redesign/manifest.ts) 为准；页面新增、下线与旧链接重定向的历史见 [`CHANGELOG.md`](../CHANGELOG.md)。
