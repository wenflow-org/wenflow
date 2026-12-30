# 贡献指南

感谢你关注 WenFlow。本文说明本仓库的开发约定、质量门禁与协作方式。

> 当前仓库以 **v0.4.0 封板基线** 运行（以 `develop` 为日常开发分支、`main` 为稳定发布分支）。使用 AI Coding Agent 或进行二次开发前，建议先阅读一页导航 [AGENTS.md](AGENTS.md)。

---

## 一、分支模型

| 分支 | 定位 | 说明 |
|------|------|------|
| `develop` | 主开发分支 | 日常开发提交到这里，CI 与人工验证都在此进行 |
| `main` | 稳定分支 | 只接受经过验证的合入；外部使用者默认从此分支克隆 |

约定：

- 新功能与修复直接提交到 `develop`。
- 需要合入 `main` 时，从 `develop` 合并，并确认 CI 通过。
- 不使用强制推送（force push）覆盖 `main` 与 `develop` 的既有历史。
- 功能分支请使用语义化前缀，例如 `feat/`、`fix/`、`chore/`，完成后及时删除。

## 二、环境准备

环境要求：

- Node.js >= 22.23.4
- Windows + PowerShell 5.1+ 或 Linux/macOS + bash 均可；`npm run dev` 会按平台自动选择 `start-dev.ps1` / `start-dev.sh`

```bash
# 1) 初始化 backend/.env（JWT_SECRET、AI 配置、初始管理员）
npm run env:setup        # 全平台通用（node scripts/setup-env.mjs）

# 2) 启动本机开发（自动装依赖、生成双 Prisma Client、执行 migrate、同步 core prompts）
npm run dev
```

依赖安装约定：

- **一律使用 `npm ci`，不要使用 `npm install`。** 项目 lockfile 包含特定镜像来源的 optional / peer 条目（如 `@parcel/watcher`、`@bufbuild/protobuf`），`npm install` 会按当前解析结果重写 lockfile，并整批删除数百行条目。全量安装命令：`npm ci && npm --prefix packages/contracts ci && npm --prefix backend ci && npm --prefix frontend ci`；`packages/contracts` 是前后端的 `file:` 共享依赖，漏装它会导致后端启动缺 `zod`。
- npm 11.16+ 若提示 `allow-scripts ... not yet covered`，执行 `npm approve-scripts --allow-scripts-pending` 后重跑 `npm ci`。

如需跳过 Prisma 初始化：PowerShell 用 `./start-dev.ps1 -SkipPrisma`，bash 用 `./start-dev.sh --skip-prisma`。注意该选项同时会跳过启动前的 core prompts 同步，仅适用于数据库与 prompts 已就绪的环境。

### 运行探针与重启

- `/health` 与 `/livez` 只代表进程存活；`/readyz` 才代表双库、ACTIVE Prompt 与核心运行态就绪。
- 重启后端统一使用 `node backend/restart.mjs --port=<端口>`（`--status` 查状态、`--stop` 停服务），不要手工杀端口或用裸 `ts-node` 启动。
- 起不来或行为异常时先跑 `npm run doctor`；追加 `-- --deep` 可同步执行 Prompts 对账。

局域网调试用 `./start-lan.ps1`（Windows），本机 Nginx 测试部署用 `./start-dev.ps1 -UseNginx`。更细的部署说明见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 三、质量门禁

提交前至少本地跑通与 CI 主体一致的三段检查（CI 另有历史密钥扫描、全新部署健康检查和真实库集成测试，见下）：

```bash
npm run check
```

它由五段组成：`check:static`（secret 扫描 / Prisma 校验 / 空库回放 / 后端与测试 typecheck / 前端 typecheck / LLM 契约 / lint）→ `check:quality:prepare`（迁移部署 + prompt 路由 seed，**唯一的写库段**）→ `check:contracts`（prompts 全部契约门禁：prompts:check 聚合 / core 对账 / 运行时契约 / capability / gates 目录）→ `check:arch`（路由/遥测边界、三库 schema 同步、preset 不变量）→ `check:runtime-guards`（route-input / route-error / dev:entrypoints、tools 类型与常量/自述手册、pipeline:map、文档死链等运行时与契约守卫），之后是后端与前端测试、前后端构建。

