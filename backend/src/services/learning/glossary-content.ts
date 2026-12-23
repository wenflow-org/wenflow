/**
 * 运营术语表内容（GET /api/admin/glossary 数据源）
 *
 * 单源约定：
 * - promptRole 人话：派生自 yaml-vocabulary.PROMPT_ROLE_META（禁止本文件再写一份）
 * - 完成度五档 / 基准三分语义 / 概念词条 / 健康术语 / 文档链接：本文件为后端唯一维护处，
 *   前端 demo 兜底副本见 frontend/src/views/admin/glossaryMeta.ts（标注"仅 demo 兜底"）
 * - 词条人话与文档的互引：DRIFT_EXPLAINED.md §5（漂移通俗解释）、orchestration/_README.md（运营阅读指南）
 */

import { PROMPT_ROLE_META, PROMPT_ROLES } from '../../core/yaml-vocabulary';

// ============================================================
// 完成度五档（status 枚举源自 skill-completion.service.ts COMPLETION_STATES）
// ============================================================

export interface CompletionMeta {
  status: string;
  label: string;
  /** 徽章/紧凑场景用的短标签 */
  short: string;
  hint: string;
}

export const COMPLETION_STATES_META: CompletionMeta[] = [
  { status: 'draft', label: '草稿', short: '草稿', hint: '仅在户口簿登记，还没开始搭建' },
  { status: 'handler-ready', label: 'handler 就绪', short: 'handler', hint: '入口处理（handler）已注册，可被调用' },
  { status: 'core-ready', label: 'core 就绪', short: 'core', hint: '核心 prompt 文件已就绪' },
  { status: 'fields-synced', label: '字段已同步', short: '同步', hint: '字段路由声明已对账，数据流已打通' },
  { status: 'live', label: '已上线', short: 'live', hint: 'ACTIVE prompt 生效，运行时正在使用' },
];

// ============================================================
// 基准三分语义（health-center.service.ts semantics 枚举人话）
// ============================================================

export interface SemanticsMeta {
  id: string;
  label: string;
  hint: string;
}

export const SEMANTICS_META: SemanticsMeta[] = [
  { id: 'baseline-drift', label: '基准漂移', hint: '有一份唯一"真源"文件，其他位置偏离了它；方向确定，可一键修复' },
  { id: 'consistency', label: '一致性偏差', hint: '两边对等、没有单方基准，需要人工决策以哪边为准' },
  { id: 'override-record', label: '覆盖记录', hint: 'admin 手工改过的行，覆盖权高于文件基准，只读展示' },
  { id: 'runtime-info', label: '运行时观测', hint: '运行时遥测信息，只读观察，不涉及修复' },
];

// ============================================================
// 阶段（stage）人话
// ============================================================

export interface StageMeta {
  id: string;
  label: string;
  hint: string;
}

export const STAGES_META: StageMeta[] = [
  { id: 'goal', label: '目标澄清', hint: '多轮对话，把"想学什么"问清楚' },
  { id: 'path', label: '路径规划', hint: '把目标拆成可执行的学习路径与子任务' },
  { id: 'teaching', label: '教学执行', hint: '按路径逐课教学、批改与讲解' },
  { id: 'profile', label: '画像沉淀', hint: '把学习表现沉淀为长期画像（知识记忆/概念账本）' },
  { id: 'simulation', label: '虚拟仿真', hint: '虚拟学习者试跑，验证路径与教学效果' },
];

// ============================================================
// 概念词条（分类：概念 / 角色流转 / 状态 / 健康）
// ============================================================

export interface GlossaryTerm {
  term: string;
  /** 一句话人话定义 */
  def: string;
  category: 'concept' | 'flow' | 'status' | 'health';
  /** 关联页面/文档（可选） */
  where?: string;
}

