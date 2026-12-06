# WenFlow

**Say what you want to solve first, then start learning.**

WenFlow is an open-source, self-hostable AI-native learning platform. It ships no preset courses or question banks; every path and lesson is generated around the learner's real problem, completing a closed loop from **goal clarification, path planning, and round-based teaching to forgetting-curve review and learning-load pacing**.

[![Demo](https://img.shields.io/badge/demo-wenflow.org-2563eb.svg)](https://wenflow.org)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml/badge.svg?branch=main)](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml)

English · [中文](README.md) · [Quick start](#quick-start) · [End-to-end example](#end-to-end-example) · [Architecture and docs](#architecture-and-docs)

> Try it at [wenflow.org](https://wenflow.org). The demo is for evaluation only; accounts and data are purged periodically, so do not store anything important there. See the [vision page](https://wenflow.org/vision) (Chinese) for the thinking behind the project.

---

## What WenFlow is for

Repetitive work such as software steps or batch file processing is better delegated to AI directly. WenFlow focuses on **complex goals that require independent judgment and a working understanding of fundamentals**—family communication, business decisions, or systematically learning a new field.

A general AI assistant can return an answer quickly, but defining the goal, planning the work, checking mastery, and reviewing later still fall to the learner. The core differences:

| Dimension | General AI assistant | WenFlow |
|---|---|---|
| **Goal definition** | You work out the scope and success criteria yourself | Multi-turn questioning pins down boundaries and acceptance criteria; the learner confirms before work proceeds |
| **Path planning** | You record and push the plan yourself | A staged learning path with a concrete task for today |
| **Teaching** | Single-turn Q&A; mastery is not checked by default | Round-based teaching (explain → ask → check); when blocked, the lesson switches approach or fills prerequisite gaps |
| **Memory and review** | Cross-session progress is not tracked by default | Weak points are recorded and revisited in later lessons; reviews follow the forgetting curve |
| **Pacing** | Learning intensity and fatigue are invisible | Learning load and fatigue trends are tracked; the system suggests slowing down under excessive load |

---

## Core capabilities

- **Multi-turn goal clarification**: starts from a vague interest, confirms motivation, baseline, and daily available time, and builds a reviewable learner profile and outline.
- **Dynamic staged paths**: expands confirmed goals into stages and lessons, preparing the first stage immediately and unlocking or replanning later stages based on actual performance.
- **Round-based classroom and whiteboard**: advances through "explain → ask → check" rounds while dynamically drawing structured comparisons and causal diagrams to reduce pure-text cognitive load.
- **Personal library retrieval**: learners can upload lecture notes or books; the classroom retrieves and cites original passages during teaching.
- **FSRS-6 review and load pacing**: mastery evidence is written back to the learner profile for forgetting-curve scheduling, while a daily load / fatigue / state model inspired by endurance training guides pacing from relative changes.
- **Multi-model routing and admin console**: supports OpenAI-compatible providers and BYOK (Bring Your Own Key), paired with an independent operations and observability console (`/admin`) and a virtual learner lab.

---

## End-to-end example

Take the goal: **"I'm curious about behavioral economics but haven't decided where to go deep; I want to map the field first."** Here is the flow from a vague interest to the first lesson and post-lesson state assessment:

| ![Goal clarification and plan confirmation: five fields confirmed, one platform draft, with three directions reviewed in the dialog](doc/images/goal-clarification.png) | ![Learning path: three stages, with the first stage's five lessons ready](doc/images/learning-path.png) |
|---|---|
| ![Classroom whiteboard: expected values for four options laid out cell by cell](doc/images/round-based-learning.png) | ![Learning state: learning load, fatigue, and overall state](doc/images/learning-state.png) |

1. **Goal clarification and plan confirmation (top left)**
   Starting from "curious, but not sure which direction to take," the system confirms motivation and baseline, then asks about daily time. The left panel confirms five fields and marks one (success criteria) as a platform draft, leaving the expected timeline open. Once ready, the confirmation dialog presents the expected outcome and three directions for review before generating the path.
2. **Path generation (top right)**
   After confirmation, the system expands the outline into three stages with the first stage's five lessons ready: lotteries A and B establish expected value as a ruler, followed by anchoring, the endowment effect, and default options, finishing with five unseen scenarios; later stages unlock based on performance.
3. **Round-based classroom and whiteboard (bottom left)**
   The first lesson opens with "a 1% chance at ¥500, or a certain ¥4." The whiteboard lays out four options—probabilities, payouts, formulas, and expected values (¥5 / ¥4 / ¥1,200 / ¥400)—cell by cell. Hearing "I'd rather not walk away empty-handed," the AI separates one draw's luck from the long-run average, asks the learner to convert premiums and out-of-pocket costs into the same expected-cost frame, and then changes the premium to ¥300 for a fresh calculation.
4. **Learning state assessment (bottom right)**
   Ten minutes in, learning load is 26.1 and fatigue is 7.7. By fatigue ÷ load, the overall state is 18.4 ("energetic"). The page recommends continuing with new material and points to the next step: starting from an anchoring phenomenon and explaining which standard rationality assumption it violates.

---

## Quick start

You only need one OpenAI-compatible API key. The default configuration targets [DeepSeek](https://platform.deepseek.com/); an administrator can switch to any compatible provider, and learners can configure their own key in personal settings. Other server-side secrets are generated automatically or configured per [DEPLOYMENT.md](DEPLOYMENT.md) (Chinese).

### Option 1: Docker (Linux / macOS)

```bash
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
./docker-start.sh
```

The first run prompts for `AI_API_KEY` and generates the remaining secrets in `backend/.env`. When startup completes, open [http://localhost](http://localhost).

### Option 2: Local development (Windows / Linux / macOS)

Requirement: **Node.js >= 22.23.4** (check with `node -v`).

```bash
# 1) Clone and install dependencies (use npm ci, not npm install)
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
npm ci && npm --prefix backend ci && npm --prefix frontend ci

# 2) Initialize backend/.env
#    Windows: interactive wizard
npm run env:setup
#    Linux / macOS: create the file manually (see DEPLOYMENT.md)
#    cp backend/.env.example backend/.env

# 3) One-command start (migrates both databases, syncs built-in prompts, starts both ends)
npm run dev
```

Default addresses:

- **Learner app**: [http://localhost:5173](http://localhost:5173)
- **Admin console**: [http://localhost:5173/admin](http://localhost:5173/admin) (sign in with the administrator account created during setup)
- **Backend API**: [http://localhost:3001](http://localhost:3001)

> If startup fails, run the read-only diagnostic `npm run doctor` first. Environment variables, manual Linux/macOS setup, previewing without an AI key, LAN debugging, and production deployment are covered in [DEPLOYMENT.md](DEPLOYMENT.md) (Chinese).

---

## Architecture and docs

### Tech stack

| Layer | Choice |
| --- | --- |
| **Frontend** | Vue 3 + TypeScript + Vite + Pinia |
| **Backend** | Node.js + Express + TypeScript + Prisma |
| **Database** | Dual SQLite databases (business DB + System DB); no external database required |
| **Agent / Skill** | Five top-level Agents (goal / path / teaching / profile / simulation) + Skill execution layer + flow orchestrator + persisted event chain |
| **Security** | JWT + CSRF + login rate limiting + AES-256-GCM encryption at rest for secrets + sensitive-storage permission audits |
| **Deployment** | Docker (Nginx + backend, exposing only the Nginx port) or local `npm run dev` |

<details>
<summary>Expand: Core mechanisms and design docs</summary>

| Module | Implementation | Design doc |
| --- | --- | --- |
| **Classroom turn protocol** | Explain → ask → check; when the learner is repeatedly blocked, the lesson switches to guided reinforcement, and post-lesson mastery evidence is written back to the learner profile | [Agent / Skill overview](doc/architecture/AGENT_SKILL_MANUAL.md) |
| **Learner model** | Aggregates long-term profile, recent state, and path-level memory (FSRS-6 review scheduling) into a learner snapshot for teaching and replanning | [Learner model architecture](doc/architecture/LEARNER_MODEL_ARCHITECTURE.md) |
| **Learning-load model** | Borrows the load / fatigue / state model from endurance training, advances daily, and judges pace from relative change | [Learner center and state fusion](doc/architecture/LEARNER_CENTER_AND_STATE_FUSION.md) |
| **Path production and replanning** | Defines stage-path generation rules and dynamic replanning triggers | [Contract](doc/architecture/PATH_PRODUCTION_REPLAN_CONTRACT.md) |
| **Classroom whiteboard** | A multimedia aid that draws structured comparisons and causal diagrams as the lesson advances, reducing pure-text cognitive load | [Diagram pedagogy research](doc/pedagogy/DIAGRAM_PEDAGOGY_RESEARCH.md) |
| **Virtual learner lab** | Derives virtual learners from role cards for black-box end-to-end simulation, with an independent judge scoring teaching quality (known biases are documented) | [Design](doc/virtual-lab/VIRTUAL_LEARNER_DESIGN.md) · [Chain](doc/virtual-lab/VIRTUAL_LEARNER_CHAIN.md) |
| **Prompts and Skills** | File-as-Truth: YAML source → in-memory compilation → database runtime mirror, with gated checks and one-step rollback | [Skill Protocol v4](doc/architecture/SKILL_PROTOCOL_V4.md) · [Development guide](doc/guides/SKILL_DEVELOPMENT_GUIDE.md) |
| **Model gateway** | OpenAI-compatible access with per-Agent / per-Skill model routing, SSE streaming, retry budgets, and thinking-mode control | [Gateway design](doc/architecture/MODEL_GATEWAY_DESIGN.md) |
| **Educational theory map** | Records the theoretical source, references, and code location for each teaching mechanism | [Educational theory map](doc/pedagogy/EDUCATIONAL_THEORY_MAP.md) |
| **Admin console** | A separate operations and observability console (`/admin`) covering cost, latency, execution traces, simulation review, and operations dashboards; all data comes from real APIs | [Page manifest](frontend/src/views/admin-redesign/manifest.ts) |

</details>

<details>
<summary>Expand: Repository structure</summary>

```text
backend/            Node.js + Express + TypeScript backend (agents / skills / coordinators / gateway / routes / services)
frontend/           Vue 3 + TypeScript + Vite frontend (views/v2 learner app · views/admin-redesign admin console)
prompts/            File-as-Truth prompt sources (core/*.yaml → in-memory compilation → DB)
virtual-learners/   Virtual learner corpora and learner card library
scripts/            Root scripts (startup, diagnostics, checks, and quality gates)
doc/                Design docs and specification index (see doc/README.md)
```

</details>

### Documentation

- **Architecture and design index**: [doc/README.md](doc/README.md) (full repository structure, page map, and module design specs)
- **Deployment and operations**: [DEPLOYMENT.md](DEPLOYMENT.md) · [SECURITY.md](SECURITY.md) · [doc/ADMIN_OPERATIONS_MANUAL.md](doc/admin/ADMIN_OPERATIONS_MANUAL.md)
- **Development and scripts**: [CONTRIBUTING.md](CONTRIBUTING.md) · [doc/DEV_SCRIPTS.md](doc/guides/DEV_SCRIPTS.md)
- **Changelog**: [CHANGELOG.md](CHANGELOG.md)

---

## Project status

WenFlow is independently developed and has been iterating since its first release in April 2026. It is in an early experimental stage for validating teaching mechanisms; API contracts, database schemas, and prompt protocols may change. Functional validation currently relies primarily on the built-in virtual learner lab.

- `main`: stable branch (the default clone target)
- `develop`: main development branch (latest features and day-to-day commits)

## License

Released under the [MIT License](LICENSE).

Copyright (c) 2026 wenflow-org

## Acknowledgements

Thanks to the [Linux.do](https://linux.do/) community for its long-standing support and sharing.