`.github/workflows/quality-check.yml` 会在 push `main` / `master` / `develop` 与 PR 时执行上述主体检查，并额外运行可达 Git 历史中的密钥扫描（`security:scan:history`）、全新部署健康检查（`fresh-deploy-health`）和真实库集成测试（`test-integration`，`RUN_DB_INTEGRATION_TESTS=1`）。`quality` job 在 `check:quality` 之后还会执行阻断的 `npm run freeze:check`（= `audit:ratchets && audit:docs`：结构棘轮 + 文档死链/格式/管线图）；`advisory-audit` job 只运行非阻断的 `audit:prompts`（重型 prompts 审计）。CI 把检查拆成 `quality`（含 `check:quality` 全段与 `freeze:check`）/ `advisory-audit`（仅 prompts 审计）/ `fresh-deploy-health` / `test-backend` 3 分片 / `test-frontend` / `coverage-merge` / `test-integration` / `build` 等 job；本地可用下列子命令复现主要三段（不含上述额外阻断项）：

```bash
npm run check:quality    # secret / prisma / 类型 / prompts 契约 / 架构 / 运行时守卫 / lint
npm run check:test       # 后端 + 前端测试（带覆盖率门槛）
npm run check:build      # 前后端构建
```

`check:test` 会强制覆盖率门槛（`backend/jest.config.js`、`frontend/vitest.config.ts` 的 `coverageThreshold` / `thresholds`），目标是防劣化：阈值按全量实测留出约 6–10pp 开发缓冲，避免既有存量或少量未覆盖新代码卡死功能迭代；调整须基于全量实测读数，不接受无依据下调。前端覆盖率已显式排除 `__tests__` 辅助文件与测试文件，分母只含生产代码。

单独运行某个环节：

```bash
npm run check:static             # 静态组：类型 / lint / 安全 / Prisma 校验（只读）
npm run check:contracts          # 契约组：prompts 契约 / capability / gates 目录（只读检查，但两个 prompt 对账默认会先 sync 写库）
npm run check:contracts:readonly # 契约组只读版：两个 prompt 对账加 --readonly，绝不 seed/写库（前提：DB 已迁移并 seed 过）
npm run check:arch               # 架构组：路由/遥测边界 / 三库 schema 同步 / preset 不变量（只读）
npm run check:runtime-guards     # 运行时守卫组：route-input / route-error / dev:entrypoints / tools / pipeline:map / 文档死链（只读）
npm run check:quality:prepare    # 写库段：迁移部署 + prompt 路由 seed（唯一会写库的门禁段）
npm run check:quality:readonly   # static + contracts:readonly + arch + runtime-guards（真正不写库，CI 之外自查用；前提：DB 已迁移并 seed 过）
npm run freeze:check             # 结构棘轮（audit:ratchets）+ 文档门禁（audit:docs），CI quality job 阻断执行
npm run typecheck:backend        # 后端类型检查（业务代码，strictNullChecks）
npm run typecheck:backend:tests  # 后端测试文件类型检查（strictNullChecks，口径同业务代码）
npm test                         # 后端测试
npm --prefix frontend run test   # 前端单测
npm run lint                     # 前后端 lint
npm run security:scan            # 当前工作区 + Git 历史的密钥扫描
```

