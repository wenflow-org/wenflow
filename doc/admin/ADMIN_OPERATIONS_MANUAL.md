# WenFlow 管理端运营操作手册

> 类型：活规范（管理后台路由架构、页面职责、运营 SOP、高风险操作与初始管理员配置）｜索引见 [doc/README.md](../README.md)。
> 摘要：管理后台路由架构、各业务页面职责、高频运营 SOP、高风险操作清单与初始管理员/登录安全配置的现行说明。

> 本文档面向 WenFlow 管理后台（`/admin/*`）的运维与开发团队，涵盖路由架构、各业务页面职责、高频运营 SOP、高风险操作清单以及初始管理员与登录安全配置。索引见 [doc/README.md](../README.md)。

## 1. 概览与路由架构

### 1.1 登录与会话机制

- **入口与跳转**：访问 `/admin` 自动重定向至 `/admin/overview`；未登录访问受保护页会跳转至 `/admin/login?redirect=<原路径>`，登录后回到原深链（仅允许同源 `/admin/` 路径）。
- **鉴权方式**：后端使用 **HttpOnly Cookie** 维护会话；前端在 `localStorage`（勾选「记住本机登录状态」）或 `sessionStorage` 中保存登录标记 `wenflow_admin_session` 与账号信息 `admin_user`。
- **顶栏全局工具**：运营术语表（`/admin/glossary`）、明暗主题切换、刷新按钮，以及右上角账户菜单（退出登录）。
- **密码规则**：管理端新建或重置普通用户密码须 ≥8 位且同时包含字母与数字；初始管理员密码须 ≥12 位且包含大小写字母与数字。

### 1.2 页面地图（2 置顶 + 5 业务分组）

侧栏导航由 `frontend/src/views/admin/manifest.ts`（`ADMIN_SCENES`）单源定义，统一挂在宿主路由 `/admin/:page?` 下（组件注册见 `AdminConsole.vue`）：

| 分组 | 路由 | 页面名称 | 核心职责 | 组件 |
|---|---|---|---|---|
| 置顶 | `/admin/overview` | 平台总览 | 全站健康一屏：KPI、教学闭环、待办与事件流 | `Overview.vue` |
| 置顶 | `/admin/ops-hub` | 运营中心 | 用户反馈、成就配置、平台公告、站内通知 | `OpsHub.vue` |
| 学习业务 | `/admin/goal-conversations` | 目标对话 | 目标澄清会话监控、路径生成源头、重建与删除 | `GoalConversations.vue` |
| 学习业务 | `/admin/learning-paths` | 学习路径 | 路径状态统计与治理（下线、恢复、删除） | `OpsContent.vue` |
| 学习业务 | `/admin/teaching-sessions` | 教学会话 | 会话实时监视、异常/缺总结/建议定位 | `TeachingSessions.vue` |
| 学习业务 | `/admin/learner-state` | 学习状态 | 学习者风险与低置信排查、提醒干预、快照重算 | `LearnerCenter.vue` |
| 学习业务 | `/admin/memory-review` | 复习积压 | FSRS 到期积压、温故计划与概念归并审计 | `MemoryReviewOverview.vue` |
| 仿真评测 | `/admin/virtual-learner-cards` | 学习者卡库 | 角色卡（档案与故事池）导入与导出 | `VirtualLearnerCards.vue` |
| 仿真评测 | `/admin/virtual-learners` | 虚拟学习者 | 合成画像压测教学闭环、运行监控与卡死回收 | `VirtualLearners.vue` |
| 仿真评测 | `/admin/session-audit` | 会话评审报告 | 黑盒运行双评估（裁判终局评审 + 角色保真审计） | `SessionAudit.vue` |
| 引擎编排 | `/admin/orchestrator` | 字段流转 | 顶层 Agent 数据流转、字段旅程与字段路由 | `Orchestrator.vue` |
| 引擎编排 | `/admin/skills` | Skill 目录 | Skill 运行指标与状态管理、批量模型配置 | `Skills.vue` |
| 观测排查 | `/admin/health-center` | 健康中心 | 服务检查、契约/哈希一致性核查、事件投递失败重发 | `HealthCenter.vue` |
| 观测排查 | `/admin/execution-logs` | 执行日志 | Skill 执行日志与 Trace 链路检索 | `ExecLogs.vue` |
| 观测排查 | `/admin/token-cost` | 成本分析 | 按模型、Skill、用户维度的 Token 与成本透视 | `TokenCost.vue` |
| 系统与安全 | `/admin/people` | 用户账号 | 账号管理、角色调整、软删/恢复、批量导出 | `People.vue` / `Users.vue` |
| 系统与安全 | `/admin/audit-logs` | 审计日志 | 管理操作审计与管理员登录审计 | `AuditLogs.vue` |
| 系统与安全 | `/admin/system-settings` | 系统设置 | 模型与外部接入、数据导出、会话安全、访问与注册 | `SystemSettings.vue` |

