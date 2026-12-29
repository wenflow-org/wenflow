/**
 * 退役 Skill 名单单源（SSOT）。
 *
 * 定位：全仓唯一维护"退役 skill 名单"的文件。index.ts 启动 purge 与
 * skills-maintenance --mode=retired 手动脚本均 import 本文件派生；禁止任何其他文件
 * 再定义同类名单（否则双名单漂移回归，漂移过程）。
 *
 * 两常量语义：
 * - PURGED_SKILLS：启动 purge 语义——曾经注册过、启动时必须清残留的 skill
 *   （skill_registrations / skill_model_configs /
 *   agent_prompts / agent_field_routings / agent_contracts）。
 * - ALL_RETIRED_SKILLS：全量清理语义——在 PURGED_SKILLS 基础上追加"仅清理历史行"
 *   项（code-only 注销 / 仅 manifest 残留，从未注册），供手动 cleanup 脚本使用。
 *   恒为 PURGED_SKILLS 超集（不变量在模块加载时断言）。
 *
 * 僵尸项处置（**2026-09-15 更新：覆盖 2026-08-10 的"保留注册"决定**）：
 * course-design / basic-evaluator / goal-alignment-checker 已**正式退役**——四同步
 * （注册代码 v4-aux-skills / 文件 core+manifests+编译产物 / 本名单 / 文档）完成，补入 PURGED_SKILLS。
 * 业务依据：course-design 的"周计划"模型已被 path→milestone→path-task-design 取代（其唯一入口
 * designWeekCourses 与孪生 generateTasksForExistingPath 均无调用者）；goal-alignment-checker 被
 * 现役 path-reviewer（CIDDP 五维，含 Pertinence）覆盖；basic-evaluator 无"评分/等级"产品面。
 * 一次性代价：启动 purge 会清理它们在 skill_model_configs 的历史行（该表不可自愈）。
 * 历史（2026-08-10）：曾因"cleanup 删行会导致配置永久丢失"而保留注册、移出名单，由 retired:check
 * 活跃守卫保护；本次为**整体注销**，故先摘注册再入名单，守卫条件（名单 ∩ 注册集 = ∅）依然满足。
 *
 * 2026-09-15 追加：generic-chat（"无专用 skill 时的通用文本兜底"）同批退役——其唯一入口
 * `aiService.chat()` 与全部内部调用方均不可达，正式业务均已使用专用 skill；一并清理其底座
 * `services/ai/ai.service.ts`（含测试）与死链 `learning.service.generateTasksForExistingPath`。
 *
 * 维护规则：
 * 1. 新退役条目：曾注册过的补入 PURGED_SKILLS；从未注册（仅 code-only / manifest 残留）
 *    的补入 RESIDUE_ONLY_SKILLS。同步更新 doc/architecture/SKILL_PROTOCOL_V4.md 附录 A 与
 *    prompts/core / prompts/manifests 对应文件处置。
 * 2. 正式注销注册中 skill（如 v4-aux）必须四同步：注册代码 / 文件 / 本名单 / 文档，
 *    避免再造僵尸。
 * 3. 本文件被 retired:check 门禁（backend/src/scripts/check-retired-skill-lists.ts）校验：
 *    PURGED ⊆ ALL、ALL ∩ 活跃注册集 = ∅、无 core.yaml / 未声明 manifest 残留。
 */

/**
 * 启动 purge 名单（2026-08-10 自 index.ts 单源化；2026-08-11 增补 session-evaluation-fallback；
 * 2026-09-15 增补 course-design / basic-evaluator / goal-alignment-checker）。
 * 语义：曾经注册过、启动时须清残留，防止幽灵注册；不 purge 注册中 skill 的配置行。
 */
