# WenFlow 问流

**先说清你想解决的事，再开始学习。**

WenFlow（问流）是一款开源、可自托管的 AI 原生学习平台。它不设预置课程和固定题库，而是从你当下想解决的具体问题出发，经过目标澄清、路径规划、带随堂白板的回合式教学，把掌握证据、遗忘曲线复习与学习负荷调控串成一个完整闭环。

[![Demo](https://img.shields.io/badge/demo-wenflow.org-2563eb.svg)](https://wenflow.org)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml/badge.svg?branch=main)](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml)

[English](README_EN.md) · 中文 · [设计思路](#为什么要做-wenflow) · [工作流程](#工作流程) · [快速开始](#快速开始) · [架构与文档](#架构与文档)

> 在线体验：[wenflow.org](https://wenflow.org) · [设计愿景](https://wenflow.org/vision)。Demo 站点仅用于功能体验，账号与数据会定期清理，请勿存放重要信息。

---

## 为什么要做 WenFlow

AI 已经把“获取知识”和“拿到答案”的成本压得很低，但真正把人卡住的，往往不是找不到资料：

- **直接找通用 AI 聊**：聊的时候很容易产生“我都看懂了”的错觉，合上对话框面对真问题时依然用不出来；目标边界、学习节奏、阶段检验和后续复习也全得靠自己记、自己推。
- **按传统网课或书单学**：一上来先囤课、列书单，通用大纲和自己眼下的真实场景错位，往往学不到一半就因为太枯燥或用不上而停下来；或者前两天用力过猛，后面直接放弃。

因此，WenFlow 把关注点放在**那些无法直接外包给 AI 代劳、需要你自己建立底层认知和独立判断的问题**（比如业务决策、复杂领域入门、教育与沟通等），并在产品上做了几项明确取舍：

1. **先问清问题，再生成路径**：不假设你一上来就有完整计划，也不给你塞通用课表；通过多轮追问明确背景、边界、验收标准和每天可用时间，确认后再拆成阶段任务。
2. **用回合式课堂替代自由聊天框**：每节课按「进入 → 学习 → 梳理 → 应用 → 检查 → 完成」的阶段推进，随堂白板会跟着讲解节奏展开结构化对照与关系图；一旦发现卡住，系统会切换讲法或补足前置概念，而不是一直顺着往下讲。
3. **把复习和疲劳算进系统里**：课后将掌握度写回学习者模型，薄弱点按 **FSRS-6** 遗忘曲线重新安排回顾；同时按日追踪学习负荷与疲劳趋势，状态透支时主动提示放缓节奏或改做轻量巩固。

| 维度 | 通用 AI 助手 | WenFlow |
|---|---|---|
| **目标界定** | 需要自己想清楚范围、前提和完成标准 | 多轮追问收敛边界与验收标准，确认后才进入路径规划 |
| **学习路径** | 计划靠自己整理和督促推进 | 动态生成分阶段路径与今日可执行任务，后续按表现重排 |
| **课堂机制** | 单轮问答，默认不检验是否真会用 | 回合式教学 + 动态白板，含算式复算、防剧透与随堂检验护栏 |
| **记忆与复习** | 默认不追踪跨会话的薄弱点 | 沉淀概念掌握证据，薄弱点在后续课程衔接，并按遗忘曲线安排复习 |
| **节奏控制** | 不感知学习强度与疲劳变化 | 结合负荷与疲劳状态调节推进速度，避免前期透支后放弃 |

---

## 工作流程

### 1. 从一句话到一个完整学习闭环

以「做产品用户研究时，想弄懂用户为什么会做出不划算的选择，先搭一张机制判别地图」为例，整个过程分四步走完：

| ① 目标澄清与方案确认（目标规划） | ② 动态阶段路径（学习路径） |
|---|---|
| ![目标澄清与方案确认：学情画像与方向大纲确认弹窗](doc/images/goal-clarification-2026-12.png) | ![学习路径：6 个阶段，首阶段 2 节课已备好](doc/images/learning-path-2026-12.png) |
| ③ 回合式课堂与白板（学习台） | ④ 负荷、疲劳与复习调控（学习状态） |
| ![课堂白板：随讲解展开的结构化对照](doc/images/round-based-learning-2026-12.png) | ![学习状态：学习负荷、学习疲劳与整体状态趋势](doc/images/learning-state-2026-12.png) |

1. **目标澄清**：不急着开讲，先通过对话把动机、已有基础和每天能抽出的时间对齐，形成左侧学情画像；大纲成形后在弹窗核对预计产出与方向拆分，确认后才触发路径生成。
2. **阶段路径**：首阶段直接生成可执行课节（支持开课前微调任务），后续阶段保留骨架并在前序完成后结合实际掌握情况动态解锁或重排。
3. **回合式课堂与白板**：课堂按步骤推进讲解与随堂提问，正文支持结构化字段实时流式输出，左侧白板异步按教学意图分步展开对照表或因果图；内置算式复算、检查点与课末独立终检（抗同构出题）以及高风险回合延迟流式防泄题/泄答案守卫，课后也可开启「延伸学」继续追问深挖。
4. **状态评估与反馈**：学完自动生成课后学习反馈与下一步重排建议（加速推进或放慢巩固），并将掌握证据写回个人画像和 FSRS-6 复习队列，在学习状态页结合近 7 天负荷/疲劳趋势给出当日安排建议。

<details>
<summary>查看截图：课后学习反馈与下一步建议</summary>

![课后学习反馈：汇总知识点掌握、主题总结与下一步建议](doc/images/learning-loop-overview-2026-12.png)

</details>

### 2. 资料库、多模型路由与可观测后台

- **个人资料库（`/library`）**：支持上传课程讲义或专业书籍，切块后建立向量索引（Embedding + Rerank 语义重排），教学时自动检索并引用对应阶段的原文段落。
- **平台方向与专题包（B 端运营）**：可在运营中心划定平台主方向或开放专题包，配置受众与边界声明、专属资料池与入口链接，支持一键虚拟学习者验课后再上线；学习者端无感绑定，自动以专题资料为底座开展教学。
- **多模型与外部接入**：统一 OpenAI 兼容网关，支持对话 / 向量 / 重排三类模型槽位、平台级单默认模型（管理台统一配置）、结构化输出与思考模式控制；外部接入支持联网搜索与网页抓取（系统设置 → 模型与外部接入）。
- **管理与仿真后台（`/admin`）**：独立可观测控制台，数据全部来自真实 API，涵盖平台总览、Token 成本分析、Agent 执行链路与审计日志、字段流转与字段血缘、Prompt / Skill 版本 A/B 实验、运维工具（后台任务重排/取消、结算失败重试），以及**虚拟学习者实验室**（内置可按需加载的 60 张学习者源卡 / 56 张可运行卡、跨日仿真与独立 LLM 裁判）。

<details>
<summary>查看截图：管理后台（/admin）平台总览</summary>

![管理后台平台总览：教学闭环、Skill 调用量与待处理告警](doc/images/admin-overview-2026-12.png)

</details>

---

## 快速开始

只需一个兼容 OpenAI 协议的 API Key 即可启动。系统默认按 [DeepSeek](https://platform.deepseek.com/) 配置（默认模型 `deepseek-flash`，另登记可选模型 `deepseek-v4-pro`），管理员可在后台切换至任意兼容供应商并配置默认模型。

### Docker 部署（Linux / macOS）

```bash
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
./docker-start.sh
```

首次运行只需确认管理后台登录口令（留空可自动生成强口令）与端口，**支持不填 API Key 直接启动**：启动后登录 [http://localhost/admin](http://localhost/admin)，在后台欢迎引导中填写模型地址与密钥即可。

容器内模型供应商与 MCP 配置持久化在数据卷的 `/app/data/config`（首次启动从镜像内 `/app/config` 种子化，已有文件不覆盖），重建容器不会丢失；详见 [DEPLOYMENT.md](DEPLOYMENT.md)。

### 本地开发（Windows / Linux / macOS）

环境要求：**Node.js >= 22.23.4**（可通过 `node -v` 确认）。

```bash
# 1) 克隆仓库并安装依赖（请使用 npm ci，勿用 npm install）
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
npm ci && npm --prefix packages/contracts ci && npm --prefix backend ci && npm --prefix frontend ci

# 2) 一键启动（自动生成 backend/.env 密钥、建库迁移、同步 Prompt 并拉起服务）
npm run dev
```

支持**无 Key 零配置启动**：如果尚未配置模型密钥，启动后会自动弹出管理后台登录入口（默认开发管理员账号密码会打印在终端中）。登录后按首页引导填入模型接口地址与 API Key 并选择默认模型，即可前往学习端开始使用。

> 如需在启动前预先通过终端配置密钥，可运行跨平台向导 `npm run env:setup`（Windows / macOS / Linux 通用）。

启动后默认入口：

- **管理后台（配置与观测）**：[http://localhost:5173/admin](http://localhost:5173/admin)
- **学习端**：[http://localhost:5173](http://localhost:5173)
- **后端接口**：[http://localhost:3001](http://localhost:3001)

> 遇到启动问题可先运行只读诊断 `npm run doctor`。完整环境变量说明、局域网调试与生产部署见 [DEPLOYMENT.md](DEPLOYMENT.md)。

---

## 架构与文档

### 技术栈

| 层级 | 技术选型 |
| --- | --- |
| **前端** | Vue 3 + TypeScript + Vite + Pinia |
| **后端** | Node.js + Express + TypeScript + Prisma |
| **数据库** | SQLite 双库架构（业务库 + System DB；支持拆分独立遥测库），零外部数据库依赖 |
| **Agent / Skill** | 5 个顶层 Agent（目标 / 路径 / 教学 / 画像 / 仿真）+ Skill 执行层 + 编排器 + 持久化事件链 |
| **提示词管理** | File-as-Truth：`prompts/core/*.yaml` 真源 → 内存编译 → 数据库运行镜像（支持校验门禁与 A/B 实验） |
| **安全** | JWT + CSRF + 登录限流 + Secret AES-256-GCM 静态加密 + 敏感存储权限审计 |
| **部署** | Docker（Nginx + 后端）或本地 `npm run dev` |

<details>
<summary>展开查看：核心模块与设计文档</summary>

| 领域 | 文档 | 说明 |
| --- | --- | --- |
| **核心架构** | [Skill 协议 v4](doc/architecture/SKILL_PROTOCOL_V4.md) · [Agent / Skill 全景](doc/architecture/AGENT_SKILL_MANUAL.md) | 顶层 Agent、Skill 协议、字段路由与执行边界 |
| **模型网关** | [网关设计](doc/architecture/MODEL_GATEWAY_DESIGN.md) | 供应商注册表、路由解析、SSE 流式、重试预算与思考模式 |
| **路径与知识** | [Goal / Path 澄清契约](doc/architecture/GOAL_PATH_CLARIFICATION_CONTRACT.md) · [路径生产与重排](doc/architecture/PATH_PRODUCTION_REPLAN_CONTRACT.md) · [KC 图谱](doc/architecture/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md) · [专题包设计](doc/topic-pack/TOPIC_PACK_DESIGN.md) | 澄清门控、阶段生成、重排条件、概念身份注册与平台方向/专题包 |
| **学习者模型** | [学习者模型架构](doc/architecture/LEARNER_MODEL_ARCHITECTURE.md) · [学习者状态与评估](doc/architecture/LEARNER_STATE_AND_EVALUATION.md) | 快照契约、信号作用域、FSRS-6 调度、负荷/疲劳融合、BKT 与校准闭环 |
| **虚拟实验室** | [虚拟学习者设计](doc/virtual-lab/VIRTUAL_LEARNER_DESIGN.md) · [链路 SoT](doc/virtual-lab/VIRTUAL_LEARNER_CHAIN.md) · [模拟日期契约](doc/virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md) | 角色卡派生、跨日仿真与黑盒评测纪律 |
| **教学研究** | [教育理论地图](doc/pedagogy/EDUCATIONAL_THEORY_MAP.md) · [教学图研究](doc/pedagogy/DIAGRAM_PEDAGOGY_RESEARCH.md) | 教学机制理论溯源与白板图型证据分级 |
| **开发与运维** | [用户使用手册](doc/guides/USER_MANUAL.md) · [Skill 开发指南](doc/guides/SKILL_DEVELOPMENT_GUIDE.md) · [Prompt 调整指引](doc/guides/PROMPT_ADJUSTMENT_GUIDE.md) · [开发脚本手册](doc/guides/DEV_SCRIPTS.md) · [管理端手册](doc/admin/ADMIN_OPERATIONS_MANUAL.md) | 学习端使用指引、扩展 Skill、调整提示词、脚本工具与后台运维规范 |

</details>

### 文档索引

- **设计文档总索引**：[doc/README.md](doc/README.md)（含分类导航、仓库目录地图及前后台页面清单）
- **部署与安全**：[DEPLOYMENT.md](DEPLOYMENT.md) · [SECURITY.md](SECURITY.md)
- **开发规范**：[CONTRIBUTING.md](CONTRIBUTING.md)
- **AI 协作与二开导航**：[AGENTS.md](AGENTS.md)
- **更新日志**：[CHANGELOG.md](CHANGELOG.md)

---

## 关于项目

WenFlow 由个人独立开发，自 2026 年 4 月首个版本以来持续迭代至今。从目标澄清、路径规划、回合式课堂到可观测管理后台和虚拟学习者实验室，整条主链路已完整跑通，代码与设计文档全部公开。

无论是想自托管一个围绕自身问题推进的 AI 学习环境，还是拆解参考其中的多 Agent 教学编排、学习者状态建模与仿真评测体系，都欢迎直接部署体验或二次改造。

- `main`：稳定分支（默认克隆分支）
- `develop`：主开发分支

## License

本项目采用 [MIT License](LICENSE) 开源协议。

Copyright (c) 2026 wenflow-org

## 致谢

感谢 [Linux.do](https://linux.do/) 社区成员长期以来的支持与分享。