### 1.3 二级详情页与隐藏页面

- **二级详情页**（经 `?view=<type>&id=<实体ID>` 寻址，支持刷新与分享；可附带 `includeTest=true` 查看测试/虚拟账号明细）：
  - `learner` / `user`：学习者详情（`LearnerDetail.vue`，含概览与账号信息、证据、预测校准、学习路径、教学会话、记忆与复习、记忆调度）。
  - `virtual`：虚拟学习者画像（`VirtualProfile.vue`，故事池、运行记录与会话控制）。
  - `session` / `session-real`：会话座舱（`SessionCockpit.vue`，虚拟会话控制台 / 真实会话只读监控）。
  - `path`：路径详情（`PathDetail.vue` / `PathJourneyPanel.vue`，关联目标对话时跳转座舱路径页签，否则展示孤儿路径卡片）。
  - `skill`：Skill 详情（`SkillDetail.vue`，契约、协议、提示词与运行时配置）。
  - `card` / `card-import`：角色卡详情与导入（`CardDetailPage.vue` / `CardImportPage.vue`）。
- **隐藏页面**：`/admin/glossary`（运营术语表，`AdminGlossary.vue`，顶栏帮助入口）与 `/admin/skill-workbench`（Skill 工作台，`PromptWorkbench.vue`，核心文件清单与编译同步状态）。

## 2. 各业务分组功能速览

### 2.1 置顶总览

- **平台总览（`/admin/overview`）**：聚合今日调用（真实用户口径，与昨日同时刻对照）、今日成功率、用户活跃、目标对话四项 KPI，以及教学闭环五环、Skill 调用量 Top 5、待处理事项、近 7 天活跃柱图与近 24 小时事件流。页面每 10s 自动轮询，点击 KPI、闭环节点或异常事件可直接下钻到执行日志或对应业务页。
- **运营中心（`/admin/ops-hub`）**：聚合反馈（`feedback`）、成就（`achievements`）、公告（`announce`）与站内通知（`inapp`）四个页签，顶部待办读数卡展示各模块待处理量并提供快捷跳转。

### 2.2 学习业务

- **目标对话（`/admin/goal-conversations`）**：监控目标澄清会话总量、完结率、停滞（活跃且超 7 天未更新）与未生成路径数量；支持按状态筛选、查看关联路径、重建路径（覆盖当前路径）、跳转执行链路与删除会话。
- **学习路径（`/admin/learning-paths`）**：按全平台口径统计路径、里程碑、任务与生成失败量；支持按状态与关键词筛选、进入路径详情查看各阶段任务完成度，以及下线、恢复或删除路径。
- **教学会话（`/admin/teaching-sessions`）**：每 20s 轮询监控会话状态，核心关注需关注、异常（失败/收尾失败/超时，堆积 ≥10 转红）、终态缺总结与带教学建议的会话；支持按状态、总结、课型与时间窗筛选，点击行进入真实会话只读座舱或跳转执行日志。
- **学习状态（`/admin/learner-state`）**：展示学习者快照覆盖率、平均置信度与风险分布（需关注、观察、低置信 `<50%`）；支持发送定向站内提醒、单条或批量重算学习者快照，点击行进入学习者详情。
- **复习积压（`/admin/memory-review`）**：监控 FSRS 记忆痕迹总量、当前到期积压（占比 ≥20% 或人均 ≥5 转警示）与待人工确认的概念归并项；点击行进入学习者详情的「记忆与复习 / 记忆调度」页签查看温故计划、执行或回滚归并，行内支持触发只读「重新观察」。

### 2.3 仿真评测

- **学习者卡库（`/admin/virtual-learner-cards`）**：管理角色卡的导入（YAML/JSON）与导出，角色卡仅包含档案与故事池，不创建真实用户账号。
- **虚拟学习者（`/admin/virtual-learners`）**：基于角色卡派生虚拟学习者压测教学闭环，监控完成率、系统失败率、今日调用与无响应候选，支持通过「回收无响应」干跑确认后将卡死会话批量标记为失败。
- **会话评审报告（`/admin/session-audit`）**：只读查看黑盒运行的裁判终局评审与角色保真审计报告，支持 `?session=` 深链。

