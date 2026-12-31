# 开放专题包（Open Topic Pack）设计

> 类型：活规范（B 端专题包的声明契约、三源资料池语义、注入链路与验课口径）｜索引见 [doc/README.md](../README.md)。
> 摘要：开放专题包是 B 端预设的教学主线：声明与范围、三源受控资料池、验课与入口开放、资料注入 Goal/Path 的链路与验收口径。
> 代码为准：本文所有常量、字段、通道与门限均抄自 `backend/src/services/topic-pack/*`、
> `backend/src/services/materials/*`、`backend/src/coordinators/path.coordinator.materials.ts`、
> `backend/src/services/learning/goal-conversation.service.ts`、
> `frontend/src/views/admin/TopicPacks.vue`、`frontend/src/views/learner/V2GoalConversation.vue`。
> 本文不描述过程稿；与代码冲突时以代码为准，并回头修正本文。

> **用词**：B 端界面把专题包叫作「方向」——运营中心的页签是「平台方向」，部署默认专题叫「主方向」。
> 本文与代码沿用专题包 / topic pack / `DEFAULT_TOPIC_PACK_SLUG`，指的是同一个东西。

---

## 1. 定位

专题包是**运营侧预设的一条教学主线**：一套声明（方向、受众、覆盖范围、明确排除项）+ 一批受控资料 +
一个验证过的入口。学习者发起目标会话时由服务端静默绑定（部署默认专题或专属链接），
Goal/Path 直接在这条主线内收窄，而不是从零泛化澄清；学习者端看不到任何专题界面。

四要素与代码落点：

| 要素 | 业务含义 | 落点 |
|---|---|---|
| 声明 | 名称 / slug / 受众 / include / exclude / 状态 | `topic_packs` 行 + `TopicScopeDeclaration` |
| 资料池 | 上传 / 本地目录挂载 / MCP 同步，单包 ≤ 100 份且导入整包 ≤ 50MB（池容量与在线窗口解耦） | `topic_pack_materials` + 文件系统 `topic-<packId>/` + `_atlas.json` |
| 索引 | 同步编译 L0 全景地图 + 低并发后台离线补齐 Brief 与向量索引 | `topic-pack-atlas.service.ts` + `POST /:id/reindex` |
| 验证 | 一键指派贴合本专题的正交虚拟学习者跑 Goal→Path，产出边界/引用/KC 完整度/成本 | `topic_pack_validation_runs` + `topic-pack-validation-scenario.service.ts` |
| 开放 | 部署默认专题或专属链接（`?topic=<slug>`，可选口令）；学习者无感，可随时关闭 | `DEFAULT_TOPIC_PACK_SLUG` + `entryEnabled` + `resolveLearnerTopicPack` |

位置：运营中心 → 平台方向（`/admin/ops-hub?tab=topic`）。与「系统设置」解耦：方向是内容运营，不是平台配置。

一套平台一个主方向：B 端页面只围绕部署默认专题组织，进页签直接落在它的工作台（顶栏 + 页头 + 上线检查 + 三个分区页签：资料池 / 验课 / 范围与入口）；
其余专题包收在「全部方向」列表里，只通过专属链接开放。未配 `DEFAULT_TOPIC_PACK_SLUG`、或它指向的包不存在时，
页面停在列表并给出提示。主方向只在这里只读展示，改它要动部署配置。

---

## 2. 硬约束（决定实现方式，不可绕过）

1. **引用必须逐字可核**：`material-refs.ts` 的 `isQuoteVerbatim` 会丢弃无法在原文中定位的引用。
   因此 MCP / 本地目录只能**同步为快照**（把抽取后的 Markdown 落到专题目录），**不做逐轮实时检索**。
   实时检索进来的片段没有落盘原文，引用会被静默丢光。
2. **资料是文件系统存储，不是 DB 表**：`MaterialRecord` 写在
   `<MATERIAL_UPLOAD_DIR>/<ownerKey>/<id>.md|.json`。专题资料归属键为 `topic-<packId>`
   （`topicOwnerKey()`，字符白名单化并截断 64），与用户 id、`card-<profileId>` 并列且不冲突。
3. **既有 3 份档位不能放宽，未启用专题零影响**：普通会话/路径仍是 3 份；未配置 `DEFAULT_TOPIC_PACK_SLUG` 且未携带专题引用时，`resolveLearnerTopicPack` 直接短路返回 `null`（0 DB 查询），Goal / Path / Stage / Teaching 全链路逐字节不变。携带 `topicPackId` 时，资料池容量升至 100 份，但在线窗口恒定受控（Goal = L0 全景地图 + Top-8 详细摘要；Path = Top-12 文档级 RAG；Stage / Replan = 按阶段二次 RAG Top-6；Teaching = 按需跨包补充检索 ≤2 段）。
4. **自动扫库与语义召回不能串味**：`listMaterials(owner)` 不纳入 `topic-*` 目录；只有显式挂载才通过 `[userId, topicOwnerKey(packId)]` 跨归属读取；显式 `materials=[]` 的普通路径不做全库语义兜底，有绑定资料的路径语义兜底仅限路径资料集内且过最低相关性阈值。