> `check:quality` 里只有 `check:quality:prepare` 会写库（迁移 + seed）；其余四段都不写业务数据，但 `check:contracts` 里的 `prompts:core:check` 与 `prompts:runtime-contract:check` 默认会在对账前 `sync` 一次 `agent_prompts`。需要严格不写库时用 `npm run check:quality:readonly`：它由 `scripts/check-quality-readonly.mjs` 串行执行四组检查（契约段走 `check:contracts:readonly`），并对整条子进程链设置 `WENFLOW_DB_READONLY=1`，让主库/系统库/独立遥测库客户端跳过导入时的连接级 PRAGMA 初始化（否则 `journal_mode=WAL` 等会改写或创建 SQLite 文件，即使只 SELECT 也产生文件级写副作用）。只读链的前提是 DB 已用 `prisma:migrate:deploy:all` + `prompts:sync`（或完整 `check:quality`）准备过；缺表或缺少 ACTIVE prompt 行时只读对账会直接报错并提示修复命令，不会自动 seed。单独运行 `check:contracts:readonly`、`prompts:drift-check` 等命令时，如需文件级严格只读请手动带上 `WENFLOW_DB_READONLY=1`；两个 `prompts:*:check:readonly` 入口会自行设置该开关。

**提交的底线是 `npm run check` 全绿。** 如果某一步在本地无法复现，请在 PR 描述中说明，不要静默绕过。

### 本地全量 jest 偶发单点失败（Windows，非缺陷）

本地裸跑全量后端测试（默认 `maxWorkers = CPU 核数`，16 核机器即 16 个 worker 并行）时，
`src/services/admin/__tests__/model-providers.service.test.ts` 偶发一条失败，报
`RegistryEditError: 注册表文件所在目录当前不可写`（内核是 `renameSync` 撞 `EPERM`）。

**这是 Windows 在极端 IO 争用下的文件系统瞬态，不是代码缺陷，可以直接重跑。** 已核实的依据（2026-12-05）：

- 该套件单独跑、或 6 个副本并发跑，均 31/31 通过；
- 8 进程 × 4000 次「写临时文件 + rename 覆盖」压测，零错误；
- `--maxWorkers=8` 跑全量 904 套件，零失败；16 worker 才偶发；
- **CI 不会遇到**：`.github/workflows/quality-check.yml` 的分片内是 `--runInBand` 串行。

重跑仍失败才是真问题。相关既有先例：`src/services/prompt-lab/core-file-loader.ts` 对
Windows rename EPERM 有「回退直接写」的处理，`model-providers.service.ts` 没有——那是有意的，
因为注册表编辑必须原子（半截文件会让管理台读不到配置）。

### 隔离库临时目录

后端 jest 通过 `backend/scripts/jest-isolate-db.js`（setupFiles）把每个 worker 的库地址重定向到
`%TEMP%/wenflow-jest-<pid>`，并由 `backend/scripts/jest-sweep-db-tmp.js`（globalTeardown）在
整个 run 结束后统一清扫。如果 `%TEMP%` 里仍有该前缀的目录，说明是**被 kill 掉的 run**留下的
（teardown 没机会执行）；下次正常跑完会自动清掉，也可以手动删。

### 类型安全：`any` 存量冻结

`@typescript-eslint/no-explicit-any` 在前后端均设为 `error`。backend 的存量冻结清单 `backend/eslint-any-frozen.json` 已清零（当前为 `[]`）；frontend 仍在 `frontend/eslint.config.cjs` 中为旧文件保留存量白名单并临时关闭该规则：

- **新增文件禁止使用 `any`**，否则 `npm run lint` 直接失败。
- 修改白名单中的旧文件时，顺手把 `any` 换成具体类型；改干净后请把该文件从白名单中删掉（白名单只减不增）。
- 不要把规则改回 `warn`，也不要为了让新代码通过而扩大白名单。

后端 `npm run lint` 另带 `--max-warnings 240`：存量 warning（当前全是 `no-unused-vars`）只许减少，新增会直接失败。清理后请把上限同步下调；不要为过门禁上调数字。

## 四、Prompt 与 Skill 改动铁律（File-as-Truth）

这是本仓库最容易被误改的地方，改动前请先读 [doc/architecture/SKILL_PROTOCOL_V4.md](doc/architecture/SKILL_PROTOCOL_V4.md)。

核心规则：

1. **唯一人工编辑入口是 `prompts/core/*.yaml`**，它进 git，是事实源（SSOT）。
2. **没有编译产物层**（2026-12-01 删除）：core.yaml 由 loader / seed / 门禁在内存确定性编译；唯一保留的 md 是 `prompts/skill.teaching-board-design.md`（v2 遗留、无 core 源）。
3. **数据库 `agent_prompts` 只是运行时镜像**，不要直接改库，它以文件为准。