### 2.4 引擎编排

- **字段流转（`/admin/orchestrator`）**：展示顶层 Agent 在总览及五个阶段内的数据流转、字段旅程与字段路由关系。
- **Skill 目录（`/admin/skills`）**：展示全部 Skill 的上线状态、成功率、平均耗时与需关注项；页头提供「批量模型配置」弹窗，点击单条进入 Skill 详情页维护协议、提示词与运行时参数。

### 2.5 观测排查

- **健康中心（`/admin/health-center`）**：每 60s 自动巡检服务可用性、文件与DB 契约与编译哈希一致性、技能对账及完成度，并提供「事件投递失败」重发入口。支持对 `w4-corehash`、`field-routing`、`field-routing-contract`、`snapshots` 四项可修复检查执行备份后一键修复。
- **执行日志（`/admin/execution-logs`）**：提供日志列表与 Trace 链路双视图，支持按时间窗、Skill、状态、错误类别、Trace ID、Session ID 与关键词检索，支持 URL 参数（`agent/status/cat/range/q/trace/session/test/from/to`）直达现场。
- **成本分析（`/admin/token-cost`）**：支持 7 / 30 / 90 天时间窗，展示调用成本、已定价调用、总 Token 与失败数，提供按 Skill、按用户（支持搜索）、按模型排行及 CSV 导出。

### 2.6 系统与安全

- **用户账号（`/admin/people`）**：展示全部非虚拟账号（测试/审计账号在行内标注「测试」），支持搜索与角色/活跃度筛选、新建/编辑用户、角色切换、软删除与恢复、批量删除及 CSV 导出。
- **审计日志（`/admin/audit-logs`）**：包含操作审计与管理员登录审计两个页签，支持按时间窗与失败动作下钻；登录审计行可直达「会话安全」排查会话归属。
- **系统设置（`/admin/system-settings`）**：包含四个页签（`?tab=api|export|security|access`）：
  - **模型与外部接入（`api`）**：配置主通道连接与调用策略（最大重试、重试间隔、全站共享 RPM 上限）、对话/向量/重排/决策能力模型（支持拉取上游清单、配置参数与单价、单行连通性测试），以及联网搜索/网页抓取的外部检索配置。
  - **数据导出（`export`）**：只读导出账号与学习、运营与对话、日志与审计六张业务表（不含密码哈希、API Key 等敏感字段）。
  - **会话安全（`security`）**：查看管理员活跃与历史会话，支持单条或批量吊销活跃会话及清理历史记录。
  - **访问与注册（`access`）**：配置后台来源访问策略（`loopback` / `private` / `any` + IP 白名单）、出站网络策略及用户注册开关。

## 3. 高频运营 SOP

### 3.1 SOP-1 链路与会话异常排查

1. 在 `/admin/overview` 观察顶部结论条与教学闭环状态；若成功率下降或教学会话异常，跳转 `/admin/teaching-sessions` 点击「异常」或「缺总结」KPI 卡定位问题会话。
2. 点击异常会话进入只读座舱，随后跳转 `/admin/execution-logs` 按 `sessionId` 查看完整调用链路与 `errorCategory`（终态缺总结按节点 `teaching-wrapup` + 失败态排查）。
3. 若怀疑配置或编译产物不同步，打开 `/admin/health-center` 查看四张概要卡：可自动修复项直接执行「修复」（自动备份并记审计日志），手动项点击「查看 →」前往字段流转页同步或前往 Skill 详情「协议」页签发布。
4. 若存在后台任务（画像更新、成就发放等）未送达，在健康中心的「事件投递失败」区核对范围后重发。

### 3.2 SOP-2 模型接入、切换与成本排查

1. 打开 `/admin/system-settings?tab=api`，在对话模型、向量模型或重排模型卡片点击「＋ 添加模型」，配置服务地址、API Key 与调用策略，拉取并勾选要引入的模型。
2. 在模型行点击「配置」维护能力声明（思考、推理挡位、视觉）、调用限制与单价，点击「测试」验证连通性；通过行内 `⋯` 设为「默认」（对话）或「启用」（向量/重排）。
3. 如需为单个或多个 Skill 指定独立模型与推理参数，可在 `/admin/skills` 页头使用「批量模型配置」，或进入 Skill 详情的「运行时」页签点击「配置」调整。
4. 成本异常时打开 `/admin/token-cost`，选择 7 / 30 / 90 天窗口，依次核查按 Skill、按用户与按模型排行，结合失败数下钻执行日志，必要时导出 CSV 归档。

