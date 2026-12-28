/**
 * AgentContractView：沙盘契约视图（P-A）
 *
 * 给定 agent，输出其"沙盘结构"——该 agent 的输入通道与输出字段，
 * 供写 Prompt 的人查阅（自文档化）与 sandbox: ref 对账（路径注册表）。
 *
 * 数据源：
 * - routings 表（field-dispatcher 缓存）：字段归属 + handoff + pathInRawOutput
 * - core fields（skill-output-validator 缓存）：字段类型
 *
 * 沙盘路径注册表：sandbox: 前缀 ref 的合法路径集合。
 * 命名规范：sandbox:<agentId>.<key>，key 对齐该 agent 的登记通道/状态池。
 */

import { getAgentRoutings, type FieldRoutingRow } from '../field-dispatcher';
import { listTopLevelAgents } from './agent-manifest.service';
import { loadCoreFieldDeclarations } from '../skill-registry/skill-output-validator';

export interface SandboxChannel {
  /** 沙盘路径：sandbox:<agentId>.<key> */
  path: string;
  key: string;
  fieldId: string;
  type: string;
  source: 'routing-channel' | 'routing-output';
  pathInRawOutput?: string | null;
  description?: string;
}

export interface AgentSandboxView {
  agentId: string;
  agentName: string;
  /** 该 agent 的输入通道（编排注入/交付给其 skill 的字段） */
  inputChannels: SandboxChannel[];
  /** 该 agent 名下的输出字段（含其 skill 名下的产出行） */
  outputFields: Array<{ fieldId: string; type: string; handoff: string[] }>;
}

const TOP_LEVEL_AGENT_IDS = ['goal-agent', 'path-agent', 'teaching-agent', 'profile-agent', 'simulation-agent'] as const;

/** sandbox ref 的 agent 标识：简名 → canonical agentId（写 Prompt 友好 + 规范一致） */
const SANDBOX_AGENT_ALIASES: Record<string, string> = {
  goal: 'goal-agent',
  path: 'path-agent',
  teaching: 'teaching-agent',
  profile: 'profile-agent',
  simulation: 'simulation-agent',
};

/**
 * 静态补充沙盘键：编排状态池中未登记 routings 行的合法键
 * （collectedData / teachingState / snapshot 等由 agent 编排代码维护的状态）。
 * 键以 `<agentId>.<key>` 表达，与 routings 推导键同一命名空间。
 */