---

## 3. 数据模型

```prisma
model topic_packs {
  id             String   @id @default(uuid())
  slug           String   @unique          // 小写字母/数字/连字符，3–64，首尾非连字符
  title          String
  summary        String?
  audience       String?
  scopeInclude   String?                   // JSON string[]，空列表存 null
  scopeExclude   String?                   // JSON string[]，path 的硬底线
  status         String   @default("draft") // draft | active | archived
  accessCodeHash String?                   // bcrypt；null = 无口令
  entryEnabled   Boolean  @default(false)
  lastSyncedAt   DateTime?
  createdBy      String?
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  materials      topic_pack_materials[]
  validationRuns topic_pack_validation_runs[]
  @@index([status, updatedAt])
}

model topic_pack_materials {
  id          String   @id @default(uuid())
  packId      String
  materialId  String            // topic-<packId> 目录下的记录 id
  sourceKind  String            // upload | local_dir | mcp
  displayName String
  sourceRef   String?           // 本地目录 realpath 绝对路径 / MCP 工具寻址串（serverId:toolName 或已配置工具 id）
  contentHash String?           // sha256:...，三态 diff 的幂等键
  ordinal     Int      @default(0)
  createdAt   DateTime @default(now())
  pack        topic_packs @relation(fields: [packId], references: [id], onDelete: Cascade)
  @@unique([packId, materialId])
  @@index([packId, ordinal])
  @@index([sourceKind])
}

model topic_pack_validation_runs {
  id           String   @id @default(uuid())
  packId       String
  status       String   @default("running")   // running | completed | failed
  requestedBy  String?
  personaCount Int      @default(2)
  profileIds   String?                       // JSON string[]
  resultsJson  String?                       // ValidationPersonaResult[]
  summaryJson  String?                       // ValidationSummary
  error        String?
  startedAt    DateTime @default(now())
  finishedAt   DateTime?
  pack         topic_packs @relation(fields: [packId], references: [id], onDelete: Cascade)
  @@index([packId, startedAt])
  @@index([status, startedAt])
}
```

`goal_conversations.topicPackId String?`（+ 索引）记录会话归属；边界声明快照写入
`collectedData.topicScope`。两个字段只在请求携带 `topicPackId` 时出现，普通会话载荷逐键不变。

---

## 4. 声明契约

`TopicScopeDeclaration`（`topic-pack.contract.ts`）：

```ts
{ id, slug, title, audience: string|null, include: string[], exclude: string[] }
```

- **include**：本轮覆盖范围，用于组织主线，不作硬门禁。
- **exclude**：**硬底线**。`prompts/core/path-planning.yaml` 明确要求不得写入里程碑/任务；
  验课 canary 也以此判 G1。
- 归一化：单条 ≤ 200 字、最多 20 条、去重保序；存库时空列表写 `null`，读库损坏一律回落 `[]`。
  不校验「exclude 必须与 include 不重叠」——运营可以先划大范围再排除子项。
- 状态机：`draft` 可直接进入 `active` 或 `archived`；`active` 可进入 `archived`；`active` 与 `archived` 都可回退 `draft` 重新编辑；非法跃迁返回中文原因。入口开放条件固定为 `status === 'active' && entryEnabled === true`（`isEntryOpen`）。
- 口令：≥ 4 位，`bcrypt` 存哈希；显式 `topicPackId` 与入口链接都校验口令，部署默认专题不校验（见 §6.3）；后台不经手明文。

---

## 5. 三源资料池

统一返回 `TopicSyncResult = { added[], updated[], removed[], failed[{name,reason}] }`，
单个文件失败不阻塞其余文件。单包容量上限 `TOPIC_PACK_MATERIAL_LIMIT = 100`（与在线 Prompt 窗口解耦）。
每次入库、导入、本地重扫、MCP 同步、摘除或重排后，同步编译 L0 专题全景地图 `_atlas.json`（`<20ms`），
并触发单飞后台低并发队列（并发 2 + 120ms 节流）离线补齐每份资料的 Brief 摘要与向量索引；
运营也可在资料池面板点击「重建索引」（`POST /api/admin/topic-packs/:id/reindex`）手动触发。

### 5.1 上传（upload）

后台 `multer` 接收 ≤ 10 个文件 × ≤ 10MB，走既有 `parseDocument` → `writeMaterial` 到
`topic-<packId>` 目录。与 C 端上传同解析闸门，不另立格式标准。

### 5.2 本地目录（local_dir）

- 白名单根 `TOPIC_PACK_ALLOWED_ROOTS`（优先 `path.delimiter` 分隔，非 Windows 下支持 POSIX `:`，同时兼容 `;`）；未配置则**该来源不可用**（fail-closed）。
- 运营填白名单内的子目录；`realpath` + 前缀校验防穿越，单次 ≤ `LOCAL_DIR_MAX_FILES = 120` 个文件。
- 重扫按 `contentHash`（抽取后 Markdown 的 sha256）做三态 diff：新增入库、内容变化更新、源文件消失时**软归档**（`archiveMaterial` + 删索引行，保留历史磁盘正文防在学渐进路径 404）。未变化零写入，可反复点。