标准链路：

```bash
cd backend
npm run prompts:sync-core      # core.yaml → 内存编译 → 数据库 ACTIVE 版本
npm run prompts:backfill-core  # 升级后只补缺失节点，不覆盖已有 ACTIVE 配置

npm run prompts:lint           # 校验
npm run prompts:core:check     # 对账（默认先 sync 再比对）
npm run prompts:core:check:readonly             # 只读对账：不 seed/不写库，要求 DB 已准备
npm run prompts:runtime-contract:check:readonly # 同上（运行时契约 metadata）
```

编辑 → 编译 → 发布（守门检查）→ 可回滚的完整链路，也可以在管理端「Prompt 设计台」中完成。

### 提示词改动怎么验收：行为验收，不加静态门禁

这个项目的产出由 LLM 负责，提示词里写「必须输出 X」不等于模型真的会输出 X。
用关键字/正则断言模型输出，会把「模型不稳定 / 提示词不准」伪装成可控问题，最终只能靠不断加门禁兜底。

验收口径是行为验收：**给一段贴近真实业务的上下文 + 该 skill 的 core 编译产物，
连续跑 N 次，每次都能产出该字段且内容方向符合字段描述 = 通过。**
字段只在**部分** run 通过时，改的是提示词（让模型稳定走对方向），不是加门禁拦输出。

当前工具现状（2026-12-28）：原先的 `backend/tools/experiments/eval-field-direction.ts` 已随 detached experiments 套件整体退役，仓库里**没有**可直接运行的字段方向评测 CLI；`backend/eval-fixtures/field-direction/` 的夹具与格式说明仅作为历史场景资产保留。改动提示词时：

- 静态与契约门禁：`npm --prefix backend run prompts:check:all`、`npm --prefix backend run prompts:audit:advisory`（后者在 CI 非阻断）；
- 发布链路自带的编译/发布 Gate（如语义冻结判官）仍然生效；
- 行为验收需在测试/预发环境用真实网关按夹具场景人工抽样；若需要自动化评测，请先确认评测入口的维护归属，不要引用已删除的脚本。

## 五、数据库与迁移

仓库当前使用两个 SQLite 库：

- `DATABASE_URL=file:./dev.db`
- `SYSTEM_DATABASE_URL=file:../system.db`

相对 URL 按 Schema 目录解析。请勿继续使用旧的 `file:./prisma/*.db`，也不要把 System URL 写成 `file:./system.db`。

修改 Prisma schema 后必须同时生成迁移，并确认空库能回放出一致的结构：

```bash
npm run prisma:validate
npm run prisma:migrate:verify-clean   # 空库回放对账，CI 会跑
```

`verify-prisma-clean-replay` 报 `database drift detected` 说明迁移历史无法重建当前 schema —— 请补上缺失的迁移，不要调整校验阈值。

**换 worktree 或移动目录后必须重跑 `prisma:prepare`**：Prisma Client 会把生成时的相对路径写入 `node_modules/.prisma/client/index.js`，应用可能仍连向原目录的数据库（表现为迁移数据与运行数据分离）。请在当前工作区执行：

```bash
npm --prefix backend run prisma:prepare
```

## 六、提交信息约定

沿用仓库既有风格：`type(scope): 摘要`，正文用中文说明**现象、根因、修复、验证**。

```
fix(admin): 用户详情的协助授权提示暗色发白 + 主视图 pills 被拉成整行

一、开发视角许可提示暗色仍为白底
   .ud-grant__notice 硬编码 background:#eef5ff，暗色无覆写 →
   改用 token var(--mk-blue-bg)

验证：实机 1920 逐一确认 10 个页面主视图切换器均为状态条正下方独立行；
typecheck 通过，测试无新增失败。
```

常用的 type：`feat` / `fix` / `refactor` / `docs` / `chore` / `style`。

写清「验证方式」比写清「改了什么」更重要，它决定了别人是否能复核你的结论。