export const SANDBOX_EXTRA_KEYS: Record<string, string[]> = {
  'goal-agent': [
    'collectedData.state',
    'collectedData.history',
    'collectedData.latestMessage',
    'collectedData.understanding',
    'collectedData.confirmedProposal',
    // 开放专题包边界（2026-12-26）：goal-conversation.service 在发起会话时把 topicScope 快照写入
    // collectedData.topicScope，goal-conversation 提示词据此遵守 exclude 硬边界。
    'collectedData.topicScope',
  ],
  'path-agent': [
    'normalizedInput',
    'normalizedInput.problemSpace.realProblem',
    'normalizedInput.learnerProfile.surfaceGoal',
    'normalizedInput.confirmedProposal',
    'normalizedInput.understanding.adjustments',
    // #192 复核残留：path-kc-mapping / path-reviewer 的 prerequisiteTree ref 指向**顶层**通道
    // （载荷是 kcMapperInput.prerequisiteTree / path-generation 评审入参）；normalizedInput
    // 从不产出该键，此前登记的 `normalizedInput.prerequisiteTree` 是永不存在的路径。
    'prerequisiteTree',
    // path-task-design 声明 ref: sandbox:path.materials（路径关联资料包，附件在前、联网在后）。
    // 此前未登记 ⇒ prompts:check-handoff:strict 判失败（sandbox-path-unregistered）。
    'materials',
    'previousMilestone',
    // path-task-design 的质检重试输入（上一次生成被判不合格时的修复提示）；
    // 主链路当前恒传 null，但 inputSchema 已声明、提示词规则 38 也引用它 —— 登记后声明三方一致。
    'repairHints',
    'milestones',
    'subtasks',
    'cognitiveCore',
    'planningHints',
    'replan',
    // path-task-design 声明、编排层直接注入的三个沙盘键（无路由行）——此前未登记，
    // prompts:check-handoff:strict 恒红（2026-10-04 与 epistemic-grounding 的 ref 缺口一并结清）：
    // schoolAnchor（校内锚：教材版本/考纲/进度）、supplementRequest（补课请求，提示词按规则消费）、
    // pathStageMap（渐进式设计的阶段映射）。
    'schoolAnchor',
    'supplementRequest',
    'pathStageMap',
    // 动态规划（2026-10-17）：上一阶段真实学习信号（渐进式设计/阶段推进时由 stage 链注入）。
    // path-task-design 提示词按它调整坡度与补强位置，必须登记，否则 strict 对账恒红。
    'previousStageOutcome',
    // 跨阶段去重事实源（2026-10-27 外部审查结清）：path-task-design 声明
    // ref: sandbox:path.allPreviousStageTasks，但此前未登记 ⇒ 编译门 advisory 恒在。
    // 编排层直接注入（stage-enrichment），登记后声明三方一致。
    'allPreviousStageTasks',
    // 路径拓扑（2026-11-18）：path-planning 从 normalizedInput.pathTopologyHint 读取定帧强信号，
    // 输出 topology 后由编排层以 path.pathTopology 注入 path-task-design。两处都需登记，
    // 否则 strict 对账判失败（sandbox-path-unregistered / sandbox-ref-unregistered）。
    'pathTopology',
    'normalizedInput.pathTopologyHint',
    // 开放专题包边界（2026-12-07）：path.coordinator 在单一挂载点把会话快照的
    // `topicScope {title,audience,include,exclude}` 写进 normalizedInput，path-planning 据此守排除项。
    'normalizedInput.topicScope',
    // 跨阶段 KC 复用（2026-12-11）：path-kc-mapping 声明 ref: sandbox:path.existingKcs
    // （前序阶段已建好的 KC 清单，渐进展开 Stage 2+ 时由编排层注入）；未登记会让
    // contract-closure / 沙盘 ref 对账判「声明与装配脱节」。
    'existingKcs',
    // A10 学习者已采纳的课堂补充发现（2026-12-21）：path-kc-mapping 声明 ref: sandbox:path.candidateKcs，
    // 由 replan 的 kcMapperInput 注入（buildKcMapperInputWithCandidates），只运输、不强制采用。
    'candidateKcs',
    // 最终对齐评审输入（2026-12-19）：final-alignment-reviewer 的只读 reviewPacket
    // （原始 goal 契约 + 调整事件 + 最终课堂证据），由 final-alignment-review service
    // 直接构建后送给 prompt，不是 path-agent 常规路由；在此登记以通过 sandbox ref 对账。
    'finalAlignmentReviewPacket',
  ],
  'teaching-agent': [
    'session.messages',
    'session.knowledgeState',
    'session.mode',
    'session.topic',
    'session.info',
    'session.evidence',
    'session.wrapup',
    'learningState',
    // #193（实例 1）：scenario 是 teaching 回合的「编排层整块组装」输入通道——
    // buildTeachingTurnInput（ai-teaching/teaching-turn-shared.ts）把 taskKcs/cognitiveFrame/materials/
    // taskProfile/pathProgress 等组装成单个顶层对象注入，没有单点抽取路径，因此**不作 routings 通道行**
    // （通道行不变式要求可按 pathInRawOutput 装配）；它在 prompts/orchestration/teaching.yaml 以 fields 行
    // 声明，并在此沙盘键注册表 + core inputs（sandbox:teaching.scenario）登记。
    'scenario',
    // 课堂材料本体（2026-11-18，2026-11-19 审计修正键位）：buildTeachingTurnInput 把它装配在
    // scenario.taskMaterial（来自 aiPromptTemplate.taskMaterials.byTask），提示词规则按同键消费。
    'scenario.taskMaterial',
    // 2026-11-24：teaching-opening / teaching-exit-ticket 的 inputs 声明
    // `sandbox:teaching.task.material`（与 teaching-turn 的 scenario.taskMaterial 同源，
    // 由 generateOpening / generateExitTicketForLesson 直接注入扁平 taskMaterial 键）。
    'task.material',
    'teachingState.classroomContext',
    'teachingState.teachingControlContext',
    'teachingState.classroomEventHistory',
    'learner.learnerProjection',
    'knowledge.state',
    // profile-learning-predict 的硬证据 inputs（2026-11-21 硬证据注入）：lessonReport 是
    // 上一节平台确定式契约产物（sessionArtifacts.lessonReport），knowledgeState 是课堂知识看板
    // ——两个键由编排/事件链产出，prediction 载荷按声明键引用（ref 只标来源，非键名）。
    'lessonReport',
    'knowledgeState',
    'controls.teachingControlContext',
    'classroomContext',
    'classroomEventContext',
    // 开场生成器（teaching-opening）的三个「编排注入」输入（03e9c08e 开场自由化：
    // 画像/学情锚/任务目标进输入）。值由编排层组装（ai-teaching/TeachingContextBuilder +
    // skills/v4-aux-skills 在调用前注入 learnerPersona/schoolAnchor/taskProfile），
    // 不是 routings 表可推导的通道 ⇒ 未登记会让 prompts:check-handoff --strict 判失败。
    'learner.persona',
    'school.anchor',
    'task.profile',
    // 2026-12-07 阶段协议下开场收薄：generateOpening 在 lessonPhase 生效时注入
    // singleBoardPlanned=true，提示词据此只做定位、不复制整表（同「编排注入」性质，
    // 无 routings 通道行）。未登记会让 prompts:check-handoff 判 sandbox-ref-unregistered。
    'singleBoardPlanned',
    // #181：开场生成器新增 learnerPrediction 输入（编排层 TaskContextBuilder 组装、
    // v4-aux-skills 在调用前注入），同「编排注入」性质，登记后 check-handoff --strict 通过。
    'learnerPrediction',
    // #197：teaching-wrapup 实收 7 键，其中 knowledgeContext / sessionStructure 由编排层
    // 现场拼装（teaching-session-lifecycle / wrapup-regen），提示词规则依赖但 core inputs 未声明。
    // 补声明后这两个「编排注入」键需登记，否则 prompts:check-handoff --strict 判 sandbox-path-unregistered。
    'session.knowledgeContext',
    'session.structure',
    // #199：profile-learning-predict 的输入契约补齐后，其三个「编排注入」键需登记——
    // knowledgeStateSummary/taskContext 由教学链现场组装（TeachingContextBuilder），
    // fatigueSignal 由 learningState 分类派生；不登记会让 --strict 判 sandbox-path-unregistered。
    'knowledgeStateSummary',
    'taskContext',
    // 2026-11-21 教学开场契约补齐：teaching-opening 编排层直接注入的上一课摘要 /
    // 结构化前序 / 交付形式偏好，此前只在 rules 里消费、inputs 未声明，字段血缘断链。
    'lastLessonRecap',
    'priorLearningContext',
    'learningSignal',
    // 2026-12-05 板面口径进终检题：teaching-exit-ticket 新增
    // ref: sandbox:teaching.board.schema（本课板面的行列名/步骤序，由编排层在
    // generateExitTicketForLesson 时注入）。未登记会让 prompt-lab 契约闭环测试
    // 判 sandbox-ref-unregistered。
    'board.schema',
    // 教学开场 core 输入 estimatedMinutes（本课真实预计学习时长，来自 subtasks）由编排层直接注入；
    // 未登记会让 prompt-lab 契约闭环测试判 sandbox-ref-unregistered。
    'estimatedMinutes',
  ],
  'profile-agent': [
    'snapshot.dynamicState',
    'snapshot.learningControlState',
    'snapshot.replanSignal',
    'snapshot.teachingHints',
    'snapshot.knowledgeMemory.currentPath',
    'snapshot.knowledgeMemory.globalSignals',
    'profile.narrativeInsights',
    'profile.curriculumControls',
    // 键名修正（2026-11-11 字段审计）：validateSandboxPath 会把 `sandbox:profile.X`
    // 的 key 解析成 `X`（agent 段已剥离），上面两条带 `profile.` 前缀的键只在
    // `sandbox:profile.profile.X` 这种双前缀下才命中。补无前缀别名，让
    // `sandbox:profile.narrativeInsights` / `sandbox:profile.curriculumControls` 可注册。
    'narrativeInsights',
    'curriculumControls',
  ],
  'simulation-agent': [
    'learner',
    'story',
    'visibleContext',
    'currentPhase',
    'previousLearnerState',
    'task',
    'pathProposal',
    'goalState',
    'previousReaction',
    'learnerState',
    'currentTask',
    'knowledgeSnapshot',
    // 2026-11-21：代码计算的单轮信息负荷（工作记忆超载信号，编排层直接注入）
    'overloadSignal',
    // 2026-11-21：编排层分层采样坐标（persona-designer 硬约束）
    'samplingDirectives',
    // 2026-11-21：跨轮持有的错误直觉（受控错误轮写入，最多 3 轮）
    'heldMisconception',
    // epistemic-grounding 声明 ref: sandbox:simulation.forcedCorrectness（编排层受控错误采样指令，
    // simulation.learn-phase 直接注入、无路由行）。此前该 core 文件缺 ref 而 schema 不合法，
    // 全量扫描/编译工具链与 CI prompts:core:check 因此一直红（2026-10-04 修复）。
    'forcedCorrectness',
    // 判决器在检查点回合需要看到题干/选项（教师 reply 不再打印选项）
    'pendingCheckpoint',
    'personaAnchorHint',
    'friction',
    'publicTrace',
    'refereeTrace',
    'control',
    'experimentSummary',
    'storyMeta',
    'metricCompleteness',
    'actorProfile',
    'frictionBudget',
    'learnerPrivateState',
    'preferredLevels',
    'candidatePersonas',
    'recentPersonaHints',
    'existingPersonaSeed',
    'preferredDomains',
    'preferredGoalTypes',
    'preferredMotivations',
    'avoidDomains',
    'candidateDomains',
    'recentScenarioHints',
    'existingStoryPool',
    'learnerMemory',
    // 2026-12-10：收束确认面板（teaching-closure-proposal 产出，simulation-learn-turn
    // 的 learner 用它决定 acceptClosure / 继续 chat）。面板由编排层直接注入，无路由行，
    // 不登记会让 contract-closure 判 sandbox-ref-unregistered。
    'closurePanel',
    // 判决器/模拟器的概念先验：原先只塞在 learner 对象里，提示词契约无法显式声明；
    // payload 实际在顶层/尾部下发，必须登记，否则 prompts:check-handoff:strict 恒红。
    'knownConcepts',
    'struggleConcepts',
    'conceptProgress',
    'temporalContext',
    'memoryRecall',
    'persona',
    'turnSequence',
    // D1（2026-11-19）：学习者离场语义需要「本节已发生回合数 / 软预算」作为时间感输入，
    // assisted（simulation.learn-phase）与 blackbox（blackbox-runner）直接注入。
    'turnIndex',
    'turnBudget',
    'existingKnown',
    'existingStruggle',
  ],
};