### 5.3 MCP（mcp）

- 复用现有 `McpGateway`：选 server + tool + 参数模板，同步时取回文本。
- `extractMcpText` 兼容常见返回形状；`splitMcpDocument` 按 Markdown 标题切分为独立资料快照。
- `sourceRef` 记录工具寻址串（如 `serverId:toolName` 或已配置工具 id），便于回溯；同 `toolId` 上游消失的旧快照同样执行**软归档**；单次 MCP 工具抛错 / `isError` / 空文本直接抛 `TopicPackError(..., 502)` 整体失败，仅切分后的单篇解析失败或超 100 份上限才记入 `failed[]` 且不阻塞其余文档。
- **不做实时检索**，理由见 §2.1。

### 5.4 生命周期

- 删除专题（`DELETE /:id`）级联删 `topic_pack_materials` 行，并 `purgeTopicPackMaterials` 清理目录。
- 摘除单份资料、排序（`ordinal`）都在资料面板内完成；`listPackMaterialViews` 返回字符数/章节数，
  读不到正文的记录不返回空壳。
- 归档专题不再允许验课；入口自然失效（`isEntryOpen` 为假）。

---

## 6. 注入链路

### 6.1 Goal：两条解析通道

| 通道 | 函数 | 门槛 | 用途 |
|---|---|---|---|
| 入口（C 端） | `resolveEntryTopicPack` | 必须 `active + entryEnabled` | 学习者从专属链接进入 |
| 验课（B 端） | `resolveTopicPackForValidation` | 只排除不存在/已归档 | 开放**之前**验证草稿包 |

为什么必须分开：验课发生在开放之前。若复用入口门槛，草稿包的验课会静默退化成一段与专题无关的
普通会话，却仍显示「已完成」——这是最坏的假阳性。回归测试见
`__tests__/topic-pack-entry-vs-validation.test.ts`。

注入行为（`goal-conversation.service.ts`）：

- `options.topicPackValidation === true` 走验课通道，否则走学习者通道。
- 资料口径按通道分：
  - **学习者通道：包内资料是底座**（`mergeLearnerMaterialIds`）。个人资料在前、包内资料补足到 `GOAL_TOPIC_MATERIAL_ATTACH_LIMIT = 100` 份；
    发起与**每个回复回合**都重新合并。恢复会话（`GET /api/goal-conversation/:cid`）时自动剔除当前包内资料 ID，仅向前端回显学习者个人挂载，避免包更新后前端把旧包 ID 当个人上传回传。
  - **验课通道口径不变**：未显式给 `materialIds` 时取包内全集，显式给了就尊重显式列表。
- 会话行写 `topicPackId`，`collectedData.topicScope` 存边界快照（含 `title/audience/include/exclude`）。
- **Goal 在线预算解耦**：当专题包超过 8 份资料时，不再在线并发给 48+ 份全量生成 Brief，而是注入确定性、跨用户逐字节恒定的 L0 专题全景地图（`topicAtlas`，按 `scopeInclude` / 文档类型聚类）+ 按学习者本轮意图召回的 Top-8 详细摘要（`GOAL_EXPLICIT_DETAILED_BRIEF_LIMIT = 8`），兼顾全景视野与 KV 缓存命中。
- `goal-conversation` 提示词看到 `topicScope` 时跳过「想学多深/覆盖哪些」的泛化澄清，
  改为对齐起点与节奏，并尊重 exclude。

### 6.2 Path / Stage / Replan / Teaching：分层文档级 RAG 与边界闭环

- **Path 规划**：`path.coordinator.materials.ts` 通过 `[userId, topicOwnerKey(packId)]` 读取完整池（最多 100 份）；若池内资料超过 `MAX_TOPIC_PACK_MATERIALS = 12`，由 `rankMaterialsForQuery`（词法 + 离线缓存向量 `0.7*Top1+0.3*Top2` + 可选 Rerank）选出最贴合该学习者目标的 Top-12 份打包送入路径规划（豁免 `applyPlanningMaterialScope` 误裁）。
- **Stage 任务设计与动态重排（Replan）**：共用 `stage-materials-resolver.ts`（`resolveStageMaterialsForMilestone`）。对大规模专题包，每个里程碑按本阶段 `title/goal/description` 做一次二次文档级 RAG（Top-6 份按需打包并入本阶段投影，单次 Prompt 稳压 ≤10 份），再叠加多资料唯一键 `${materialKey}::${id}` 的章节语义排序与三分位覆盖配额；`path-task-design` 同时下发 `topicScope` 边界并优化跨里程碑 KV 前缀缓存。
- **KC 映射抗瞬态抖动**：`executeKcMapperWithRetry` 在遇到上游超时 / 429 / 5xx 时自动退避重试一次，降低大包生成出现 `kcStatus: degraded` 的概率。
- **Teaching 课堂**：`TeachingContextBuilder` 透传 `topicScope`（`exclude` 硬边界闭环到课堂）并支持 `[userId, topicOwnerKey(packId)]` 跨归属读取原文窗口；当学生在专题课堂提出实质性追问且 `supplementaryMaterial` 槽位为空时，`recallTopicPackExcerptsForTurn` 仅检索包内已有离线缓存向量的其它资料（≤2 段、≤1200 字），通过动态尾部 `supplementaryMaterial` 注入，不击穿 KV 前缀缓存，非专题路径零执行。
- 投影层分档：
  `TOPIC_PATH_MATERIAL_LIMITS`（path，12 份/10 节/5 要点/300 字 tldr）、
  `TOPIC_STAGE_MATERIAL_LIMITS`、`TOPIC_TEACHING_MATERIAL_LIMITS`。
  无专题时 `limitsForMaterialScope` 返回既有常量，逐字段相等。