export const PURGED_SKILLS: readonly string[] = [
  'pdf-parser',
  'time-estimator',
  'quiz-generation',
  'exercise-generator',
  'content-generation',
  'error-pattern',
  'code-explainer',
  'answer-generation',
  'batch-anderson-labeler',
  'goal-type-identifier',
  'task-profile-builder',
  // 2026-07 调用调查后退役：生产零调用或事件无发射者
  'state-assessment',
  'confidence-handler',
  'label-generator',
  'text-structure-analyzer',
  'retrieval',
  'web-extractor',
  'image-analyzer',
  'memory-search',
  'smart-search',
  // 2026-07 合并入 profile-lesson-enrich
  'session-knowledge-distiller',
  'dialogue-concept-extractor',
  // 2026-08 第三阶段命名反转：learning-* 改回 teaching-*（一次 breaking）；
  // 旧 id 仅作历史日志/数据解析，注册表/DB 不应残留，启动时 purge 防止幽灵注册
  'learning-turn',
  'learning-opening-generator',
  'learning-strategy-selector',
  // 2026-08 legacy 插件适配链退役：generic-planner/basic-generator/basic-extractor/data-mapping
  // 仅被 agentPluginConfig（零消费者）与插件自身互相转发引用，业务主链不走，零调用
  'generic-planner',
  'basic-generator',
  'basic-extractor',
  'data-mapping',
  // 2026-08 冗余 LLM 层退役：path-scene-framing（信息零增量，确定性定帧 buildFramedNormalizedInput 取代）
  'path-scene-framing',
  // 2026-08 冗余 LLM 层退役：goal-analysis（主流程不调用、fallback 输出被确定性 framing 覆盖，path-planning 内联兜底）
  'goal-analysis',
  // 2026-08 零调用退役：goal-profile-inference / learning-pattern-distiller（画像叙述改由
  // profile-aggregator 确定性 buildNarrativeInsights 产出）、structured-output-parser（无消费方）、
  // prompt-compiler skill（与已退役删除的 services/prompt-compiler 编译器同名，且无生产调用）
  'goal-profile-inference',
  'learning-pattern-distiller',
  'structured-output-parser',
  'prompt-compiler',
  // 2026-08-11 完整退役：session-evaluation-fallback（曾注册于 v4-aux-skills）——43a01fb
  // 纯重试+明确失败改造后失去全部调用语义（teaching-wrapup 缺 evaluation 直接 evaluation=null +
  // 'unavailable'），注册/户口簿/产物四同步注销；
  // 存量 skill_registrations/skill_model_configs 等行由启动 purge 清理
  'session-evaluation-fallback',
  // 2026-09-15 正式退役（覆盖 2026-08-10"保留注册"决定）：业务面已被取代或无需求面，四同步注销
  'course-design',
  'basic-evaluator',
  'goal-alignment-checker',
  // 2026-09-15 正式退役：generic-chat（"通用文本兜底"）——唯一入口 aiService.chat() 及其调用链全部不可达，
  // 正式业务均有专用 skill；四同步注销并清理其底座 ai.service 与死链 generateTasksForExistingPath
  'generic-chat',
  // 2026-12-06 正式退役：text-to-image（产品面下线，管理台插件页签同步撤除）。
  // services/image 与课堂视觉实验通道保留（TEACHING_VISUAL_ENABLED 显式 opt-in），
  // 但不再作为外挂能力注册 / 展示；曾注册过，故入启动 purge 名单清残留行。
  'text-to-image',
  // 2026-12-07 正式退役：goal-confirm-adjudicator（打字确认语义裁决）。
  // 2026-11-08 起确认链路只认 UI 按钮 confirmProposal flag，打字一律走正常 goal 回合；
  // 该 skill 生产零调用（仅自身注册/导出与测试 mock 残留），故四同步注销并清理历史行。
  'goal-confirm-adjudicator',
  // 2026-12-29 正式退役：simulation-path-evaluate（虚拟学习者双轨收口为 blackbox-api 单轨，
  // legacy assisted 路径评审 skill 随 assisted 协调器一并退役）。
  'simulation-path-evaluate',
] as const;

