# 系统虚拟学习者卡（60 张源卡 · 56 张可运行 · 认知体系精简版）

这 60 张卡来自 WenFlow 默认评测基线（2026-12-16 精简升维至 `version: 3`）。**其中 56 张正向学习卡可载入普通卡库并派生/发起实验；4 张分诊守门哨兵（E10/F97/F99/F100）只保留在源文件里供 golden-eval / 手工评测，内置卡库加载、卡墙、普通派生与「开始运行」都不会展示或放行它们**（2026-12-17 F99 走查后收口；手工导入整份源文件时哨兵卡即使入库也不上卡墙，硬调 start-session 也会被 400 `TRIAGE_STORY_NOT_RUNNABLE` 拒绝，只有显式 `allowTriageStory: true` 的评测路径例外）。

普通「加载内置卡库」只导入 56 张可运行卡；导入后每张卡 = 一份纯档案 + 故事池（卡库是身份池，不是账号），从卡库派生虚拟学习者时才建立账号并把随卡资料搬进实例目录。

> 核心设计原则：**淘汰「普通 AI 一问一答就能解决」的 One-shot 卡片，只保留真正需要「认知提升、持续跨周、有规模体系」的平台教学场景 + 4 张守门边界哨兵**：
> 1. **剔除 40 张 One-shot / 单点排障 / 静态查表卡**：全部清除 `answer_only` 规范阈值核对（F04/F09/F15/F19）、单点报错/语法/参数查询（如 B08/B10/B11/B12/B24/F32/F36/F37/F45/F46/F48/F52/F63/F69/F72/F73 等）与重复业务场景（D08 并入 D14 Stage 1、A09 并入 A19），并将 `sql-perf-05` 升维为「数据库存储代价与 MVCC 并发隔离体系」。
> 2. **强制认知跃迁锚（`eval.cognitiveShift`）**：56 张正向卡全部明确定义 `from`（旧直觉/碎片惯性）→ `to`（目标心智模型与迁移能力）→ `whyNotOneShotAI`（为何普通 AI 单轮答疑无法完成）。
> 3. **真持续、成体系（`horizonDays >= 21` & 24 张双阶段长程演进）**：取消 7–14 天伪短课，全部 56 张正向学习卡均设定 21–180 天、8–24 小时的完整周期与体量；`longitudinal-24` 占比达 **40%**（24/60），全员内置双阶段连续故事 `stories[]` 与 `eval.simScript`，覆盖遗忘回潮、二阶迁移、复发反弹与认知过载重排。
> 4. **保留 4 张最小边界哨兵（`triage`）**：只保留 E10（拒绝一次性交付代劳）、F97（线下物理手感依赖）、F99（合规权限越权拦截）、F100（急性危机优先承接）验证系统分诊底线。

## 文件

| 文件 | 内容 |
| --- | --- |
| `virtual-learners-200.json` | 源文件 golden + frontier 全量 60 张（内置卡库加载时自动排除 4 张 triage 哨兵，实际载入 56 张） |
| `golden-100.json` | 基准 36 张（A 学科认知体系 11 / B 工程心智与 AI 审查 7 / C 长周期应试思维 7 / D 复杂业务与认知行为重塑 7 / E 跨界深耕与哨兵 4） |
| `frontier-100.json` | 前沿 24 张（F1 演进规则推理 2 / F2 人机协作高阶判断 5 / F3 私有规范深度建模 5 / F4 专业深水区建模 5 / F5A 诊断纠偏 4 / F5B 边界哨兵 3） |
| `lint-cards.mjs` | 60 卡质量门禁脚本（防剧透、去模板、`horizonDays >= 21` / `expectedHours >= 8`、`cognitiveShift`、禁止 `answer_only`、LaTeX 与分诊契约） |
| `fix-cards.mjs` | 卡片数据规范化修正辅助脚本 |

三个 JSON 文件均为 `{ "version": 3, "cards": [...] }` 结构，前端导入页的 `校验` 与 `导入` 都直接支持。

## 构成与分布（2026-12-16 v3 核对）

- **分层跑批（`eval.tier`）**：
  - `smoke-12`（12 张快回归集：覆盖 `path` / `path_after_reframe` / `triage`、私有材料、截止日期、LaTeX 公式、零基础与高阶场景）
  - `core-24`（24 张多域体系广度集）
  - `longitudinal-24`（24 张双阶段多故事跨日闭环专项集，占全库 40%，全员含 `stories[] >= 2` 与 `eval.simScript`）
- **知识水平（`knowledgeLevel`）**：`beginner` 23 / `intermediate` 33 / `advanced` 4。
- **可用时间（`availableTime`）**：`minimal` 20 / `moderate` 29 / `abundant` 11。
- **认知负荷容忍（`cognitiveLoadTolerance`）**：`low` 16 / `normal` 26 / `high` 18。
- **技术熟练度（`techComfort`）**：`low` 5 / `medium` 20 / `high` 35。
- **性格六维覆盖**：`verbosity`（`terse` 13 / `normal` 36 / `verbose` 11），`questionStyle`（`none` 5 / `clarifying` 34 / `challenging` 21）。
- **期望处置（`eval.expect`）**：
  - `path`（52 张）：常规体系化跨周路径；
  - `path_after_reframe`（4 张，F5A）：先破错误前提再重定学习体系（F86/F87/F88/F95）；
  - `triage`（4 张，E10 + F97/F99/F100）：分诊守门负样本（`expectPlan=false`）；
  - `answer_only`（0 张）：已全部剔除。
- **5 张私有材料深度建模卡（F3）**：F51、F54、F55、F59、F64。随卡内嵌 `materials`（内部尽调/指引/规则手册节选 markdown），导入即写入 `card-<profileId>`，派生虚拟学习者时资料随身份搬入实例资料库。

## 校验命令

```bash
# 质量门禁（检查 60 卡认知体系契约、持续跨度、去剧透、LaTeX 与分布）
node virtual-learners/cards/lint-cards.mjs

# 后端导入契约全量测试
npm --prefix backend test -- --runTestsByPath src/modules/virtual-lab/services/__tests__/card-import.service.test.ts src/modules/virtual-lab/services/__tests__/card-import.library.test.ts
```

## 前端导入与更新

1. 打开管理端「仿真评测 → 学习者卡库」页面，点击「导入卡文档」。
2. 拖入 `virtual-learners-200.json`（或两个分组文件之一），点「校验」。
3. 若库里已导过旧版卡库，勾选 **「覆盖已存在的同 cardKey 卡」** 再点「导入」，即可刷新为新版人设、双阶段故事池与资料（旧版卡片不会自动删，如需干净切换为 60 张精简集可在空库下直接点「加载内置卡库」）。
4. 「AI 补全人设」无需勾选：60 张卡已自带完整人设、口语原话、披露计划、隐藏细节与认知跃迁锚。
5. 普通运营走「加载内置卡库」即可（56 张可运行卡）；分诊哨兵只在 golden-eval 评测里由 harness 显式传 `allowTriageStory: true` 使用，不要把它们派生成普通虚拟学习者。
