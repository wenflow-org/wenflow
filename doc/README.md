# 设计文档索引

> 收录范围：`doc/` 只收**现行有效**的规范、设计方案、参考资料与结果台账，并且只写结论。
> 过程材料（报告、审计、快照、跑批留痕、设计过程稿）只留本机：`doc/local/` 与 `docs/` 均已被 gitignore，不进仓库。
> 登记约定：新增文档须同时 ①加入根 `.gitignore` 白名单 ②登记本表 ③在标题后写状态头 `> 📌 类型：<活规范｜设计方案｜参考资料｜结果台账>（一句话）`。
> 本文档另附仓库结构与页面地图，作为对外索引，不单独登记为设计文档。

## 总索引

| 文档 | 类型 | 备注 |
|---|---|---|
| SKILL_PROTOCOL_V4.md | 活规范 | Skill 协议 SSOT（core YAML / 内存编译 / 守门） |
| MODEL_GATEWAY_DESIGN.md | 活规范 | 模型网关 SSOT（注册表、路由解析、生成参数、可靠性、传输层） |
| MODEL_SETUP_AND_CONFIG_DESIGN.md | 设计方案 | 从部署到 Skill 细调的模型接入与配置（含插件降级） |
| PROMPT_CACHE_OPTIMIZATION.md | 活规范 | Prompt 缓存与稳定前缀优化 |
| PROMPT_ADJUSTMENT_GUIDE.md | 活规范 | 提示词调整操作指南 |
| SKILL_DEVELOPMENT_GUIDE.md | 活规范 | 新建 / 改造 Skill 指南 |
| AGENT_SKILL_MANUAL.md | 活规范 | Agent / Skill 全景与设计缘由 |
| AGENT_IO_DESIGN_V3.md | 活规范 | 字段路由的概念模型（声明源的规范性定义在 SKILL_PROTOCOL_V4.md §2.6） |
| GOAL_PATH_CLARIFICATION_CONTRACT.md | 活规范 | Goal / Path 澄清契约：字段、服务端门控与 Path 消费方式 |
| PATH_PRODUCTION_REPLAN_CONTRACT.md（.en） | 活规范 | 路径生产与重规划契约 |
| KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md | 活规范 | 概念身份与知识图谱设计 |
| KC_MULTIPATH_AND_LEARNER_SIGNAL_SCOPE.md | 活规范 | 概念多路径与学习者信号作用域 |
| LEARNER_CENTER_AND_STATE_FUSION.md | 活规范 | 学习者中心与状态融合 |
| LEARNER_MODEL_ARCHITECTURE.md（.en） | 活规范 | 学习者模型架构 |
| LEARNER_STATE_REVIEW_DESIGN.md | 设计方案 | 学习者状态诊断层、探针置信更新与校准闭环（表名以代码为准） |
| SESSION_JSON_INCREMENTAL_DESIGN.md | 设计方案 | 会话大 JSON 列（messages / logs）增量化存储与迁移方式 |
| VIRTUAL_LEARNER_DESIGN.md | 活规范 | 虚拟学习者主文档 |
| VIRTUAL_LEARNER_CHAIN.md | 活规范 | 虚拟学习者链路 SoT |
| VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md | 活规范 | 虚拟日期模拟接口契约 |
| VIRTUAL_LEARNER_SIMULATED_DAY_DESIGN.md | 设计方案 | 虚拟日期模拟设计（以实现与契约为准） |
| UPGRADE_DIRECTION_20Q.md | 治理台账 | 20 问的逐条核验、分级结论与升级方向（状态以 §8 为准） |
| EDUCATIONAL_THEORY_MAP.md | 参考资料 | 教育理论地图（文献已核实） |
| DIAGRAM_PEDAGOGY_RESEARCH.md | 参考资料 | 教学图证据分级与图型盘点 |
| MULTIMEDIA_LEARNING_FOUNDATIONS.md | 参考资料 | 教育多媒体学习机制、边界与设计判据 |
| LEARN_STAGE_VISUAL_AIDS_RESEARCH.md | 参考资料 | learn 阶段配图位置与证据调研（2026-10） |
| LEARN_STAGE_VISUAL_PRODUCT_SCAN.md | 参考资料 | learn 阶段配图同类产品实测与差距分析（2026-10） |
| VISUAL_AID_ROUTER_REVIEW.md | 参考资料 | 视觉教具路由外部方案评估（2026-10） |
| ADMIN_TERMINOLOGY_AUDIT.md | 活规范 | 管理端术语 SSOT |
| ADMIN_OPERATIONS_MANUAL.md | 活规范 | 管理端运营操作手册 |
| ADMIN_VISUAL_LAYER_SPEC.md | 活规范 | 管理端视觉规范 |
| ADMIN_COLUMN_WIDTH_SPEC.md | 活规范 | 管理端列宽规范 |
| ADMIN_TABLE_HEADER_SPEC.md | 活规范 | 管理端表头区规范 |
| DEV_SCRIPTS.md | 活规范 | 脚本目录、跑批链路与工具索引 |
| PIPELINE_MAP.md | 生成物 | 场景 → Agent → Prompt 全管线索引（`pipeline:map` 生成，勿手改） |
| PIPELINE_PROMPTS.md | 生成物 | 全部提示词原文汇编（同上） |
| README.md | 索引 | 本文档 |

## 子目录

| 文档 | 类型 | 备注 |
|---|---|---|
| measurement/FROZEN-EXAM-PROTOCOL-2026-10-18.md | 活规范 | 冻结考卷 × 双臂协议：判分 / 教学改动是否有效的对照协议 |
| measurement/PLATFORM-MEASUREMENT-QUALITY-REPORT-2026-10-19.md | 结果台账 | 判分一致性与肯定语护栏效应的测量结果（按协议登记） |
| measurement/OFFLINE_EVAL_DESIGN.md | 活规范 | 课堂离线评审工具的 rubric、运行参数与边界 |
| measurement/frozen-exam-2026-10-18/README.md | 参考资料 | 冻结评判样本集（语料说明） |
| measurement/119/README.md | 参考资料 | 20 例 goal→path 资料引用读数的复算包 |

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
prompts/            File-as-Truth 提示词：core/*.yaml 真源 → 内存编译 → DB（2026-12-01 起无 md 产物）
scripts/            仓库根脚本（跑批 / 巡检 / 演示 / 门禁），索引见 DEV_SCRIPTS.md
virtual-learners/   虚拟学习者语料：presets.yaml + 学习者卡库 cards/
doc/                设计文档总索引（过程材料在 gitignored 的 doc/local/）
.github/workflows/  CI 门禁 quality-check.yml
```

## 页面地图

### 学习者端

落地页 `/` 与 `/vision`，登录 `/login`、注册 `/register`，登录后进入学习台。

学习台五个入口：

| 页面 | 路径 | 说明 |
|------|------|------|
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