/**
 * 仅残留清理项（2026-10-06 起 7 项）：不入启动 purge，仅供 cleanup 脚本清理历史行。
 * - goal-understanding-composer / teaching-strategy-selector / acceptance-evidence-evaluator：
 *   2026-08 LLM skill 本体注销；2026-12 独立目录与 Definition 导出已清理，确定性纯函数
 *   收拢到消费方（goal-conversation/understanding.ts、teaching-turn/teaching-strategy.ts）
 * - concept-priority / path-adjustment-generator：2026-08-09 退役；manifest 已于 2026-12-06
 *   删除，名单仅保留供 cleanup 脚本清理历史 DB 行
 * - triage-judge：2026-10-06 退役（**曾注册于 v4-aux-skills**，R1 REVIEW 2026-10-05 finding A15
 *   僵尸位：生产链路零发射器，仅 eval-triage-judge / replay-path-planning 脚本调用；goal 链分流
 *   已改确定性 triageGoalResponse）。**特意不入 PURGED_SKILLS**（偏离 course-design 波的
 *   "整体注销"先例，因本批口径为最小可逆 + 不动历史数据）：启动 purge 不清其
 *   skill_model_configs / agent_prompts ACTIVE v11 存量行（可逆），物理清理走
 *   skills-maintenance --mode=retired 手动脚本（摘注册后活跃守卫已放行）；其 handler/definition
 *   保留在 v4-aux-skills（auxRetiredSkillHandlers），eval/replay 脚本直调不受影响。
 * - profile-progress-report：2026-12-07 完整退役（唯一调用方 LearnerProgressService 已于
 *   2026-11-21 停调，前端零消费）。与 triage-judge 同口径入本位、不入启动 purge，
 *   历史 skill_model_configs / agent_prompts 行留给 cleanup 手动脚本；handler/definition
 *   无离线消费者，随注册表一并删除。
 */
const RESIDUE_ONLY_SKILLS: readonly string[] = [
  'goal-understanding-composer',
  'teaching-strategy-selector',
  'acceptance-evidence-evaluator',
  'concept-priority',
  'path-adjustment-generator',
  // 2026-10-06 triage-judge 僵尸位退役（曾注册；按「不动历史数据」口径入本位不入 PURGED，见上注）
  'triage-judge',
  // 2026-12-07 profile-progress-report 完整退役（曾注册；同「不动历史数据」口径）
  'profile-progress-report',
  // 2026-12-09 补登其改名前的旧 id：learner-progress-report 的 alias 随 skill 一起从户口簿移除，
  // alias 映射因此消失，DB 里的 ACTIVE 历史行失去豁免依据，W1 会把它当真残留报出来。
  'learner-progress-report',
  // 2026-11-23 元技能退役（skill-author / skill-compiler）：注册代码与户口簿当时已摘，
  // 但漏登本名单——W1 于是把 system.db 里的 ACTIVE 历史行当残留报异常，健康中心长期 2 项红点。
  // 按本文件维护规则第 1 条（曾注册过即登记），本批口径为「不动历史数据」故放 RESIDUE_ONLY。
  'skill-author',
  'skill-compiler',
] as const;

/**
 * 全量清理名单：skills-maintenance --mode=retired 使用（项数见文件头；= PURGED + RESIDUE_ONLY）。
 */
export const ALL_RETIRED_SKILLS: readonly string[] = [...PURGED_SKILLS, ...RESIDUE_ONLY_SKILLS] as const;

// 不变量：PURGED ⊆ ALL（结构上由展开保证，此处显式断言防未来重构破坏）
{
  const allSet = new Set(ALL_RETIRED_SKILLS);
  const missing = PURGED_SKILLS.filter((name) => !allSet.has(name));
  if (missing.length > 0) {
    throw new Error(
      `[retired-skills] 不变量被破坏：PURGED_SKILLS 存在不在 ALL_RETIRED_SKILLS 的条目: ${missing.join(', ')}`,
    );
  }
}
