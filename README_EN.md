# WenFlow

**Say what you want to solve first, then start learning.**

WenFlow is an open-source, self-hostable AI-native learning platform. Starting from a learner's real problem, it carries the work through goal clarification, path planning, round-based teaching, forgetting-curve review, and learning-load pacing.

[![Demo](https://img.shields.io/badge/demo-wenflow.org-2563eb.svg)](https://wenflow.org)
[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml/badge.svg?branch=main)](https://github.com/wenflow-org/wenflow/actions/workflows/quality-check.yml)

English · [中文](README.md) · [Quick start](#quick-start)

> Try it at [wenflow.org](https://wenflow.org). The demo is for evaluation only; accounts and data are purged periodically, so do not store anything important there.

## What WenFlow is for

WenFlow ships no preset courses or question banks. Every learning path and every lesson is generated around the learner's actual problem. Repetitive work such as software steps or batch file processing is better delegated to AI directly; WenFlow focuses on complex goals that require independent judgment and a working understanding of fundamentals—family communication, business decisions, or systematically learning a new field.

A general AI assistant can return an answer quickly, but defining the goal, planning the work, checking mastery, and reviewing later still fall to the learner. The core differences:

| Dimension | General AI assistant | WenFlow |
|---|---|---|
| Goal definition | You work out the scope and success criteria yourself | Multi-turn questioning pins down boundaries and acceptance criteria; the learner confirms before work proceeds |
| Path planning | You record and push the plan yourself | A staged learning path with a concrete task for today |
| Teaching | Single-turn Q&A; mastery is not checked by default | Round-based teaching: explanation, in-turn questions, and immediate checks; when blocked, the lesson switches approach or fills prerequisite gaps |
| Memory and review | Cross-session progress is not tracked by default | Weak points are recorded and revisited in later lessons; reviews follow the forgetting curve |
| Pacing | Learning intensity and fatigue are invisible | Learning load and fatigue trends are tracked; the system suggests slowing down under excessive load |

The thinking behind the project is on the [vision page](https://wenflow.org/vision) (Chinese).

## End-to-end example

Take the goal "My child resists homework and any reminder turns into an argument; I want to understand why and learn how to intervene well." The flow from a first sentence to a completed first lesson:

| ![Goal clarification: the AI asks follow-up questions while the left panel collects goal fields](doc/images/goal-clarification.png) | ![Learning path: stages, tasks, and progress](doc/images/learning-path.png) |
|---|---|
| ![Classroom whiteboard: an attribution table updated alongside the explanation](doc/images/round-based-learning.png) | ![Learning state: training load, fatigue, and today's plan](doc/images/learning-state.png) |

- **① Goal clarification (top left)**: the system first asks about the child's grade, the specific behavior, and the parent's current approach. The left panel captures seven structured goal fields; three are prefilled from context, marked "platform draft," and remain editable.
- **② Path generation (top right)**: once the plan is confirmed, it schedules three stages over two to three weeks at 25 minutes per session. The first stage's three lessons are pre-generated; later stages adapt to actual performance.
- **③ Round-based classroom (bottom left)**: explanation and practice alternate. While teaching a structured comparison, the whiteboard places "just lazy" alongside three observable facts and updates cell by cell after each turn; when an answer goes off track, it points out the exact mismatch.
- **④ Learning state (bottom right)**: this session took 43 minutes; training load and fatigue are both 29.5, and overall state is low. The page suggests review or light tasks for the day and marks unconsolidated points for priority review in the next lesson.

Learners can also upload lecture notes or books to their personal library; the classroom retrieves and cites the original passages during teaching.

## Quick start

You only need one OpenAI-compatible API key. The default configuration targets [DeepSeek](https://platform.deepseek.com/); an administrator can switch to any compatible provider, and learners can configure their own key in personal settings. Other server-side secrets are generated as described in [DEPLOYMENT.md](DEPLOYMENT.md) (Chinese).

### Docker (Linux / macOS)

```bash
git clone https://github.com/wenflow-org/wenflow.git
cd wenflow
./docker-start.sh
```

The first run prompts for `AI_API_KEY` and generates the remaining secrets in `backend/.env`. When startup completes, open [http://localhost](http://localhost).

### Local development (Windows / Linux / macOS)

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

- Learner app: [http://localhost:5173](http://localhost:5173)
- Admin console: [http://localhost:5173/admin](http://localhost:5173/admin) (sign in with the administrator account created during setup)
- Backend API: [http://localhost:3001](http://localhost:3001)

> If startup fails, run the read-only diagnostic `npm run doctor` first. Environment variables, manual Linux/macOS setup, previewing without an AI key, LAN debugging, and production deployment are covered in [DEPLOYMENT.md](DEPLOYMENT.md) (Chinese).

## Architecture and stack

### Core mechanisms

| Module | Implementation | Design doc |
| --- | --- | --- |
| Classroom turn protocol | Explain → ask → check; when the learner is repeatedly blocked, the lesson switches to guided reinforcement, and post-lesson mastery evidence is written back to the learner profile | [Agent / Skill overview](doc/AGENT_SKILL_MANUAL.md) |
| Learner model | Aggregates long-term profile, recent state, and path-level memory (FSRS-6 review scheduling) into a learner snapshot for teaching and replanning | [Learner model architecture](doc/LEARNER_MODEL_ARCHITECTURE.md) |
| Learning-load model | Borrows the load / fatigue / state model from endurance training, advances daily, and judges pace from relative change | [Learner center and state fusion](doc/LEARNER_CENTER_AND_STATE_FUSION.md) |
| Path production and replanning | Defines stage-path generation rules and dynamic replanning triggers | [Contract](doc/PATH_PRODUCTION_REPLAN_CONTRACT.md) |
| Classroom whiteboard | A multimedia aid that draws structured comparisons and causal diagrams as the lesson advances, reducing pure-text cognitive load | [Diagram pedagogy research](doc/DIAGRAM_PEDAGOGY_RESEARCH.md) |
| Virtual learner lab | Derives virtual learners from role cards for black-box end-to-end simulation, with an independent judge scoring teaching quality (known biases are documented) | [Design](doc/VIRTUAL_LEARNER_DESIGN.md) · [Chain](doc/VIRTUAL_LEARNER_CHAIN.md) |
| Prompts and Skills | File-as-Truth: YAML source → compiled artifacts → database runtime mirror, with gated checks and one-step rollback | [Skill Protocol v4](doc/SKILL_PROTOCOL_V4.md) · [Development guide](doc/SKILL_DEVELOPMENT_GUIDE.md) |
| Model gateway | OpenAI-compatible access with per-Agent / per-Skill model routing, SSE streaming, retry budgets, and thinking-mode control | [Gateway design](doc/MODEL_GATEWAY_DESIGN.md) |
| Educational theory map | Records the theoretical source, references, and code location for each teaching mechanism | [Educational theory map](doc/EDUCATIONAL_THEORY_MAP.md) |
| Admin console | A separate operations and observability console (`/admin`) covering cost, latency, execution traces, simulation review, and operations dashboards; all data comes from real APIs | [Page manifest](frontend/src/views/admin-redesign/manifest.ts) |

### Tech stack

| Layer | Choice |
| --- | --- |
| Frontend | Vue 3 + TypeScript + Vite + Pinia |
| Backend | Node.js + Express + TypeScript + Prisma |
| Database | Dual SQLite databases (business DB + System DB); no external database required |
| Agent / Skill | Five top-level Agents (goal / path / teaching / profile / simulation) + Skill execution layer + flow orchestrator + persisted event chain |
| Security | JWT + CSRF + login rate limiting + AES-256-GCM encryption at rest for secrets + sensitive-storage permission audits |
| Deployment | Docker (Nginx + backend, exposing only the Nginx port) or local `npm run dev` |

## Project status

WenFlow is independently developed and has been iterating since its first release in April 2026. It is an early experimental stage for validating teaching mechanisms; API contracts, database schemas, and prompt protocols may change. Functional validation currently relies primarily on the built-in virtual learner lab.

- `main`: stable branch (the default clone target)
- `develop`: main development branch (latest features and day-to-day commits)

## Documentation

- **Architecture and design index**: [doc/README.md](doc/README.md) (repository structure, page map, and module design specs)
- **Deployment and operations**: [DEPLOYMENT.md](DEPLOYMENT.md) · [SECURITY.md](SECURITY.md) · [doc/ADMIN_OPERATIONS_MANUAL.md](doc/ADMIN_OPERATIONS_MANUAL.md)
- **Development and scripts**: [CONTRIBUTING.md](CONTRIBUTING.md) · [doc/DEV_SCRIPTS.md](doc/DEV_SCRIPTS.md)
- **Changelog**: [CHANGELOG.md](CHANGELOG.md)

## License

Released under the [MIT License](LICENSE).

Copyright (c) 2026 wenflow-org

## Acknowledgements

Thanks to the [Linux.do](https://linux.do/) community for its long-standing support and sharing.