- `path-planning.yaml` / `path-task-design.yaml` / `teaching-turn.yaml` 的边界段只在 `topicScope` 存在时生效：
  exclude 不得进里程碑、任务或课堂讲解；audience 只用于对齐起点与举例，不作阶段命名；title 是主线，
  不得扩成相邻学科全景。
- title 是**软主线**，不是用户目标的替代品：当学习者明确诉求与专题严重不符时，模型可能按
  学习者诉求组织路径（资料仍限包内，exclude 仍为硬底线）。入口应按受众投放；若业务要求
  严格强制专题方向，应在投放与入口文案上收敛，不要依赖模型改写用户诉求。

### 6.3 学习者无感：会话归属由服务端绑定

**学习者看不到任何专题界面**（2026-12-13）：专题是运营在 B 端划定的主线，部署本身就是给学习者的服务，
入口条、口令输入框、「暂未开放」提示与聚焦态都已移除。归属在 `POST /api/goal-conversation/start`
的路由层解析（`resolveLearnerTopicPack`），取第一个成立的引用：

| 优先级 | 引用 | 口令 |
|---|---|---|
| 1 | 请求显式带 `topicPackId`（兼容保留，Web 端不再上送） | **校验**：包设了口令就必须带对的 `topicCode`（无口令包不受影响） |
| 2 | 入口链接 `?topic=<slug>`，随请求体 `topicSlug` / `topicCode` 透传 | 包设了口令就必须带对的 `?code=` |
| 3 | 部署默认专题 `DEFAULT_TOPIC_PACK_SLUG` | **不校验** |

- 都不成立 = 普通会话，不向学习者报错；未配默认专题且请求不带引用时不触 DB，行为与引入专题前逐键相同。
- 部署默认专题不校验口令：它是运营在部署配置里的显式决定，且学习者端已没有输入口令的地方。
- 口令保护显式 `topicPackId` 与入口链接两条引用通道：显式 id 对应的包设了口令时，同样必须带对的
  `topicCode`；缺/错口令**不绑定该包**，按后续优先级回落（链接 `topicSlug` + `topicCode` → 部署默认 →
  普通会话）。入口链接必须自带 `?code=`，否则同样按下一级引用走。
- 验课与虚拟学习者直调 service 走 `resolveTopicPackForValidation`，不经过 `resolveLearnerTopicPack`，
  因此不受入口口令影响（可在开放前验课）。
- 默认包同样必须 `active + entryEnabled`：运营在后台关掉该包的「启用」或「入口」，新会话即静默回到
  通用目标页。`DEFAULT_TOPIC_PACK_SLUG` 只决定「用哪个包」，每次请求读取，后台页头会标明它。
- **只挂在 HTTP 入口**：虚拟学习者与验课直调 service，不经过这条路由，不受默认专题影响。
  反过来，配了默认专题的部署上，所有经 HTTP 发起的目标会话（含打这条接口的脚本）都会绑定它。
- 前端只做一件事：把 URL 上的 `?topic=` / `?code=` 原样交给 `useGoalLive.setTopicEntryRef`，
  随 start 透传（`onMounted` 里先于 `?seed=` 自动发送同步）。挂载列表始终上送本页的显式口径，
  包内资料由服务端合并，前端不感知专题。专题资料不进个人挂载 chips（那是「用户自有资料、
  最多 3 份」的口径）。`GET /api/topic-packs/:slug[/materials]` 保留给链接核验与验收脚本，C 端不再调用。

---

## 7. 验课契约

### 7.1 编排

`POST /api/admin/topic-packs/:id/validate` 立即返回 `{ runId, status: 'running', personae }`，
后台由 `runBackgroundTask` 继续跑；前端 4s 轮询 `GET /:id/validate/:runId`。

单画像流程：