### 3.3 SOP-3 学习者状态与复习积压排查

1. 在 `/admin/learner-state` 点击「需关注」或「低置信」KPI 卡定位目标群体，点击行进入学习者详情查看「证据」时间线与「教学会话」记录。
2. 如数据疑似陈旧，在学习状态页执行单条或批量「重算」；确需人工介入时点击「发提醒」下发定向站内学习通知。
3. 在 `/admin/memory-review` 观察「当前到期」占比（默认按待复习量倒序），点击行进入学习者详情的「记忆与复习」页签核查课内温故计划的检索成功率与「需回路径重学」项。
4. 处理概念重复时，通过行内「归并候选 / 散键 / 待确认」数字直达「记忆调度」页签：默认仅勾选可自动执行项，人工确认项须核对概念 A/B 理由后再执行；若误合并可在已执行列表中执行「回滚」。

### 3.4 SOP-4 目标澄清与路径生成失败处置

1. 在 `/admin/overview` 点击教学闭环「路径规划」的失败计数，或直接进入 `/admin/learning-paths` 筛选「生成失败」。
2. 查看失败路径详情后，回到 `/admin/goal-conversations` 搜索对应用户或会话，核对澄清轮次与状态，通过行内 `⋯` 执行「重建路径」。
3. 若反复失败，前往 `/admin/execution-logs` 按该会话 `sessionId` 或 `goal-conversation` / `path-planning` 节点追查上游模型或 Schema 报错。

### 3.5 SOP-5 虚拟学习者压测与卡死回收

1. 在 `/admin/virtual-learner-cards` 导入或确认角色卡，再前往 `/admin/virtual-learners` 派生虚拟学习者并启动压测。
2. 观察「无响应候选」KPI 与会话状态；出现卡死时点击「回收无响应」，先核对干跑清单再确认批量标记失败。
3. 压测结束后，在虚拟学习者画像页点击运行记录进入 `/admin/session-audit` 复核裁判终局评审与角色保真审计结果。

### 3.6 SOP-6 内容、账号与通知运营

1. 新用户排查：在 `/admin/people` 按昵称、邮箱或 ID 检索账号状态与角色，点击行进入学习者详情确认其目标对话、路径与学习行为。
2. 运营触达：在 `/admin/ops-hub` 依次处理用户反馈、维护成就规则、发布平台公告或下发站内通知。

## 4. 高风险与破坏性操作清单

### 4.1 风险操作一览

| 操作 | 所在位置 | 业务影响 | 可逆性 |
|---|---|---|---|
| 删除 / 批量删除用户 | 用户账号 行 `⋯` / 批量条 | 软删账号使其无法登录，保留历史数据 | 可在「已删除」列表恢复 |
| 删除学习路径 | 学习路径 行 `⋯` | 级联删除路径下全部里程碑与子任务 | **不可撤销** |
| 下线 / 恢复路径 | 学习路径 行 `⋯` / 路径详情 | 用户端立即可见或不可继续学习 | 可逆 |
| 删除目标对话 | 目标对话 行 `⋯` | 删除该目标澄清会话 | **不可撤销** |
| 重建路径 | 目标对话 行 `⋯` | 重新生成并覆盖当前路径 | 旧版本不可恢复 |
| 执行 / 回滚概念归并 | 学习者详情 · 记忆调度 | 合并重复记忆痕迹或还原合并前快照 | 可在页面内单次回滚 |
| 回收无响应会话 | 虚拟学习者 页头 | 将超阈值无写入的卡死会话标记为失败 | 不可逆（执行前提供干跑清单） |
| 吊销管理员会话 / 下线全部 | 系统设置 · 会话安全 | 被吊销者立即失去后台访问权限 | 需重新登录 |
| 重新发送失败事件 | 健康中心 · 事件投递失败 | 按事件类型整批重新入队处理，可能触发重复副作用 | 视业务事件而定 |
| 健康中心一键修复 | 健康中心 | 备份后改写配置、编译产物或数据库对账状态 | 自动备份并记录审计日志 |
| 发布 Prompt / 修改运行时配置 | Skill 详情 · 协议与运行时 / 系统设置 | 直接变更线上生效的提示词或模型路由 | 需按发布流程回滚 |