export const GLOSSARY_TERMS: GlossaryTerm[] = [
  // ---- 概念 ----
  { term: 'Agent', category: 'concept', def: '编排里的角色节点（如 goal-agent），负责一个阶段的产出', where: '字段流转页' },
  { term: 'Skill', category: 'concept', def: '一个可被编排调用的能力单元：有核心 prompt 文件与入口处理，挂在某个 Agent 下', where: 'Skill 目录页' },
  { term: '编排文件', category: 'concept', def: 'prompts/orchestration/<阶段>.yaml：字段路由的唯一声明源，描述"谁产出什么、往哪路由"', where: '字段流转 →「查看编排文件」按钮' },
{ term: '户口簿', category: 'concept', def: 'prompts/skills.yaml：全部 Skill 的登记册（注册表），Skill 目录「已上线」统计与健康检查 W1/W2/W3 以此为准' },
  { term: '契约', category: 'concept', def: 'Agent/Skill 与平台之间的"服务约定"：展示名、职责、输入输出结构；manifest 是 v4 契约的唯一声明处' },
  { term: 'manifest', category: 'concept', def: 'prompts/manifests/<skill>.yaml：Skill 的运行时契约文件（prompt 契约、模型参数、失败策略）' },
  { term: 'gateway 注册', category: 'concept', def: 'Skill 在运行时接线（gateway）里的注册状态，决定它能否被编排调用' },
  { term: 'ACTIVE prompt', category: 'concept', def: '数据库里标记为"当前生效"的 prompt 版本；运行时只执行 ACTIVE 版，改文件必须同步它才生效' },
  { term: '字段', category: 'concept', def: '一条数据的命名（如 understanding.surface_goal），点分路径=层级；含义列有中文解释' },
  { term: '字段路由', category: 'concept', def: '字段值从产出方流向消费方的配置（谁产出、交给谁、是否累积）', where: '字段流转 → 阶段 → 字段路由' },
  { term: '抽取路径（pathInRawOutput）', category: 'concept', def: '字段在产出方原始输出里的物理位置（点分路径），系统按它把值抽出来', where: '字段路由表的字段名悬浮提示' },
  { term: '落库键（persistKey）', category: 'concept', def: '字段值最终写入主库时的键路径；与字段名不一致的字段会单独标注' },
  { term: '基准（真源）', category: 'concept', def: '一条信息的"唯一权威来源"，其他位置都是它的镜像/副本；对账以它为准' },
  { term: '派生', category: 'concept', def: '由别的文件/字段自动生成（如契约 displayName 从 manifest 派生），不手写第二份' },
  { term: '覆盖行', category: 'concept', def: 'admin 在管理后台手工改过的配置行，覆盖权高于文件声明，对账时跳过' },
  { term: 'KTL', category: 'concept', def: 'Knowledge Training Load 学习负荷——LSS 的慢 EWMA（λ=0.95、半衰期≈13.5 天），高=负荷重。注意与会话级 sessionKtl（本节知识获得质量，高=好）同名不同义；成就体系自 2026-10-23 起改用「已掌握知识点数」，不再读 KTL', where: '学习状态→学习指标；完课卡→长期指标与会话级 sessionKtl' },
  { term: '已掌握知识点', category: 'concept', def: '记忆痕迹（memory_traces）中 masteryScore ≥ 0.8 且 extractionCount > 0 的概念数，即真正提取过、掌握度达阈值的学习证据；成就「知识积累/知识进阶/知识深耕」分别要求 3/5/10 个', where: '运营中心 → 成就 → 成就定义' },
  { term: '记忆痕迹', category: 'concept', def: '一条「概念 × 学习者」的记忆记录（含掌握度、稳定性、复习计划），是间隔复习的最小单位；不是会话数、也不是知识点总数', where: '复习积压 → 记忆痕迹列' },
  { term: '未初始化', category: 'concept', def: '该条记忆痕迹还没有被复习过，因此没有 FSRS 记忆强度读数（strength 为空）。它不是故障，也不代表没学过——只是还没进入间隔复习的排期，首次复习后才有强度。这类痕迹不计入「记忆强度」的平均值', where: '复习积压 → 记忆痕迹列下方；学习者详情 → 记忆与复习' },
  { term: '措辞重复率', category: 'concept', def: '含义相同、措辞重复的记忆记录占比（重复族痕迹 ÷ 总痕迹）；达到 20% 标需关注，说明概念归并没有跟上', where: '复习积压 → 措辞重复率卡' },
  { term: '任务类型', category: 'concept', def: '认知弧里的任务形态（获取 / 拆解 / 建模 / 执行 / 诊断 / 打磨 / 巩固 / 反思 / 评估），与会话的「课型」（正课 / 复习课 / 延伸课）是两个维度', where: '教学会话 → 会话列副行「任务 X」' },

  // ---- 角色与流转（flow） ----
  { term: 'promptRole（字段角色）', category: 'flow', def: '字段的用途分类：必填/可选补充/隐式推断/公开回复/方案产出/派生展示/控制信号，见字段路由图例' },
  { term: 'render', category: 'flow', def: '字段是否对外可见：visible=会出现在对外交付，hidden=仅内部流转' },
  { term: 'handoff（移交）', category: 'flow', def: '字段产完后交给谁：可交给下一阶段（如 path）或指定 agent/skill；空=不转交', where: '字段路由表 handoff 列' },
  { term: 'internal（内部信令）', category: 'flow', def: '仅供平台内部/UI 控制使用，不进业务状态的字段标记' },
  { term: 'accumulate（累积）', category: 'flow', def: '值会累积进学习者状态（画像/上下文），供后续阶段持续使用' },
  { term: '系统锁 / 结构锁', category: 'flow', def: '系统锁=平台派生/代码消费，admin 不可直接改；结构锁=结构约束锁定，修改需谨慎；其余可编辑' },
{ term: '完成度', category: 'flow', def: 'Skill 从登记到上线的五档进度：草稿 → handler 就绪 → core 就绪 → 字段已同步 → 已上线；健康中心不再单列完成度页签，完成度投影仍供 Skill 目录「已上线」KPI 与批量模型配置使用' },
  { term: '对账', category: 'flow', def: '把两份记录逐条比对找出差异（如编排文件 ↔ DB、户口簿 ↔ 注册表）；健康检查与同步都以对账结果为准' },
  { term: '同步（同步到 DB）', category: 'flow', def: '让数据库跟上声明文件的动作：以文件为唯一真源，把差异写进 DB；「同步到 DB」按钮执行全量对账（原叫法「强制同步 DB」「落库」已统一为「同步」）' },
  { term: '保存到编排文件', category: 'flow', def: '把编排 YAML 改动写盘：新行/新路由立即生效；已有行属性修改需再执行「同步到 DB」才生效' },
  { term: '发布', category: 'flow', def: '让改动真正生效的动作：core 文件 → 内存编译 → DB ACTIVE（不再落盘产物层），发布后运行时立即使用新版本' },
  { term: '落库', category: 'flow', def: '旧叫法：把字段/路由写入数据库，现已统一为「同步」；「落库键（persistKey）」中的落库保留指写入主库' },

  // ---- 状态（status） ----
  { term: '干净', category: 'status', def: '健康检查通过：声明与库一致，无问题' },
  { term: '漂移', category: 'status', def: '声明文件与数据库台账对不上：改了文件但没同步（详见 DRIFT_EXPLAINED.md §5 通俗解释）' },
  { term: '契约漂移', category: 'status', def: '漂移的限定叫法（编排契约维度）：编排文件声明与数据库登记不一致；字段流转页顶栏的「N 项声明不一致 · 去健康中心」就是它' },
  { term: '哈希漂移（W4 漂移）', category: 'status', def: 'core.yaml ↔ DB ACTIVE 两方 coreHash 不一致：文件改了但没同步到数据库，线上仍在跑旧版' },
  { term: '遥测漂移（运行时漂移）', category: 'status', def: '运行时每次 LLM 调用比对"代码侧 prompt 与 DB ACTIVE"发现不一致的记录；只读观测项，近 7 天一旦有漂移就按「需关注」计入健康检查异常（可出现在「只看异常」），修复=重新同步数据库' },
  { term: '版本不一致', category: 'status', def: '「漂移」的旧叫法（源文件与运行 Prompt 不一致），现已统一叫「漂移」' },
  { term: '孤儿', category: 'status', def: '一边有、另一边没有：如 core 声明的字段在编排里没有对应路由' },
  { term: '缺项', category: 'status', def: '该有而没有：如编排缺了 core 声明的字段' },
  { term: '未注册', category: 'status', def: '户口簿（skills.yaml）里有，但系统注册表/ACTIVE 里没有' },
  { term: '幽灵注册', category: 'status', def: '系统里有注册行，但户口簿（skills.yaml）里已经没有这个技能' },
  { term: '缺 ACTIVE', category: 'status', def: '技能有文件/注册，但数据库里没有"当前生效"的 prompt 版本，运行时无法执行' },
  { term: '未接线', category: 'status', def: '编排定义里引用了，但运行时定义没有对应落位节点' },
  { term: '未解析节点', category: 'status', def: '编排定义引用了尚未落位的节点，需要人工补接线' },
  { term: '类型不一致', category: 'status', def: '同一个字段在 core 与编排两边的类型声明不一致（如 string vs number）' },

  // ---- 健康中心（health） ----
{ term: '健康中心', category: 'health', def: '系统健康检查的聚合清单（侧栏「健康中心」；单页展示 15 项可检查项 + 1 项数据库托管覆盖记录，其中运行时遥测 3 项）；每项带严重度与修复动作；2026-12-18 起技能核查页签移出，技能完整对账与完成度在 Skill 目录查看', where: '侧栏 → 健康中心' },
  { term: '健康分', category: 'health', def: '总览页的"今日调用成功率"评分（0-100），与健康中心（15 项检查 + 1 项覆盖记录）是两套不同口径；页面已改名为「今日成功率」' },
  { term: '系统失败率', category: 'health', def: '虚拟学习者 / 仿真运行的系统级失败占比：系统失败会话数 ÷ 全部仿真会话数；人为终止不计入分子，时间窗是全部会话而不是近 7 天。总览状态条第二行与虚拟学习者页的「系统失败率」卡同源', where: '平台总览 → 状态条「仿真 · 需要关注」；虚拟学习者 → 系统失败率卡' },
  { term: '检查项', category: 'health', def: '健康中心里的每一项系统检查（可检查项共 15 项，另有 1 条数据库托管覆盖记录），每项带严重度、状态与修复动作' },
{ term: 'W1 生效版本对账', category: 'health', def: '户口簿活跃技能 ↔ 数据库 ACTIVE prompt 的双向核对：谁缺生效版本、谁是多出来的残留', where: '健康中心 → 检查明细 → 技能登记册 → 生效版本检查（W1）' },
{ term: 'W2 注册表对账', category: 'health', def: '户口簿 ↔ 系统注册表（skill_registrations）的双向核对：谁没注册、谁是多出来的幽灵', where: '健康中心 → 检查明细 → 技能登记册 → 技能注册对账（W2）' },
{ term: 'W3 接线对账', category: 'health', def: '运行时定义的执行步骤 ↔ 户口簿 coordinator 声明是否一致', where: '健康中心 → 检查明细 → 双向一致性核查 → 接线对账（W3）' },
{ term: 'W4 coreHash', category: 'health', def: 'core.yaml ↔ DB ACTIVE 两方 coreHash 对账：文件改了但没同步到数据库，线上就跑旧版', where: '健康中心 → 检查明细 → 核心文件 → W4 漂移（core.yaml ↔ DB 哈希）' },
  { term: 'coreHash', category: 'health', def: '核心文件的指纹（哈希），用来判断"文件是否变了"；core.yaml 与 DB ACTIVE 对不上=有一步没同步' },
  { term: 'fields-sync', category: 'health', def: 'core 声明的字段 ↔ 编排产出路由的字段 双向核对（缺项/孤儿/类型）' },
  { term: 'contract-parity', category: 'health', def: 'manifest 契约 ↔ DB 里登记的契约元数据是否一致' },
  { term: 'yaml-crosscheck', category: 'health', def: 'core / manifest / 编排 YAML 的词表与参数自检（失败策略映射、core 参数必填、valueType / visibilityPreset / acceptableAgentIds 等）' },
  { term: 'params-consistency', category: 'health', def: '模型参数（temperature/maxTokens）在 core.yaml 与 skills/<skill>/definition.ts 两处是否一致' },
  { term: 'override-record', category: 'health', def: 'admin 手工覆盖行的清单（覆盖权高于文件基准，只读展示）' },
  { term: 'runtime-prompt', category: 'health', def: '运行时遥测：每次 LLM 调用时比对代码侧 prompt 与 DB ACTIVE 是否一致；近 7 天有漂移时为「需关注」（warn），计入检查异常' },
  { term: 'snapshots', category: 'health', def: '自动生成的沙盘说明书（agent-snapshots.md）与声明是否逐字节一致' },
{ term: 'orchestration-steps', category: 'health', def: '编排步骤解析：编排定义里的步骤引用的 agent 是否都在 Agent 名册里——查不到即该步骤运行时不可路由（显示名/类型无从解析）', where: '健康中心 → 检查明细 → 编排声明 → 步骤解析（编排步骤 ↔ Agent 名册）' },
];