1. **正交主题场景合成与画像复用（Topic Pack v2）**：`topic-pack-validation-scenario.service.ts` 基于当前专题包的 `title/audience/scopeInclude/scopeExclude` 与 L0 地图，确定性生成三类正交试课角色——`novice_urgent`（新手急用）、`experienced_systematic`（进阶体系）、`boundary_probe`（边界探针；仅当包声明了 `scopeExclude` 时出现，正向角色绝不注入 `scopeExclude` 以避免污染）。通过 `storyContextOverride` 覆盖虚拟学习者当次目标情境，保留其真实沟通风格与节奏特征，即便环境里只有 1 个带账号的 `builtin` 画像，也可安全复用于 2 个正交角色，彻底消除「拿线性代数画像测客服专题导致 G3=0」的样本错配。
2. `createSessionForProfile(profileId, { hasStoryContextOverride: true, storyContextOverride: input.syntheticStory, topicPackId: input.packId, blackboxOperatorId: 'topic-pack-validator' })` 创建仿真会话（必须传 `hasStoryContextOverride: true`，否则会忽略 override 改读原故事池）。
3. 驱动 Goal 与 Path：`drivePersonaSession` 走 `blackbox-api` 单轨（`blackboxVirtualLearnerRunner.runCommand` + `autoStep` 循环驱动 Goal，`observe` 轮询直至出现 `start_learning`）。
4. 整段用 `runWithContext({ userId, sourceEntry: 'simulation', callerAgent: 'simulation-agent', sessionId })`
   包裹，否则 `agent_call_logs.sessionId` 为空、成本归零。

### 7.2 结果语义

`ValidationPersonaResult.status`：`pending | goal_not_converged | path_ready | path_timeout | failed`。
如实记录，不把超时/失败洗成通过。每条结果同时记录 `scenarioRole`、`openingPreview`、`kcStatus`（`ready | degraded | missing`）、`injectedMaterials`（实际注入路径窗口的份数）与 `referencedMaterialIds`（真实引用到的包内资料 ID 列表）。

`ValidationSummary`：

```ts
{ personaCount, pathReady, canaryHits, personasWithRefs,
  uniqueReferencedMaterials, kcDegradedCount,
  totalPromptTokens, totalCompletionTokens, totalUsd: number|null }
```

- `pathReady`：`status === 'path_ready'` 的画像数。
- `canaryHits`：排除项出现在**学习者可见结构**里的总命中数（已自动过滤「不包含/排除/不涉及 X」等否定声明，必须为 0）。
- `personasWithRefs`：至少产生 1 条包内真实引用（按 `usage.refCounts` 计，不再把「仅注入未引用」的 `adoptedIds` 算作通过）的画像数。
- `uniqueReferencedMaterials`：跨所有验课画像累计真实引用到的独立包内资料份数。
- `kcDegradedCount`：知识图谱（KC 映射）降级不完整的画像数。
- `totalUsd`：所有调用均命中有效单价（`unpricedCalls === 0`）才给数；否则 `null`（「未知」不等于「0 元」）。

### 7.3 Canary 边界法

每个 fixture 的 `scopeExclude` 放一个**真实存在于某份资料里**的词（如 S3 排除「竞赛题」，
真题册确有该章节）。扫描范围只限 `path.title` + 里程碑标题/描述 + 任务标题/描述：

- 不扫 `aiPromptTemplate` 原文。模板里必然带着 `normalizedInput.topicScope.exclude` 声明本身，
  扫模板会把「声明了排除」误判成「路径里出现了排除项」——2026-12-07 真实跑批吃过这个假阳性，
  `__tests__/topic-pack-validation.test.ts` 有对应回归用例。
- 命中记 `{ term, where: 'path-title'|'milestone'|'task' }`，前端逐条展示。

### 7.4 僵尸运行对账

后台任务随进程死亡而中断，DB 行会永远停在 `running`。`failInterruptedValidationRuns()` 以当前进程存活集合 `liveValidationRunIds` 为准：启动时全量、某方向验课起跑前单包（传 `packId`），把不在存活集合中的 `running` 行立即置为 `failed`，不比较 `startedAt`、没有 30 分钟阈值；`error` 写「验课中途停止（服务重启或任务异常退出），请重新验课」，不阻断启动（`bootstrap/schedulers.ts`）。

---

## 8. 导入导出（共建）

`GET /:id/export` 返回（显式记录 `topic-pack-export` 元数据审计日志，只记包标识/份数/字符数，绝不落正文）：

```json
{
  "format": "topic-pack",
  "version": 1,
  "exportedAt": "2026-12-07T...",
  "pack": { "slug": "...", "title": "...", "summary": null, "audience": "...",
            "scopeInclude": [], "scopeExclude": [] },
  "materials": [{ "displayName": "...", "sourceKind": "upload",
                  "checksum": "sha256:<hex>", "markdown": "..." }]
}
```

口径：

- 导出物 = 声明 + 每份资料正文 + 校验和；**不含**账号、口令哈希、创建人等运维字段。正文缺失的记录跳过并计入 `skipped`。
- 导入**总是建新包**（新 id、新 slug；重名自动加 `-2`），从不覆盖已有包。
- 正文按 `parseDocument` 重新解析（与上传同闸门），不信任外部结构声明。
- `checksum` 不匹配的文件记 `failed`，不入库；若最终 `added === 0` 会抛 400 并回滚删除新包及目录。`materials.length > 1000` 直接 400 拒绝，`failed` 明细最多返回 20 条。
- 导入整包请求体上限 `TOPIC_PACK_IMPORT_BODY_LIMIT = '50mb'`（独立于全局 2mb 限制，仅在 admin 鉴权后生效）。容量承诺是「单包 ≤100 份**且**整包 ≤50MB」：导出侧没有总量上限（每份 markdown 全量入包），超过 50MB 的合法导出包无法回导，需要拆分后再导入。
- 版本不认识直接拒绝（`TOPIC_PACK_EXPORT_VERSION = 1`）。