> 数据导出（系统设置 · 数据导出、用户批量 CSV）为只读操作，不含密码哈希、API Key 等敏感字段。

### 4.2 确认机制与操作建议

- **确认分级**：读取/筛选/导出类操作即时生效；角色变更、恢复、重算、重建路径、一键修复触发普通确认；删除、下线、归并、回收卡死、吊销会话触发红色危险确认。
- **操作建议**：执行不可逆操作前核对目标 ID 与影响范围；路径与账号治理优先使用「下线」「软删」等可逆动作；批量操作（回收无响应、死信重发、概念归并）先核对干跑清单。
- **内置保护**：管理员无法删除自己、无法降级最后一名管理员、无法吊销自己当前活跃会话（后端返回 `409`）。

## 5. 初始管理员与登录安全

### 5.1 初始管理员配置

后端启动时按 `backend/.env` 自动创建初始管理员；数据库已有管理员时跳过。

- `INIT_ADMIN_NAME` 未配置时默认为 `admin`。
- 开发环境未配置 `INIT_ADMIN_PASSWORD` 时使用默认口令 `ChangeMe_2026_Admin`；生产环境（`NODE_ENV=production`）拒绝默认口令，必须显式配置，否则跳过创建并告警。
- 密码至少 12 位，包含大小写字母和数字；已有管理员不会因修改环境变量而更新密码。
- 弱口令、初始用户名/邮箱被普通用户占用或数据库写入失败时，后端拒绝启动。

```env
INIT_ADMIN_NAME=admin
INIT_ADMIN_EMAIL=admin@wenflow.local
INIT_ADMIN_PASSWORD=<set-a-unique-strong-password>
```

### 5.2 访问策略

管理员来源策略可通过「系统设置 → 访问与注册」持久化至 System DB 并热生效；环境变量仅在数据库未配置时作为默认值：

```env
# loopback: 仅本机（localhost / 127.0.0.1 / ::1）
# private: 本机与 RFC1918 局域网（默认推荐）
# any: 不限制来源（不建议直接暴露于公网）
ADMIN_ACCESS_MODE=private
ADMIN_ALLOWED_IPS=
```

生产环境远程管理建议通过 VPN 或受控反向代理接入并配置精确 IP 白名单。反向代理场景下需核对 `CORS_ORIGIN`（不带尾部 `/`）与 `TRUST_PROXY`（填写直连后端的代理 IP/CIDR，禁止设为 `true`），且后端端口不得绕过代理直接对外暴露。

### 5.3 忘记密码与登录排查

- **忘记密码**：不要删除数据库。应先备份主库与数据库加密 Keyring，通过受控维护脚本为目标管理员写入新的 bcrypt 哈希，吊销其现有会话并审计恢复记录。尚未创建任何管理员时，可设置 `INIT_ADMIN_PASSWORD` 后重启，或在 `backend` 目录运行 `node scripts/create-admin.js`（脚本读取 `backend/.env`，依赖与后端一致使用 `bcryptjs`；未配置口令时仅 `NODE_ENV=development|test` 可回退内置默认口令）。
- **启动无管理员**：检查 `INIT_ADMIN_NAME` / `INIT_ADMIN_PASSWORD`、库内是否已存在管理员及后端数据库/Prisma 日志。
- **反代后登录异常**：核对 `CORS_ORIGIN`、`TRUST_PROXY` 与后端端口暴露情况。首次登录后应立即修改默认密码，严禁将 `backend/.env` 提交至仓库。安全与泄露响应要求见 [`SECURITY.md`](../../SECURITY.md)。

### 5.4 发布前检查

```powershell
npm run security:scan
npm run check
```

---

## 相关文档

- [ADMIN_VISUAL_LAYER_SPEC.md](./ADMIN_VISUAL_LAYER_SPEC.md)：管理端视觉语言、令牌、共享原语与表格契约
- [ADMIN_TERMINOLOGY.md](./ADMIN_TERMINOLOGY.md)：管理端术语、禁用叫法与术语守卫规则
- [ENVIRONMENT_VARIABLES.md](./ENVIRONMENT_VARIABLES.md)：未进示例文件的运行期环境变量登记与风险分级
- [设计文档索引](../README.md)：全量文档导航与格式约定
