# WenFlow 问流

**先说清你想解决的事，再开始学习。**

问流（WenFlow）是一款开源、可自托管的 AI 原生学习平台。平台不设预置课程与题库，所有路径与单节内容均围绕学习者的真实问题动态生成，完成从**目标澄清、路径规划、回合式教学、遗忘曲线复习到学习负荷调控**的完整闭环。

[![Demo](https://img.shields.io/badge/demo-wenflow.org-2563eb.svg)](https://wenflow.org)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml/badge.svg?branch=main)](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml)

[English](README_EN.md) · 中文 · [快速开始](#快速开始) · [完整流程示例](#完整流程示例) · [架构与文档](#架构与文档)

> 在线体验：[wenflow.org](https://wenflow.org)。Demo 站点仅用于功能演示，账号与数据会定期清理，请勿存放重要信息。设计理念详见[愿景页](https://wenflow.org/vision)。

---

## 核心定位

对于软件操作步骤或批量文件处理等重复性事务，直接交给 AI 执行更具效率；WenFlow 聚焦**需要独立判断与建立底层认知的复杂目标**，例如家庭教育沟通、业务决策分析或系统掌握某一新领域。

向通用 AI 助手提问可以快速获得答案，但目标界定、进度规划、掌握度检验与后续复习仍需学习者自行承担。两者的核心差异如下：

| 维度 | 通用 AI 助手 | WenFlow |
|---|---|---|
| **目标界定** | 需自行梳理范围与预期标准 | 多轮追问明确边界与验收标准，经学习者确认后推进 |
| **路径规划** | 计划需自行记录与推动 | 生成分阶段学习路径，明确当日可执行任务 |
| **课堂教学** | 单轮问答，默认不检验掌握情况 | 回合式教学（讲解 → 提问 → 检查），受阻时切换讲法或补足前置概念 |
| **记忆与复习** | 默认不追踪跨会话进度 | 记录薄弱知识点并在后续课程衔接巩固，按遗忘曲线安排复习 |
| **节奏控制** | 不感知学习强度与疲劳状态 | 追踪学习负荷与疲劳趋势，在过度负荷时提示放缓节奏 |

---

## 核心能力

- **多轮目标澄清**：从模糊想法出发，逐轮确认动机、起点与每日可用时间，形成可核对的学情画像与方向大纲。
- **动态阶段路径**：按确认后的目标拆解阶段与课时，首阶段直接备好可执行课节，后续阶段结合实际表现动态解锁与重排。
- **回合式课堂与白板**：课堂按「讲解 → 提问 → 检查」推进；随教学回合动态绘制结构化对照与因果白板，降低纯文本认知负荷。
- **个人资料库检索引用**：支持上传课程讲义或专业书籍，教学过程中自动检索并引用原文段落。
- **FSRS-6 复习与负荷调控**：掌握证据写回学习者画像并按遗忘曲线调度复习；借鉴耐力训练的负荷 / 疲劳 / 状态建模思路，基于相对变化量评估学习节奏。
- **多模型路由与管理后台**：支持 OpenAI 兼容协议与个人自有 Key（BYOK）；内置独立运营与可观测后台（`/admin`）及虚拟学习者实验室。

---

## 完整流程示例

以「**想先摸清行为经济学整体版图，再决定深入方向**」为例，展示从一句模糊兴趣到进入首节课并完成状态评估的完整闭环：

| ![目标澄清与方案确认：左侧学情画像 5 项已确认、1 项平台暂定，弹窗内核对 3 个方向](doc/images/goal-clarification.png) | ![学习路径：3 个阶段，首阶段 5 节课](doc/images/learning-path.png) |
|---|---|
| ![课堂白板：甲、乙、丙、丁四个方案的期望值逐格对照](doc/images/round-based-learning.png) | ![学习状态：学习负荷、学习疲劳与整体状态](doc/images/learning-state.png) |

1. **目标澄清与方案确认（左上）**
   从「挺好奇，但没想好深入哪个方向」开始追问：先确认动机与起点，再确认每天可投入的时间。左侧学情画像确认 5 项，另有 1 项（成功标准）由平台暂定，期望周期留待补充；方案成形后点击「查看并确认」，在弹窗内核对预计产出与 3 个方向的大纲，再点击「确认，生成我的路径」。
2. **路径生成（右上）**
   确认后系统细化出 3 个阶段，首阶段 5 节课已备好：先用抽奖 A / B 立起「期望收益」这把尺子，再依次定位锚定、禀赋效应与默认选项，最后用五个没见过的新场景做判别；后两个阶段按实际表现解锁。
3. **回合式课堂与白板（左下）**
   首节课从「1% 拿 500 元，还是确定拿 4 元」开始。白板将甲、乙、丙、丁四个方案的出险概率、对应金额、期望算式与期望值逐格列出（5 元 / 4 元 / 1200 元 / 400 元）；顺着「我怕白盼一场」的回答，AI 先区分「这一把的手气」与「长期平均」，再引导学习者把保费与出险自付折算成同一件事的期望成本，最后换一个 300 元保费的新条件要求重算。
4. **学习状态评估（右下）**
   本节进行 10 分钟，学习负荷 26.1、学习疲劳 7.7；按「疲劳 ÷ 负荷」判档，整体状态 18.4 属精力充沛。页面建议按计划推进新内容，并将下一步指向「从锚定现象入手，用一个具体例子说清它偏离了哪条标准理性假设」。

---

## 快速开始

运行只需一个兼容 OpenAI 接口协议的 API Key。系统默认按 [DeepSeek](https://platform.deepseek.com/) 配置，可在管理后台切换至任意兼容供应商，亦支持学习者在个人设置中配置自有 Key；其余服务端密钥可自动生成或按 [DEPLOYMENT.md](DEPLOYMENT.md) 配置。

### 方式一：Docker 部署（Linux / macOS）

```bash
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
./docker-start.sh
```

首次运行将引导补全 `backend/.env`：填写 `AI_API_KEY`，其余密钥自动生成。启动完成后访问 [http://localhost](http://localhost)。

### 方式二：本地开发（Windows / Linux / macOS）

前置条件：**Node.js >= 22.23.4**（执行 `node -v` 确认）。

```bash
# 1) 克隆仓库并安装依赖（请使用 npm ci，勿用 npm install）
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
npm ci && npm --prefix backend ci && npm --prefix frontend ci

# 2) 初始化 backend/.env
#    Windows：交互式向导
npm run env:setup
#    Linux / macOS：手工创建并填写（见 DEPLOYMENT.md）
#    cp backend/.env.example backend/.env

# 3) 一键启动（执行双库迁移、同步内置 Prompt 并拉起前后端）
npm run dev
```

启动后默认访问地址：

- **学习端**：[http://localhost:5173](http://localhost:5173)
- **管理后台**：[http://localhost:5173/admin](http://localhost:5173/admin)（使用初始化阶段设置的管理员账号登录）
- **后端接口**：[http://localhost:3001](http://localhost:3001)

> 启动异常时请优先运行只读诊断命令 `npm run doctor`。环境变量清单、Linux/macOS 手工配置、无 AI Key 预览、局域网调试与生产部署详见 [DEPLOYMENT.md](DEPLOYMENT.md)。

---

## 架构与文档

### 技术栈

| 层级 | 技术选型 |
| --- | --- |
| **前端** | Vue 3 + TypeScript + Vite + Pinia |
| **后端** | Node.js + Express + TypeScript + Prisma |
| **数据库** | SQLite 双库架构（业务库 + System DB），零外部数据库依赖 |
| **Agent / Skill** | 5 个顶层 Agent（目标 / 路径 / 教学 / 画像 / 仿真）+ Skill 执行层 + 流程编排器 + 持久化事件链 |
| **安全** | JWT + CSRF + 登录限流 + Secret AES-256-GCM 静态加密 + 敏感存储权限审计 |
| **部署** | Docker（Nginx + 后端，仅暴露 Nginx 端口）或本地 `npm run dev` |

<details>
<summary>展开查看：核心机制与设计文档</summary>

| 模块 | 核心实现 | 设计文档 |
| --- | --- | --- |
| **课堂回合协议** | 按「讲解 → 提问 → 检查」推进；连续受阻时切换「伴学补强」，课后掌握证据写回学习者画像 | [Agent / Skill 全景](doc/architecture/AGENT_SKILL_MANUAL.md) |
| **学习者模型** | 聚合长期画像、近期状态与路径级记忆（FSRS-6 复习调度）为学习者快照，供教学与重排调用 | [学习者模型架构](doc/architecture/LEARNER_MODEL_ARCHITECTURE.md) |
| **学习负荷模型** | 借鉴耐力训练的负荷 / 疲劳 / 状态建模思路，按日演进，基于相对变化量评估学习节奏 | [学习者中心与状态融合](doc/architecture/LEARNER_CENTER_AND_STATE_FUSION.md) |
| **路径生产与重排** | 定义阶段路径生成规则与动态重排触发条件 | [路径契约](doc/architecture/PATH_PRODUCTION_REPLAN_CONTRACT.md) |
| **课堂白板** | 作为课堂多媒体辅助手段，随教学回合动态绘制结构化对照与因果图示，降低纯文本认知负荷 | [教学图研究](doc/pedagogy/DIAGRAM_PEDAGOGY_RESEARCH.md) |
| **虚拟学习者实验室** | 基于角色卡派生虚拟学习者执行黑盒全链路仿真，由独立裁判评估教学质量（已知偏置详见设计文档） | [设计](doc/virtual-lab/VIRTUAL_LEARNER_DESIGN.md) · [链路](doc/virtual-lab/VIRTUAL_LEARNER_CHAIN.md) |
| **提示词与 Skill** | File-as-Truth 机制：YAML 真源 → 内存编译 → 数据库运行镜像（无 md 产物层），内置门禁校验与一键回滚 | [Skill 协议 v4](doc/architecture/SKILL_PROTOCOL_V4.md) · [开发指南](doc/guides/SKILL_DEVELOPMENT_GUIDE.md) |
| **模型网关** | OpenAI 兼容协议接入，支持按 Agent / Skill 路由模型、SSE 流式、重试预算与思考模式控制 | [网关设计](doc/architecture/MODEL_GATEWAY_DESIGN.md) |
| **教育理论映射** | 为各项教学机制登记理论来源、参考文献与代码落点 | [教育理论地图](doc/pedagogy/EDUCATIONAL_THEORY_MAP.md) |
| **管理后台** | 独立运营与可观测后台（`/admin`），涵盖成本、耗时、执行链路、仿真评审与运营面板，全量由真实 API 驱动 | [页面清单](frontend/src/views/admin-redesign/manifest.ts) |

</details>

<details>
<summary>展开查看：仓库结构</summary>

```text
backend/            Node.js + Express + TypeScript 后端（agents / skills / coordinators / gateway / routes / services）
frontend/           Vue 3 + TypeScript + Vite 前端（views/v2 学习端 · views/admin-redesign 管理端）
prompts/            File-as-Truth 提示词真源（core/*.yaml → 内存编译 → DB）
virtual-learners/   虚拟学习者语料与学习者卡库
scripts/            仓库根脚本（启动、诊断、巡检与门禁）
doc/                设计文档与规范索引（详见 doc/README.md）
```

</details>

### 文档索引

- **架构与设计总索引**：[doc/README.md](doc/README.md)（含完整仓库结构、页面地图及各模块设计规范）
- **部署与运维**：[DEPLOYMENT.md](DEPLOYMENT.md) · [SECURITY.md](SECURITY.md) · [doc/ADMIN_OPERATIONS_MANUAL.md](doc/admin/ADMIN_OPERATIONS_MANUAL.md)
- **开发规范与脚本**：[CONTRIBUTING.md](CONTRIBUTING.md) · [doc/DEV_SCRIPTS.md](doc/guides/DEV_SCRIPTS.md)
- **更新日志**：[CHANGELOG.md](CHANGELOG.md)

---

## 项目状态

WenFlow 由个人独立研发，自 2026 年 4 月发布首个版本以来持续迭代。目前处于用于验证教学机制的早期实验阶段，接口契约、数据表结构与提示词协议均可能调整；当前功能验证以内置虚拟学习者实验室为主。

- `main`：稳定分支（默认克隆分支）
- `develop`：主开发分支（包含最新特性与日常提交）

## License

本项目采用 [MIT License](LICENSE) 开源协议。

Copyright (c) 2026 wenflow-org

## 致谢

感谢 [Linux.do](https://linux.do/) 社区成员长期以来的支持与分享。