// ============================================================
// 文档链接（术语表与文档互引）
// ============================================================

export interface GlossaryDoc {
  title: string;
  path: string;
  desc: string;
  /** 仓库外链（GitHub 上可读的文档页）：前端新标签打开，补 noopener noreferrer */
  url: string;
}

export const GLOSSARY_DOCS: GlossaryDoc[] = [
  { title: '编排文件运营阅读指南', path: 'prompts/orchestration/_README.md', desc: '字段路由表怎么看、角色人话表、流转怎么读（运营向）', url: 'https://github.com/wenflow-org/wenflow/blob/main/prompts/orchestration/_README.md' },
  /* 2026-12-08：路径曾是 doc/SKILL_PROTOCOL_V4.md，文件实际在 doc/architecture/ 下——
     原路径指向一个不存在的文件（外部走查逐条核对发现）。 */
  { title: 'Skill 协议 V4', path: 'doc/architecture/SKILL_PROTOCOL_V4.md', desc: 'Skill/契约/字段的完整协议定义', url: 'https://github.com/wenflow-org/wenflow/blob/main/doc/architecture/SKILL_PROTOCOL_V4.md' },
];
// 2026-08-29 清理：DRIFT_EXPLAINED / HEALTH_CENTER_DESIGN / FIELD_ROUTING_UX_REDESIGN 三个条目指向的
// 文档已不存在（.gitignore 白名单死条目同步清理），按现状移除死链接。

// ============================================================
// 聚合响应（GET /api/admin/glossary）
// ============================================================

export interface GlossaryPayload {
  promptRoles: typeof PROMPT_ROLE_META;
  completionStates: CompletionMeta[];
  semantics: SemanticsMeta[];
  stages: StageMeta[];
  terms: GlossaryTerm[];
  docs: GlossaryDoc[];
  /** 词表版本锚点（前端可据此判断是否需要刷新缓存） */
  vocabularyVersion: string;
}

export function buildGlossaryPayload(): GlossaryPayload {
  return {
    promptRoles: PROMPT_ROLE_META,
    completionStates: COMPLETION_STATES_META,
    semantics: SEMANTICS_META,
    stages: STAGES_META,
    terms: GLOSSARY_TERMS,
    docs: GLOSSARY_DOCS,
    vocabularyVersion: `promptRoles=${PROMPT_ROLES.length};completion=${COMPLETION_STATES_META.length};semantics=${SEMANTICS_META.length};terms=${GLOSSARY_TERMS.length}`,
  };
}