## 七、反馈问题与建议

提交 Issue 前，请先搜索是否已有同类问题。

**Bug 反馈**请尽量包含以下字段，缺少复现路径的问题往往无法定位：

| 字段 | 说明 |
|------|------|
| 复现环境 | 操作系统、浏览器、Node 版本 |
| 版本 / 分支 | 例如 `develop @ b0ba909` |
| 账号信息 | 角色（学习者 / 管理员），不要贴真实密码 |
| 前置条件 | 复现前的状态，如已有学习路径、已完成的回合数 |
| 复现步骤 | 编号列出，尽量最小化 |
| 实际结果 | 包含完整报错、日志片段或截图 |
| 期望结果 | 你认为正确的行为 |
| 影响范围 | 是否阻断主流程、影响多少用户 |
| 是否阻断上线 | 是 / 否，以及判断依据 |

**功能请求**请说明使用场景与痛点，而不只是期望的实现方式。

## 八、安全

- 提交前务必运行 `npm run security:scan`，确保没有密钥进入提交。
- 不要在 Issue、PR、日志或截图中粘贴真实的 API Key、JWT_SECRET、数据库文件。
- 发现安全问题请勿公开提交 Issue，按 [SECURITY.md](SECURITY.md) 的方式私下联系维护者。

## 九、许可

本项目采用 [MIT License](LICENSE)。提交贡献即表示你同意以该许可发布你的贡献。

Copyright (c) 2026 wenflow-org

---

## 附录 A：文档治理（doc/）

`doc/` 只收录**现行有效**的文档，并且只写结论。所有手写文档共用同一套骨架，标题后用状态行标明性质，紧接一行摘要；总索引见 [`doc/README.md`](doc/README.md)。

```text
# 标题

> 类型：<活规范｜设计方案｜参考资料｜结果台账｜生成物｜索引导航>（一句话）｜索引见 doc/README.md。
> 摘要：1–3 句结论，读者只看这一行也知道本文回答什么。

## 1. 一级章节（阿拉伯数字连续编号）
### 1.1 二级章节

## 相关文档
- [相邻文档](相对路径)：为什么相关
```

约定：一级/二级章节用阿拉伯数字连续编号（`## 1.` / `### 1.1`，可从 `## 0.` 起）；附录统一写作 `## 附录 A：标题`；文末固定 `## 相关文档`；每篇在 [`doc/README.md`](doc/README.md) 的分类表里**恰好登记一次**；正文与表格不使用 emoji 或其他符号字体表达状态（写「已实现 / 未实现 / 部分 / 待核」等文字，双向关系写成「与」）。自动生成物（`PIPELINE_MAP.md`、`PIPELINE_PROMPTS.md`）由 `pipeline:map` 生成，不套正文结构规则。

| 类型 | 放什么 | 写法 |
|---|---|---|
| 活规范 | 现行规则、契约、SSOT | 直接陈述规则；规则变了就改写对应条目 |
| 设计方案 | 设计决策及其边界 | 写清决策与理由；不保留实施计划、验收过程 |
| 参考资料 | 研究综述、语料说明 | 结论与出处；测量数据带样本量 |
| 结果台账 | 按协议登记的测量结果 | 一行结论 + 样本量 + 复算命令 |
| 生成物 | 自动生成、勿手改的索引与汇编 | 由 `pipeline:map` 生成并校验，不套正文结构规则 |
| 索引导航 | `doc/README.md` 这一类导航页 | 按读者任务与文档类型组织，不写正文结论 |

> 历史文档里仍可能出现「设计留痕 / 治理台账」等旧类型名；改到该文档时顺手归一为上述六类。