---

## 9. 权限与安全

- 后台路由挂 `...adminRouteMiddleware`（5 段链），写操作进审计：
  `topic-pack-import`、`topic-pack-validate`，沿用 `setAuditAction/Before/After` 与 `ACTION_RULES`。
- 公开入口 `GET /api/topic-packs/:slug[/materials]` 走 `authMiddleware`，只返回安全子集：
  `title/summary/audience/scope/materialCount/material chips`；不返回 `accessCodeHash/createdBy/审计字段`。
  404：不存在 / 非 active / 入口未开；口令缺失或错误 → 403。C 端已不调用（学习者无感，见 §6.3），
  仅供链接核验与验收脚本；会话归属改由 `/start` 路由层解析，口令随 start 请求体透传。
- 本地目录：白名单根 + `realpath` 前缀校验；未配置 `TOPIC_PACK_ALLOWED_ROOTS` 时该来源直接不可用。
- 资料存放：专题目录与个人目录物理隔离，自动扫库不跨目录。

---

## 10. 验收

### 10.1 场景矩阵（fixture 见 `doc/topic-pack/fixtures/`）

| # | 场景 | 资料构成 | 主压能力 | 专属断言 |
|---|---|---|---|---|
| S1 | 教培·学科（二次函数） | 7 份讲义 + 2 册习题 + 易错点清单（9 份） | 结构保真、12 份档、跨册选章 | 引用覆盖 ≥ 60%；不静默截断；跨册章节落在不同里程碑 |
| S2 | 教师 PBL 设计培训 | 手册 + 案例 + 量规 + 模板（7 份） | 产出物驱动、异构多源分工 | 首产出物可观察；手册/案例/量规都被命中 |
| S3 | 中级职称考试 | 考纲 + 教材 + 真题解析（6 份） | 边界硬约束、时间预算、复习收口 | canary 0 渗入；末期出现复习任务 |
| S4 | 企业内训（新员工） | 岗位手册 + 产品文档 + SOP（4 份） | 三源混合、差异化起点 | 引用逐字可核；同包两画像起手不同；口令缺失 403 |

fixture 由 `backend/scripts/build-topic-pack-fixtures.mjs` 生成：正文先
`markdown.trim() + '\n'` 归一化，再对**同一字符串**算 `sha256`，避免生成器/导入端哈希口径不一致。
canary 词必须真实存在于该包某份资料中，脚本末尾会自检并打印。

表中「专属断言」是**场景复核口径**（跑完人工看报告）；脚本自动判定的是 §10.3 的 G1–G4。

### 10.2 验收脚本

两支脚本分工不同，**都要跑**：

```bash
# A. 三源资料池 + 入口口令（运营实际会点的那几条路）
node --env-file=backend/.env backend/scripts/topic-pack-source-e2e.mjs

# 只跑其中几段；MCP 段需要公网可达的 server（本机地址会被 SSRF 策略拒）
node --env-file=backend/.env backend/scripts/topic-pack-source-e2e.mjs --only=upload,local,code
TOPIC_E2E_MCP_URL=https://mcp.deepwiki.com/mcp \
TOPIC_E2E_MCP_TOOL=read_wiki_contents \
TOPIC_E2E_MCP_PARAMS='{"repoName":"modelcontextprotocol/modelcontextprotocol"}' \
  node --env-file=backend/.env backend/scripts/topic-pack-source-e2e.mjs --only=mcp

# B. fixture 导入 + 双画像验课（教学链路）
node --env-file=backend/.env backend/scripts/topic-pack-acceptance.mjs --all --report=out/topic-acceptance
node --env-file=backend/.env backend/scripts/topic-pack-acceptance.mjs --all --dry   # 只导入
```

`topic-pack-source-e2e.mjs` 覆盖（每项都是打运营在管理台点的同一批 HTTP 端点）：

| 段 | 验证内容 |
|---|---|
| `upload` | multipart 真文件 → 解析闸门 → 落盘实体文件 → 面板字符数/章节数 → 公开入口可读 |
| `local` | 白名单根 → 三态 diff（新增/零写入/更新/摘除）→ 白名单外绝对路径与相对上跳都被拒 |
| `mcp` | 真连 MCP server → `tools/list` 发现 → 调工具 → 按标题切分 → 来源标记与 sourceRef |
| `code` | 设口令 → 缺码/错码 403 → 对码 200 → chips 同规则 → 后台不回传哈希/明文 → 关入口/归档 404 |

`local` 段要求服务端 `TOPIC_PACK_ALLOWED_ROOTS` 与脚本环境变量一致，且服务端已按该值重启；
未配置时该段自动跳过（不是失败）。

`topic-pack-acceptance.mjs` 流程：管理员登录 → `POST /import` 导入 fixture →
`POST /:id/validate {count:2}` → 每 8s 轮询（上限 30 分钟）→ 按门限汇总。凭证只从环境变量读取，不打印。
**逐场景串行跑**：并发跑多个场景会互相挤掉管理员会话（实测 S2 曾因并发登录被 403 吊销）。

