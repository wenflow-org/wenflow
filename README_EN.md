# WenFlow

**Say what you want to solve first, then start learning.**

WenFlow is an open-source, self-hostable AI-native learning platform. Rather than shipping preset courses or static question banks, it starts from a real problem you want to solve—clarifying scope through dialogue, planning a staged path, teaching in a round-based classroom with a live whiteboard, and closing the loop with spaced review and learning-load pacing.

[![Demo](https://img.shields.io/badge/demo-wenflow.org-2563eb.svg)](https://wenflow.org)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml/badge.svg?branch=main)](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml)

English · [中文](README.md) · [Why WenFlow](#why-wenflow) · [How it works](#how-it-works) · [Quick start](#quick-start) · [Architecture and docs](#architecture-and-docs)

> Live demo: [wenflow.org](https://wenflow.org) · [Vision page](https://wenflow.org/vision) (Chinese). The demo is for evaluation only and purges accounts and data periodically—do not store anything important there.

---

## Why WenFlow

AI has made retrieving information and generating answers practically free. What still stalls self-directed learners is rarely a lack of content:

- **With a general AI chat**: it is easy to mistake reading a fluent explanation for actually understanding it—when a real decision or edge case shows up later, you still can't apply it. Scoping, tracking progress, checking mastery, and scheduling reviews all fall back on you.
- **With preset courses or reading lists**: people hoard courses and checklists before deciding what matters today. Generic syllabi miss your immediate context, leading to early burnout or dropping off halfway.

WenFlow focuses on **complex goals that cannot simply be outsourced to an AI agent**—things where you need your own judgment and mental models (business decisions, parenting communication, entering a new field). Three deliberate design choices shape the system:

1. **Clarify the problem before building a path**: instead of handing out a fixed curriculum, multi-turn questioning pins down your context, boundaries, acceptance criteria, and daily time before generating staged tasks.
2. **Round-based teaching instead of free-form chat**: each lesson moves through phased rounds (*enter → learn → consolidate → apply → check → complete*) with a synchronized whiteboard. When you get stuck, the system switches explanations or fills prerequisite gaps rather than blindly moving on.
3. **Review and fatigue in the same loop**: mastery evidence writes back into your learner model so weak points return on an **FSRS-6** spaced-repetition schedule, while daily load and fatigue tracking nudge you to slow down before burning out.

| Dimension | General AI assistant | WenFlow |
|---|---|---|
| **Goal scoping** | You define boundaries and acceptance criteria yourself | Multi-turn questioning pins down scope, baseline, and time before planning |
| **Path planning** | You track and push your own checklist | Generates a staged path with concrete daily tasks, replanned from real progress |
| **Classroom** | Single-turn Q&A with no mastery checks by default | Round-based teaching + live whiteboard, with calculation self-checks and anti-spoiler guards |
| **Memory & review** | Weak points across sessions are forgotten | Logs concept mastery evidence, connects weak spots into later lessons, and schedules FSRS-6 reviews |
| **Pacing** | Blind to workload and fatigue | Models daily load and fatigue trends to pace new material vs. light review |

---

## How it works

### 1. From one sentence to a closed learning loop

Taking *"I want to understand why users make choices that look irrational, starting with a map of the mechanisms"* as an example:

| ① Goal clarification & confirmation | ② Dynamic staged path |
|---|---|
| ![Goal clarification and plan confirmation dialog](doc/images/goal-clarification-2026-12.png) | ![Learning path with six stages and two ready lessons in stage one](doc/images/learning-path-2026-12.png) |
| ③ Round-based classroom & whiteboard | ④ Load, fatigue & review pacing |
| ![Classroom whiteboard laying out structured comparisons](doc/images/round-based-learning-2026-12.png) | ![Learning state tracking load, fatigue, and overall readiness](doc/images/learning-state-2026-12.png) |

1. **Goal clarification**: dialogue confirms motivation, baseline, and daily time into a live learner profile; a confirmation dialog lets you review expected outcomes and direction outlines before generating the path.
2. **Staged path**: stage one's lessons are generated upfront (and can be tweaked before starting), while later stages remain outlined and unlock or replan dynamically based on performance.
3. **Round-based classroom & whiteboard**: lessons alternate between explanation and in-turn checks with structured-field reply streaming and asynchronous whiteboard rendering for low time-to-first-token. Built-in guards re-verify math, enforce checkpoints and anti-isomorphic exit tickets, defer streaming on high-risk turns to prevent answer leaks, and support post-lesson *extension mode* to dig deeper.
4. **State assessment & feedback**: finishing a lesson produces structured feedback and a path-adjustment advisory (accelerate or slow down), updates FSRS-6 scheduling, and recommends either new material or light consolidation.

<details>
<summary>Screenshot: Post-lesson feedback and next-step advice</summary>

![Post-lesson feedback showing concept mastery, summary, and next-step advice](doc/images/learning-loop-overview-2026-12.png)

</details>

### 2. Personal library, multi-model routing, and admin observability

- **Personal library (`/library`)**: upload lecture notes or books for chunking and vector indexing (Embedding + Rerank); relevant passages are retrieved and cited automatically during matching stages.
- **Platform directions & topic packs (admin operations)**: define a default platform direction or open topic packs with scope/boundary declarations, curated material pools, and dedicated entry links, verified with one-click virtual-learner dry runs before launch; learners are bound seamlessly on the server without extra UI chrome.
- **Multi-model gateway & external integrations**: unified OpenAI-compatible gateway supporting Chat, Embedding, and Rerank slots, a single platform-level default model (configured in the admin console), structured outputs, and thinking-mode control; external integrations include web search and web fetch (System settings → Models & integrations).
- **Admin & virtual lab console (`/admin`)**: a dedicated observability and operations console backed 100% by live APIs—covering platform overview, token cost analytics, execution traces, field flow & lineage, Prompt / Skill version A/B experiments, ops tools (background-job requeue/cancel and finalization retry), and the **Virtual Learner Lab** (60 source learner cards, 56 loadable, cross-day simulation, and an independent LLM judge).

<details>
<summary>Screenshot: Admin console (/admin) platform overview</summary>

![Admin platform overview showing the teaching loop, top Skill calls, and pending alerts](doc/images/admin-overview-2026-12.png)

</details>

---

## Quick start

All you need is an OpenAI-compatible API key. The default configuration targets [DeepSeek](https://platform.deepseek.com/) (default model `deepseek-flash`; optional `deepseek-v4-pro` is also registered); administrators can switch providers and set the default model in `/admin`.

### Docker (Linux / macOS)

```bash
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
./docker-start.sh
```

On first run, `./docker-start.sh` auto-generates security keys, lets you set or auto-generate the initial admin password, and **allows starting without an AI API key**. Once up, sign in at [http://localhost/admin](http://localhost/admin) and follow the in-app setup guide to connect your LLM endpoint and model.

Model provider and MCP configuration persist in the data volume at `/app/data/config` (seeded from `/app/config` on first start without overwriting existing files), so container rebuilds keep them; see [DEPLOYMENT.md](DEPLOYMENT.md).

### Local development (Windows / Linux / macOS)

Requirement: **Node.js >= 22.23.4** (check with `node -v`).

```bash
# 1) Clone and install dependencies (use npm ci, not npm install)
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
npm ci && npm --prefix packages/contracts ci && npm --prefix backend ci && npm --prefix frontend ci

# 2) One-command start (auto-creates backend/.env secrets, runs migrations, syncs prompts, starts services)
npm run dev
```

**Zero-key startup supported**: if no model API key is configured yet, `npm run dev` opens the Admin Console automatically and prints the default development admin credentials in your terminal. Sign in at `/admin`, follow the welcome checklist to save your LLM endpoint, API key, and default model, then open the learner app.

> Prefer configuring keys in the terminal beforehand? Run the cross-platform wizard `npm run env:setup` (works on Windows, macOS, and Linux).

Default local addresses:

- **Admin console**: [http://localhost:5173/admin](http://localhost:5173/admin)
- **Learner app**: [http://localhost:5173](http://localhost:5173)
- **Backend API**: [http://localhost:3001](http://localhost:3001)

> If startup fails, run the read-only diagnostic `npm run doctor`. Full environment variables, LAN debugging, and production deployment are documented in [DEPLOYMENT.md](DEPLOYMENT.md) (Chinese).

---

## Architecture and docs

### Tech stack

| Layer | Choice |
| --- | --- |
| **Frontend** | Vue 3 + TypeScript + Vite + Pinia |
| **Backend** | Node.js + Express + TypeScript + Prisma |
| **Database** | Dual SQLite databases (business DB + System DB; optional split telemetry DB); zero external DB dependencies |
| **Agent / Skill** | Five top-level Agents (goal / path / teaching / profile / simulation) + Skill execution layer + orchestrator + persisted event chain |
| **Prompt management** | File-as-Truth: `prompts/core/*.yaml` source → in-memory compilation → database runtime mirror (with gate checks & A/B testing) |
| **Security** | JWT + CSRF + login rate limiting + AES-256-GCM encryption at rest for secrets + permission audits |
| **Deployment** | Docker (Nginx + backend) or local `npm run dev` |

<details>
<summary>Expand: Core modules and design documentation</summary>

| Area | Docs | Focus |
| --- | --- | --- |
| **Architecture** | [Skill Protocol v4](doc/architecture/SKILL_PROTOCOL_V4.md) · [Agent / Skill manual](doc/architecture/AGENT_SKILL_MANUAL.md) | Top-level Agents, Skill protocol, field routing, and execution boundaries |
| **Model gateway** | [Gateway design](doc/architecture/MODEL_GATEWAY_DESIGN.md) | Provider registry, routing resolution, SSE streaming, retry budgets, and thinking mode |
| **Paths & knowledge** | [Goal / Path contract](doc/architecture/GOAL_PATH_CLARIFICATION_CONTRACT.md) · [Path production & replanning](doc/architecture/PATH_PRODUCTION_REPLAN_CONTRACT.md) · [KC graph](doc/architecture/KC_CONCEPT_IDENTITY_AND_GRAPH_DESIGN.md) · [Topic pack design](doc/topic-pack/TOPIC_PACK_DESIGN.md) | Clarification gating, stage generation, replanning triggers, concept identity, and platform directions / topic packs |
| **Learner model** | [Learner model architecture](doc/architecture/LEARNER_MODEL_ARCHITECTURE.md) · [Learner state & evaluation](doc/architecture/LEARNER_STATE_AND_EVALUATION.md) | Snapshot contract, signal scoping, FSRS-6 scheduling, load/fatigue fusion, BKT, and calibration loop |
| **Virtual lab** | [Virtual learner design](doc/virtual-lab/VIRTUAL_LEARNER_DESIGN.md) · [Chain SoT](doc/virtual-lab/VIRTUAL_LEARNER_CHAIN.md) · [Simulated day contract](doc/virtual-lab/VIRTUAL_LEARNER_SIMULATED_DAY_CONTRACT.md) | Persona card derivation, cross-day simulation, and black-box evaluation |
| **Pedagogy** | [Educational theory map](doc/pedagogy/EDUCATIONAL_THEORY_MAP.md) · [Diagram research](doc/pedagogy/DIAGRAM_PEDAGOGY_RESEARCH.md) | Theoretical references and evidence grading for classroom diagrams |
| **Guides & ops** | [Learner user manual](doc/guides/USER_MANUAL.md) · [Skill dev guide](doc/guides/SKILL_DEVELOPMENT_GUIDE.md) · [Prompt guide](doc/guides/PROMPT_ADJUSTMENT_GUIDE.md) · [Dev scripts](doc/guides/DEV_SCRIPTS.md) · [Admin ops manual](doc/admin/ADMIN_OPERATIONS_MANUAL.md) | Learner walkthrough, extending Skills, tuning prompts, script index, and operations |

</details>

### Documentation

- **Documentation index**: [doc/README.md](doc/README.md) (categorized map and route directory, Chinese)
- **Deployment & security**: [DEPLOYMENT.md](DEPLOYMENT.md) · [SECURITY.md](SECURITY.md)
- **Contributing**: [CONTRIBUTING.md](CONTRIBUTING.md)
- **AI & contributor guide**: [AGENTS.md](AGENTS.md)
- **Changelog**: [CHANGELOG.md](CHANGELOG.md)

---

## Project status

WenFlow is independently developed and has been iterating continuously since its initial release in April 2026. The end-to-end pipeline—from goal clarification, path planning, and round-based teaching to the observability console and virtual learner lab—is operational, with full source code and design documentation open under MIT.

Whether you want to self-host an AI learning workspace centered around your own problems, or study and extend the multi-agent teaching orchestration, learner modeling, and simulation evaluation architecture, feel free to deploy, inspect, or fork it.

- `main`: stable branch (default clone target)
- `develop`: primary development branch

## License

Released under the [MIT License](LICENSE).

Copyright (c) 2026 wenflow-org

## Acknowledgements

Thanks to the [Linux.do](https://linux.do/) community for its long-standing support and sharing.