1. **新文档入库三件套**：加入根 `.gitignore` 的 doc 白名单；登记 [`doc/README.md`](doc/README.md) 总索引表（分类表恰好一次）；按上面的骨架写状态行、摘要、编号与文末「相关文档」。
2. **只留结论，不留过程**：日期、commit 哈希、issue 号、修订记录、批次台账、实施计划、验收过程、迁移叙事不进 `doc/`——这类材料只留本机（`doc/local/`、`docs/` 已 gitignore）。路线图 / 积压清单同属过程材料，`doc/architecture/REFACTOR_*.md` 已被 `.gitignore` 忽略，不再入库。规则变了就把对应条目改写成现行口径，不在文内叠「补记 / 更新 / 已修」。
3. **「不做」声明与实现一致**：实现与某文档的「不做」声明相悖时，**同一提交内**改掉该声明，不留「声明不做、实现已在」的单向断言；待办走 Issue，不写进文档。
4. **退役写一句结论**：谁退役、由谁承接、业务依据是什么；不写 commit、日期与同步过程。批量退役登记在协议文档的退役表里（如 [`doc/architecture/SKILL_PROTOCOL_V4.md`](doc/architecture/SKILL_PROTOCOL_V4.md) 附录 A）。
5. **死链与锚点守卫**：`scripts/check-doc-dead-links.mjs` 已挂进阻断的 `check:runtime-guards`（`pipeline:map:check` 同组），校验全部 tracked Markdown 的仓库内相对链接与 `#标题锚点`（标题改名会让指向它的目录 / 跳转变红）；新增死链会红 CI。
6. **格式守卫**：`npm run docs:format:check`（`scripts/check-doc-format.mjs`）校验状态行、摘要行、章节编号、文末「相关文档」与总索引登记；它与死链、`pipeline:map:check` 同属 `audit:docs`，由 CI `quality` job 的阻断门禁 `npm run freeze:check`（= `audit:ratchets && audit:docs`）执行。改完文档先跑它，失败会阻断合入。
7. **慎用 file:line 锚点**：行号漂移是文档过期的主要形态——优先用「符号 / 类名锚点」或只写文件名。

## 附录 B：共享工作树纪律

- 提交前 `git status` 全量查看；**按路径点名 `git add`**，不用 `git add -A`——并行会话可能有未提交 WIP。
- 文件被并行会话占用（工作区已有其改动）时：不编辑、不提交该文件，登记待办。

## 附录 C：常用命令索引

| 分类 | 命令 | 说明 |
|---|---|---|
| 启动 | `npm run dev` | 唯一跨平台开发入口（Windows 走 `start-dev.ps1`，其他系统走 `start-dev.sh`）；Nginx 模式用 `npm run dev -- -UseNginx` |
| 局域网调试（已弃用别名） | `powershell -ExecutionPolicy Bypass -File ./start-lan.ps1` | 仅保留脚本本体供历史排查，不再提供 npm 别名；新流程请用 `npm run dev` + 手动指定 host |
| 后端重启 | `node backend/restart.mjs --port=3011` | 类型快检 → 停旧进程 → 启动 → 等 `/readyz`；支持 `--status` / `--stop` |
| 自诊 | `npm run doctor` | 只读环境诊断；追加 `-- --deep` 同步执行 Prompts 对账 |
| 门禁 | `npm run check` | 本地主体三段（质量 / 测试 / 构建）；CI 另含历史密钥扫描、全新部署健康检查、真实库集成测试 |
| 只读门禁 | `npm run check:quality:readonly` / `freeze:check` | 前者为不写库的 static + contracts:readonly + arch + runtime-guards（要求 DB 已准备）；后者为结构棘轮 + 文档门禁（CI 阻断） |
| 测试 | `npm run test` / `test:coverage` | 后端 Jest 测试（CI 使用 `--runInBand`）与覆盖率；本地默认连进程专用的临时库（带迁移后的表结构、无数据），不碰 `.env` 指向的开发库；`JEST_FAST_TRANSFORM=0` 可退回带类型检查的完整 transform |
| 安全审计 | `npm run security:scan` / `permissions:audit` / `secrets:audit` | 只读审计；对应的 `*:repair`、`*:migrate` 才执行写库 |
| CI 排查 | `npm run ci:status` | 查询最近一次 CI 失败的 Job、步骤与错误输出 |

完整脚本索引见 [`doc/guides/DEV_SCRIPTS.md`](doc/guides/DEV_SCRIPTS.md)。