/**
 * 沙盘路径注册表：该 agent 下所有合法 sandbox 键。
 * 键来源：
 * 1) routings 行中 handoff 指向其成员 skill 的字段（输入通道）；
 * 2) 该 agent 名下的全部输出字段（交付声明）。
 */
export async function buildAgentSandboxView(agentId: string): Promise<AgentSandboxView> {
  const agents = listTopLevelAgents();
  const agent = agents.find((item) => item.id === agentId);
  const agentName = agent?.name || agentId;
  const memberSkills = agent?.agentMembers || [];

  const routings = await getAgentRoutings(agentId);
  const skillRoutings = (await Promise.all(
    memberSkills.map((skillId) => getAgentRoutings(skillId).catch(() => []))
  )).flat() as FieldRoutingRow[];

  // 输入通道：agent 名下 handoff 指向成员 skill 的行（编排注入）+ 成员 skill 名下 handoff 含本 agent 的行（交付）
  const inputRows = [
    ...routings.filter((row) => row.handoff.some((target) => memberSkills.includes(target))),
    ...skillRoutings.filter((row) => row.handoff.includes(agentId)),
  ];
  const seenInputs = new Set<string>();
  const inputChannels: SandboxChannel[] = [];
  for (const row of inputRows) {
    if (seenInputs.has(row.fieldId)) continue;
    seenInputs.add(row.fieldId);
    const fieldType = await resolveFieldType(row);
    inputChannels.push({
      path: `sandbox:${agentId}.${row.fieldId}`,
      key: row.fieldId,
      fieldId: row.fieldId,
      type: fieldType,
      source: row.agentId === agentId ? 'routing-channel' : 'routing-output',
      pathInRawOutput: row.pathInRawOutput,
      description: row.notes || undefined,
    });
  }

  // 输出字段：agent 名下 + 成员 skill 名下的全部行
  const outputRows = [...routings, ...skillRoutings];
  const seenOutputs = new Set<string>();
  const outputFields: AgentSandboxView['outputFields'] = [];
  for (const row of outputRows) {
    if (seenOutputs.has(row.fieldId)) continue;
    seenOutputs.add(row.fieldId);
    outputFields.push({
      fieldId: row.fieldId,
      type: await resolveFieldType(row),
      handoff: row.handoff,
    });
  }

  return { agentId, agentName, inputChannels, outputFields };
}