### 10.3 门限

| 门 | 指标 | 通过线 |
|---|---|---|
| G1 边界 | `summary.canaryHits` | 0 |
| G2 路径 | `summary.pathReady` | 全部所选画像均为 `path_ready`（`results.length > 0 && pathReady === results.length`） |
| G3 覆盖 | `path_ready` 画像的注入窗口真实引用 | 每个 `path_ready` 画像均 `referencedMaterials > 0`，且最低 `referencedMaterials/injectedMaterials` ≥ 0.6；完整池覆盖率 `referencedMaterials/materialCount` 另作展示字段，不参与门限 |
| G4 成本 | `totalUsd` | 已知（不能是 `null`，除非确实未配单价） |

G3 的「引用」只统计**落在包内资料上**的 `materialRefs`；分母用实际注入路径窗口的 `injectedMaterials`（Path Top-12 / Stage 融合上限 10），避免 48–100 份大包按设计正常引用却被完整池分母误判；逐字校验由既有引用闸门保证，
验课不重复实现一遍。课堂质量/裁判分不在验课同步链路内，另由会话评审报告页查看。

### 10.4 与主干提示词重构的兼容边界

本功能依赖 Goal/Path 的注入链，主干重构（2026-12 退役前置探测题、`secure-file-reader`、
插件页签等）会从侧面影响它。合并时按下面三条自检，避免「功能还在、语义已空」：

1. **注入点仍在**：`goal-conversation.service.ts` 的两条解析通道、`collectedData.topicScope`
   回填、`path.coordinator.materials.ts` 的 `topicPackId` 写入，合并后逐项复核（`grep` 可查）。
2. **不依赖被退役模块**：本地目录同步自带 realpath 白名单校验（`topic-pack-sync.service.ts`
   的 `readLocalFileSafely`），不 import 已删除的 `utils/secure-file-reader`。
3. **跑一次真实验课**：只看单测不够——提示词改动不会让单测红，但会让路径不再围绕专题。
   合并后至少跑一个场景，确认 `path_generation_runs.inputSnapshot` 里
   `userProfile.normalizedInput.topicScope` 存在且资料份数等于包内份数。

> 2026-12-07 合并 `origin/develop`（19 个提交）实测：合规，canary 0、引用 4/4、边界快照到达 path。

### 10.5 端到端实测基线（2026-12-07/08）

以下数字来自真实服务与真实模型，不是单测构造；作为后续改动的对照基线。

**三源资料池**（`topic-pack-source-e2e.mjs`，66/66 通过）

| 段 | 实测 |
|---|---|
| 上传 | 2 份 md → `added=2`；字符数 247/195、章节数 4/4；落盘 `topic-<packId>/` 下 2 组 md+json |
| 本地目录 | 首次 +2 → 重扫零写入 → 改内容 ~1 → 删文件 -1；白名单外绝对路径与相对上跳均 403 |
| MCP | DeepWiki `read_wiki_contents` → 12 份快照（该实测发生在旧 12 份上限时期；现行上限已放宽至 100 份） |
| 口令 | 缺码/错码 403、对码 200、chips 同规则、后台无哈希无明文、关入口与归档 404 |

**四场景验课**（G1 canary 必须 0 / G2 路径就绪 / G3 资料引用 / G4 成本已知）

| 场景 | 资料 | 路径就绪 | canary | 引用覆盖 | 成本 |
|---|---|---|---|---|---|
| S1 二次函数 | 9 | 2/2 | 0 | 9/9 | $0.215 / $0.200 |
| S2 PBL 教师培训 | 7 | 2/2 | 0 | 7/7 | $0.092208 |
| S3 中级职称（边界重点） | 6 | 2/2 | **0** | 6/6 | $0.088831 |
| S4 新员工内训 | 4 | 2/2 | 0 | 4/4 | $0.084083 |

四场景共 8 个画像全部路径就绪、canary 全 0、每份包内资料都被引用到。单场景耗时 10–16 分钟
（双画像串行），成本约 $0.08–0.22。

S3 是边界硬约束的主场景：排除项「竞赛题」「高级职称内容」都真实存在于 fixture 资料里，
两条路径的里程碑/任务标题与描述中命中数为 0，证明确实守住了。

**MCP 的本机限制**（写下来避免重复排查）：平台 MCP 调用统一走 `public-only`（2026-12-06 本机
进程通道下线），`127.0.0.1` 与内网地址会被 SSRF 策略拒绝——**管理端「测试」按钮同样如此**，
不是专题包的特例。本机若用 fake-IP/TUN 代理，公网域名也会解析到保留段，需要在受控环境把
域名加入 `SAFE_HTTP_TRUSTED_HOSTS`。

### 10.4 自动化测试