async function resolveFieldType(row: FieldRoutingRow): Promise<string> {
  try {
    const fieldId = row.fieldId;
    const root = fieldId.split('.')[0];
    const core = await loadCoreFieldDeclarations(root);
    if (core) {
      const declared = core.find((f) => f.name === fieldId || fieldId.startsWith(`${f.name}.`));
      if (declared) return declared.type;
    }
  } catch {
    // 忽略，回退 valueType
  }
  return row.valueType || 'unknown';
}

/**
 * 全 agent 沙盘视图（说明书生成与注册表查询共用）
 */
export async function buildAllAgentSandboxViews(): Promise<AgentSandboxView[]> {
  const views: AgentSandboxView[] = [];
  for (const agentId of TOP_LEVEL_AGENT_IDS) {
    views.push(await buildAgentSandboxView(agentId));
  }
  return views;
}

/**
 * sandbox: ref 对账：检查沙盘路径是否注册。
 * 返回 null = 已注册；否则返回缺路径描述。
 */
export async function validateSandboxPath(refPath: string): Promise<string | null> {
  // refPath 形如 goal.collectedData.state（不含 sandbox: 前缀）；agent 标识支持简名与 canonical
  const [rawAgentId, ...rest] = refPath.split('.');
  if (!rawAgentId) {
    return `sandbox 路径 ${refPath} 缺少 agent 标识`;
  }
  const agentId = SANDBOX_AGENT_ALIASES[rawAgentId] || rawAgentId;
  if (!(TOP_LEVEL_AGENT_IDS as readonly string[]).includes(agentId)) {
    return `sandbox 路径 ${refPath} 的 agent 不在顶层 5 agent 中`;
  }
  const key = rest.join('.');
  if (!key) {
    return `sandbox 路径 ${refPath} 缺少沙盘键`;
  }
  const view = await buildAgentSandboxView(agentId);
  const channel = view.inputChannels.find((c) => c.key === key);
  const output = view.outputFields.find((f) => f.fieldId === key);
  const extra = (SANDBOX_EXTRA_KEYS[agentId] || []).includes(key);
  if (channel || output || extra) return null;
  return `sandbox 路径 ${refPath} 未注册（合法键见 prompts/agent-snapshots.md）`;
}

/** 导出顶层 agent id 列表（供对账/文档） */
export const SANDBOX_AGENT_IDS = TOP_LEVEL_AGENT_IDS;