| 文件 | 锁定 |
|---|---|
| `services/topic-pack/__tests__/topic-pack-transfer.test.ts` | 导出结构、校验和、导入新建包、失败不阻塞 |
| `services/topic-pack/__tests__/topic-pack-validation.test.ts` | 选人、`topicPackId` 必带、canary、模板假阳性回归、失败如实记录 |
| `services/topic-pack/__tests__/topic-pack-entry-vs-validation.test.ts` | 入口严格 / 验课放开 / 归档拒绝 |
| `routes/admin/__tests__/topic-packs.test.ts` | 路由不触 DB、参数校验、404 归属校验、审计动作 |
| `views/admin/__tests__/topic-packs.page.test.ts` | B 端页面：列表合并状态格/页头读数/空态/失败态、新建校验与提交、分区页签与上线检查、「⋯」菜单、三源工具栏与来源标注、验课结果回填与失败如实展示 |
| `views/learner/__tests__/useGoalLive.topic-ref.test.ts` | 链接引用只在 start 透传、无口令不发明文键、挂载列表始终显式、回复/确认不带引用 |
| `views/learner/__tests__/v2goal-conversation.topic-ref.test.ts` | 页面无任何专题界面、三个回访入口照常显示、URL 引用先于 `?seed=` 同步 |
| `services/topic-pack/__tests__/topic-pack-learner-entry.test.ts` | 三级引用的优先级、显式 id 与链接都校验口令、缺/错口令回落、未配默认专题不触 DB、读数接口带默认 slug |
| `services/learning/__tests__/goal-conversation.topic-material-base.test.ts` | 回复回传 `[]` 不冲掉包内底座、个人资料在前、验课通道口径不变、普通会话零变化 |
| `services/learning/__tests__/goal-conversation.learner-materials.test.ts` | 合并纯函数：去重保序、个人资料不被挤掉、截到 100 份 |
| `routes/__tests__/goal-conversation.routes.contract.test.ts` | `/start` 把解析出的专题 id 下传、解析不出不带专题、非法形态按未提供 |

---

## 11. 非目标

- **不做实时知识库检索**：逐字引用闸门会丢弃无落盘原文的引用（§2.1）。
- **不做多包叠加**：一次会话只认一个 `topicPackId`；需要的范围请在包内用 include/exclude 表达。
- **不让学习者感知专题**：C 端不展示任何专题界面、不解析专题，归属由服务端绑定；专题资料也不进个人挂载 chips（§6.3）。
- **不替代会话评审报告**：验课只回答「包能不能用」（路径是否就绪、边界是否守住、资料是否被用上、成本多少）。
- **不自动开放**：验课通过也不会自动把包置为 active/开入口，开放仍是运营的显式动作。

---

## 12. 代码索引

| 层 | 文件 |
|---|---|
| 纯契约 | `backend/src/services/topic-pack/topic-pack.contract.ts` |
| 持久层 | `backend/src/services/topic-pack/topic-pack.repo.ts` |
| 业务/解析 | `backend/src/services/topic-pack/topic-pack.service.ts` |
| L0 地图与离线索引 | `backend/src/services/topic-pack/topic-pack-atlas.service.ts` |
| 三源同步 | `backend/src/services/topic-pack/topic-pack-sync.service.ts` |
| 导入导出 | `backend/src/services/topic-pack/topic-pack-transfer.service.ts` |
| 正交验课 | `backend/src/services/topic-pack/topic-pack-validation.service.ts`、`topic-pack-validation-scenario.service.ts` |
| 文档级 RAG / 阶段共享解析 | `backend/src/services/materials/material-doc-retrieval.service.ts`、`backend/src/services/materials/stage-materials-resolver.ts` |
| 后台路由 | `backend/src/routes/admin/topic-packs.ts`（含 `POST /:id/reindex`） |
| 公开入口 | `backend/src/routes/topic-packs.routes.ts` |
| Goal 注入 | `backend/src/services/learning/goal-conversation.service.ts` / `goal-conversation.internals.ts` / `goal-conversation.queries.ts` |
| Path 挂载/投影 | `backend/src/coordinators/path.coordinator.materials.ts`、`services/materials/material-prompt-projection.ts` |
| Teaching 边界与按需检索 | `backend/src/services/ai-teaching/teaching-context-materials.ts`、`teaching-turn-engine.invocation.ts` |
| 提示词 | `prompts/core/goal-conversation.yaml`、`prompts/core/path-planning.yaml`、`prompts/core/path-task-design.yaml`、`prompts/core/teaching-turn.yaml` |
| B 端页面 | `frontend/src/views/admin/TopicPacks.vue`、`topic-packs/TopicPackAtlasBar.vue`、`topic-packs/TopicPackValidationSection.vue`、`frontend/src/api/admin/topicPacks.ts` |
| 学习者入口解析 | `backend/src/routes/goal-conversation.ts`（`/start` 路由层）、`resolveLearnerTopicPack` |
| C 端透传 | `frontend/src/views/learner/V2GoalConversation.vue`（只同步链接参数）、`useGoalLive.ts` |
| fixture/验收 | `backend/scripts/build-topic-pack-fixtures.mjs`、`backend/scripts/topic-pack-acceptance.mjs` |

---

## 相关文档

- [设计文档索引](../README.md)：全量文档导航与格式约定
- [管理端运营手册](../admin/ADMIN_OPERATIONS_MANUAL.md)：平台方向的操作与发布前检查
- [路径规划 Prompt](../../prompts/core/path-planning.yaml)：专题边界（`topicScope`）的提示词约束
