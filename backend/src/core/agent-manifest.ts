/**
 * Agent Manifest - 真理源
 *
 * 架构：
 *   - 5 个顶层 Agent（kind=agent）：goal / path / teaching / profile / simulation
 *     - Agent 是"编排器"，不持有 system prompt，不直接调用 LLM
 *     - Agent 下辖一组 Skill（agentMembers，由 prompts/skills.yaml parentAgent 派生，P1）
 *   - N 个 Skill（kind=skill）：实际持有 prompt、调用 LLM 的执行单元
 *
 * 铁律（由 validateManifest 启动时强制）：
 *   - kind=agent: 不允许有 defaultModelConfig，agentMembers 必须非空
 *   - kind=skill: id 必须以 'skill:' 开头
 *   - alias: 仅用于旧 id 向新 id 的兼容映射
 *
 * agentMembers 派生：
 *   - 数据源 = prompts/skills.yaml 条目 parentAgent 字段（唯一来源），本模块惰性加载
 *     （首次调用 getAgentMembersOfAgent 时 require skills-file，避免模块顶部静态 import
 *     造成循环依赖与启动顺序问题）。
 *   - 过渡回滚：SKILLS_FILE_DISABLED=1 时回退 LEGACY_AGENT_MEMBERS（旧手写值，见 §5.3）。
 */

export type AgentRuntimeKind = 'agent' | 'skill' | 'alias';

export type MonitoringGroupName =
  | 'Goal'
  | 'Path'
  | 'Teaching'
  | 'Profile'
  | 'Simulation'
  | 'Tool'
  // 兼容旧值（不再新增）
  | 'RequirementCollection'
  | 'PathPlanning'
  | 'LearnerOrchestration'
  | 'TeachingOrchestration'
  | 'LearningCompanion'
  | 'SessionWrapup'
  | 'SimulationOrchestration';

export interface AgentManifestEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  kind: AgentRuntimeKind;
  runtimeEnabled: boolean;
  /**
   * 是否顶层编排器（用于「官方 Agent 目录」等展示身份）。
   * 注意：它**不**决定用户「AI 任务记录」默认列表是否可见——goal-agent/teaching-agent
   * 为 true 只是展示身份，真实调用记在 skill:goal-conversation / skill:teaching-turn 名下。
   */
  userVisible: boolean;
  /**
   * 是否进入用户默认「AI 任务记录」列表（GET /me/agent-logs 不带筛选时放行）。
   * 只标**真实写日志的业务动作**；未标 = 不进默认列表（内部 skill / 平台底层调用）。
   */
  userListed?: boolean;
  monitoringGroup?: MonitoringGroupName;
  aliases?: string[];
  agentMembers?: string[];
  defaultModelConfig?: {
    temperature: number;
    maxTokens: number;
  };
  ioContractVersion?: 'legacy' | 'agent-output-v1';
  /** kind=skill 时若该 skill 仅是聚合/handler-only、确无 prompt，可设此标志跳过 prompt 文件校验 */
  noPromptFile?: boolean;
}

const AGENT_MANIFEST: AgentManifestEntry[] = [
  // ============ 5 顶层 Agent（编排器，无 prompt） ============
  {
    id: 'goal-agent',
    name: '目标 Agent',
    description: '收集学习目标与上下文，输出 Goal Understanding',
    category: 'agent',
    kind: 'agent',
    runtimeEnabled: true,
    userVisible: true,
    monitoringGroup: 'Goal',
    // Phase 3：裸名 goal-conversation 归 skill，不再作为 goal-agent 别名（避免与 skill 冲突）
    aliases: ['requirement-agent']
    // agentMembers 由 prompts/skills.yaml parentAgent 派生（P1，见 getAgentMembersOfAgent）
  },
  {
    id: 'path-agent',
    name: '路径 Agent',
    description: '规划学习路径与阶段拆分',
    category: 'agent',
    kind: 'agent',
    runtimeEnabled: true,
    userVisible: true,
    // 唯一真正写日志（阶段流水）的顶层 Agent：goal-agent/teaching-agent 全表 0 行
    userListed: true,
    monitoringGroup: 'Path'
    // agentMembers 由 prompts/skills.yaml parentAgent 派生（P1）
  },
  {
    id: 'teaching-agent',
    name: '教学 Agent',
    description: 'AI 教学会话编排：单轮教学、伴学补强、课后产出',
    category: 'agent',
    kind: 'agent',
    runtimeEnabled: true,
    userVisible: true,
    monitoringGroup: 'Teaching',
    aliases: ['ai-teaching-agent', 'ai-teaching']
    // agentMembers 由 prompts/skills.yaml parentAgent 派生（P1）
  },
  {
    id: 'profile-agent',
    name: '学习者 Agent',
    description: '编排学习者画像、状态聚合、知识沉淀与 snapshot/projection 刷新',
    category: 'agent',
    kind: 'agent',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile'
    // agentMembers 由 prompts/skills.yaml parentAgent 派生（P1）
  },
  {
    id: 'simulation-agent',
    name: '虚拟学习者 Agent',
    description: '编排虚拟学习者：正式黑盒按故事→Goal→Path 结果→Learn 运行；路径评估器仅用于辅助调试',
    category: 'agent',
    kind: 'agent',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation'
    // agentMembers 由 prompts/skills.yaml parentAgent 派生（P1）
  },

  // ============ Goal 下辖 Skills ============
  {
    id: 'skill:goal-conversation',
    name: '目标对话 Skill',
    description: '与学习者多轮对话，收集学习目标',
    category: 'goal',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    // 用户发起的业务动作，默认列表可见（目标对话真实日志记在这里，不在 goal-agent）
    userListed: true,
    monitoringGroup: 'Goal',
    aliases: ['goal-conversation-agent', 'goal-conversation'],
    ioContractVersion: 'agent-output-v1',
    // 与 prompts/core/goal-conversation.yaml 及 handler codeDefaults 对齐（仅展示/兜底，权威在 ACTIVE prompt）
    defaultModelConfig: { temperature: 0.7, maxTokens: 64000 }
  },

  // ============ Path 下辖 Skills ============
  {
    id: 'skill:path-planning',
    name: '路径规划 Skill',
    description: '生成学习路径主结构',
    category: 'path',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    userListed: true,
    monitoringGroup: 'Path',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.2, maxTokens: 64000 }
  },
  {
    id: 'skill:path-task-design',
    aliases: ['stage-designer', 'skill:stage-designer'],
    name: '阶段设计 Skill',
    description: '细化阶段内的任务与验收点',
    category: 'path',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Path',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.3, maxTokens: 64000 }
  },
  {
    id: 'skill:path-reviewer',
    name: '路径评审 Skill',
    description: '对 path-planning 生成的路径做 CIDDP 五维度评审，低于阈值触发重规划',
    category: 'path',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Path',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.3, maxTokens: 4000 }
  },
  {
    id: 'skill:path-kc-mapping',
    aliases: ['kc-mapper', 'skill:kc-mapper'],
    name: '知识组件映射 Skill',
    description: '将认知概念和子任务分解为细粒度 KC，标注前置依赖关系',
    category: 'path',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Path',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.3, maxTokens: 8000 }
  },

  // ============ Learning 下辖 Skills ============
  {
    id: 'skill:teaching-turn',
    name: '教学回合 Skill',
    description: '生成单轮教学回复与结构化教学状态',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    // 授课真实日志记在这里，不在 teaching-agent（后者全表 0 行）
    userListed: true,
    monitoringGroup: 'Teaching',
    aliases: ['teaching-turn-agent'],
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.7, maxTokens: 4000 }
  },
  {
    id: 'skill:teaching-peer-reinforcement',
    name: '伴学补强 Skill',
    description: '同伴式引导讨论与理解补强',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Teaching',
    aliases: ['peer-agent', 'peer-reinforcement', 'skill:peer-reinforcement'],
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.7, maxTokens: 4000 }
  },
  {
    id: 'skill:teaching-wrapup',
    name: '课后产出 Skill',
    description: '生成课后总结与评估',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    userListed: true,
    monitoringGroup: 'Teaching',
    aliases: ['teaching-wrapup-agent', 'session-wrapup', 'skill:session-wrapup'],
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.7, maxTokens: 4000 }
  },
  // 2026-10-29 数据审计 M-20：此前漏登记 manifest，/agents/logs 按监测组筛选时该 Skill
  // （教学开场白生成，周窗 604 行/36 错）不归属任何组、教学环节统计系统性漏计。
  // 教学主链第 2 步（ai-teaching.definition step 2 opening-generation），模型参数对齐
  // prompts/core/teaching-opening.yaml params。
  {
    id: 'skill:teaching-opening',
    aliases: ['teaching-opening-generator', 'skill:teaching-opening-generator'],
    name: '课堂开场交互生成器 Skill',
    description: '生成教学 Session 的开场 message、question 与 quickReplies',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Teaching',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.4, maxTokens: 64000 }
  },
  // （课堂板书设计器，v19 白板的执行体：ai-teaching/teaching-board-design.service 以 agentId
  // skill:teaching-board-design 写调用日志）与 teaching-opening 同因登记：不登记则
  // 不归属任何监控组、教学环节统计漏计。模型参数对齐 service 内 generationOverride
  // （temperature 0.2/重试 0.45、maxTokens 16000，BOARD_DESIGNER_MODEL 可环境覆盖）。
  {
    id: 'skill:teaching-board-design',
    aliases: ['board-designer', 'skill:board-designer'],
    name: '课堂板书设计器 Skill',
    description: '按本轮教学意图生成课堂白板（认知减负区）的两栏板面 spec',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Teaching',
    // #235：它**有**提示词（prompts/skill.teaching-board-design.md），只是没有 core yaml 源。
    // 这里原先写 true 与 skills.yaml 的声明一起构成「同一件事的两份互相否定声明」。
    noPromptFile: false,
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.2, maxTokens: 16000 }
  },

  // ============ Profile 下辖 Skills ============
  {
    id: 'skill:profile-learner-model',
    name: '学习者模型 Skill',
    description: '聚合学习者画像、状态与知识记忆（handler-only，无 LLM prompt）',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    aliases: ['profile-learner-model-agent', 'learner-model', 'skill:learner-model'],
    noPromptFile: true,
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.3, maxTokens: 1000 }
  },
  {
    id: 'skill:profile-lesson-enrich',
    aliases: ['lesson-knowledge-enricher', 'skill:lesson-knowledge-enricher'],
    name: '课后知识增强 Skill',
    description: '课后单次调用：蒸馏知识台账增量并抽取隐性概念线索',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.4, maxTokens: 4000 }
  },
  // 2026-10-14 用户拍板由 teaching 段迁入：产出是学习者页面文案（dashboard/path 首屏），
  // 消费画像阶段的 learnerSnapshot/learningState，不在授课交付链上（teaching.yaml routings 无它）
  {
    id: 'skill:profile-adaptive-copy',
    aliases: ['adaptive-guidance-copy', 'skill:adaptive-guidance-copy'],
    name: '自适应引导文案 Skill',
    description: '根据情境生成自适应引导话术',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.7, maxTokens: 800 }
  },
  // ============ 课内/课后平台内部 aux skill ============
  // 走查 N1：这 4 个此前**没登记进 manifest**，于是绕过了「userVisible=false 不进
  // 用户 AI 任务列表」的过滤，在通知中心显示成 4 条没有名字的「AI 任务」。
  // 它们都是平台内部机制（不是用户发起的动作），一律 userVisible: false。
  {
    id: 'skill:profile-state-review',
    aliases: ['learner-state-review', 'skill:learner-state-review'],
    name: '学习状态复盘 Skill',
    description: '课内状态复盘（LLM 观测）：给出"为什么卡、下一步怎么调"的诊断判断',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.4, maxTokens: 4000 }
  },
  {
    id: 'skill:profile-concept-consolidate',
    aliases: ['concept-consolidator', 'skill:concept-consolidator'],
    name: '概念归并 Skill',
    description: '判断哪些知识点名字其实是同一个概念的不同说法，输出可执行的归并建议',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.2, maxTokens: 4000 }
  },
  {
    id: 'skill:profile-concept-load',
    aliases: ['concept-load-estimator', 'skill:concept-load-estimator'],
    name: '概念负担评估 Skill',
    description: '逐条判断知识点的真实负担：装了 1 个还是几个概念、陈述性/程序性、检索难度档',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.2, maxTokens: 4000 }
  },
  {
    id: 'skill:teaching-replan-attribution',
    aliases: ['replan-attribution', 'skill:replan-attribution'],
    name: '重排归因 Skill',
    description: '在给定证据里找出路径值得重排的主因、在候选方向里选一个并留下可检验断言',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.3, maxTokens: 4000 }
  },
  {
    id: 'skill:profile-learning-predict',
    aliases: ['learning-predictor', 'skill:learning-predictor'],
    name: '学习表现预测 Skill',
    description: '任务开始前预测卡壳风险与建议深度，校准闭环验证',
    category: 'profile',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Profile',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.2, maxTokens: 1200 }
  },

  // ============ Simulation 下辖 Skills ============
  {
    id: 'skill:simulation-persona-designer',
    aliases: ['virtual-learner-persona-designer', 'skill:virtual-learner-persona-designer'],
    name: '虚拟学习者人格设计 Skill',
    description: '为虚拟学习者生成稳定人格设定',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.8, maxTokens: 64000 }
  },
  {
    id: 'skill:simulation-scenario-designer',
    aliases: ['virtual-learner-scenario-designer', 'skill:virtual-learner-scenario-designer'],
    name: '虚拟学习者场景设计 Skill',
    description: '设计虚拟学习者的学习目标场景',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.9, maxTokens: 64000 }
  },
  {
    id: 'skill:simulation-goal-dialogue',
    aliases: ['virtual-learner-goal-dialogue-simulator', 'skill:virtual-learner-goal-dialogue-simulator'],
    name: '虚拟学习者目标对话模拟 Skill',
    description: '模拟虚拟学习者在 Goal 阶段的回复',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.8, maxTokens: 64000 }
  },
  {
    id: 'skill:simulation-path-evaluate',
    aliases: ['virtual-learner-path-evaluator', 'skill:virtual-learner-path-evaluator'],
    name: '虚拟学习者路径评估 Skill',
    description: '模拟虚拟学习者对 Path 的反馈与评估',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.8, maxTokens: 64000 }
  },
  {
    id: 'skill:simulation-learn-turn',
    aliases: ['virtual-learner-learn-turn-simulator', 'skill:virtual-learner-learn-turn-simulator'],
    name: '虚拟学习者教学回合模拟 Skill',
    description: '模拟虚拟学习者在 Learn 阶段的单轮回复',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.8, maxTokens: 64000 }
  },
  {
    id: 'skill:simulation-epistemic-grounding',
    aliases: ['virtual-learner-epistemic-grounding', 'skill:virtual-learner-epistemic-grounding'],
    name: '虚拟学习者认知判决 Skill',
    description: '基于学习者画像掌握度，对本轮能否做对当前步骤做离散认知判决（BEAGLE 物理两阶段第一段）',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.3, maxTokens: 800 }
  },
  {
    id: 'skill:simulation-referee',
    aliases: ['virtual-learner-referee', 'skill:virtual-learner-referee'],
    name: '平台体验裁判 Skill',
    description: '基于 Blackbox 公开轨迹、旁路诊断和控制回执生成独立实验裁判报告',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.2, maxTokens: 2400 }
  },
  {
    id: 'skill:simulation-memory-curate',
    aliases: ['virtual-learner-memory-curator', 'skill:virtual-learner-memory-curator'],
    name: '虚拟学习者课后记忆提炼 Skill',
    description: '以虚拟学习者本人视角，从课堂回合中提炼"自己觉得学会了什么、卡在哪"，产出可沉淀的记忆增量',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.3, maxTokens: 2400 }
  },
  {
    id: 'skill:simulation-actor-audit',
    aliases: ['virtual-learner-actor-auditor', 'skill:virtual-learner-actor-auditor'],
    name: '角色保真审计 Skill',
    description: '基于画像、故事、摩擦预算、私有状态和公开行为评估合成学习者可信度',
    category: 'simulation',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Simulation',
    ioContractVersion: 'agent-output-v1',
    defaultModelConfig: { temperature: 0.2, maxTokens: 2400 }
  },
  // ============ Tool Skills（工具类，无 LLM prompt） ============
  {
    id: 'skill:mcp-tool',
    name: 'MCP 工具调用 Skill',
    description: '通过统一 Capability Runtime 调用用户或平台配置的 MCP 工具',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    noPromptFile: true
  },
  {
    id: 'skill:web-search',
    name: '网页搜索 Skill',
    description: '调用外部搜索 provider（TinyFish / Tavily / Exa）检索网页并返回结构化结果',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    noPromptFile: true
  },
  {
    id: 'skill:web-fetch',
    name: '网页抓取 Skill',
    description: '调用外部抓取 provider（TinyFish / Tavily / Exa）取回指定 URL 的正文内容',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    noPromptFile: true
  },
  {
    id: 'skill:decision-gate',
    name: '决策闸门 Skill',
    description: '调用外部决策模型（Clef / jev 系）把一段材料与一组带类型的问题转成概率化判定（choice/noul/score）',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    noPromptFile: true
  },
  {
    id: 'skill:path-material-collect',
    aliases: ['material-collector', 'skill:material-collector'],
    name: '资料采集编排器 Skill',
    description: '在 goal→path 之间采集外部权威资料：确定性编排 search→选源→fetch，LLM 仅抽取带引文的要点，产出 Material Pack',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    noPromptFile: true
  },
  {
    id: 'skill:path-material-brief',
    aliases: ['material-brief', 'skill:material-brief'],
    name: '资料理解摘要器 Skill',
    description: 'Document Summary Index 摘要节点：对上传资料一次性产出结构化理解 brief（是什么/讲什么/目录/核心概念/文档组织维度），持久化在资料记录上供 goal/path 复用',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    noPromptFile: true
  },
  {
    id: 'skill:teaching-classroom-judge',
    aliases: ['classroom-quality-judge', 'skill:classroom-quality-judge'],
    name: '课堂质量独立评审 Skill',
    description: '课堂级独立 LLM 病历单：单节课逐轮记录 + 学习者真实可见的板书/图文载荷 + 收束产出，产出 code/severity/evidenceIds 结构化发现（2026-11-13 mini-batch，referee 看不到课堂内部证据的补位面）',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    noPromptFile: true
  },
  {
    id: 'skill:final-alignment-reviewer',
    name: '最终导向对齐评审 Skill',
    description: '整条学习路径完成后，独立对照原始 goal 契约、调整记录与最终课堂证据，判断最终结果是否仍对齐原始目标（只读评审，不改路径/不回写教学）',
    category: 'path',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Path',
    defaultModelConfig: { temperature: 0.2, maxTokens: 4000 },
    noPromptFile: false
  },
  {
    id: 'skill:teaching-observer',
    name: '课堂回合观测器 Skill',
    description: '课堂回合旁路观测器：只提取不参与当轮教学决策的观测信号（selfAssessmentSignal / rsmAttempts），回合提交后异步运行、shadow 双写阶段另表落库对账（2026-11-30 teaching-observer 最小切分第一步）',
    category: 'tool',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Tool',
    // 与 prompts/core/teaching-observer.yaml 的 params 对齐（仅展示/兜底，权威在 ACTIVE prompt）
    defaultModelConfig: { temperature: 0, maxTokens: 64000 },
    noPromptFile: false
  },
  // 2026-12-07 归属补齐：这两条一直在 skills.yaml 里注册、也有 core 文件，却漏登记 manifest。
  // 缺 manifest 条目会让 getCanonicalAgentId 补不出 `skill:` 前缀，于是 parentAgent 派生出的
  // 成员列表永远匹配不上——Skill 目录里因此显示「未归属」。与 teaching-opening 同因。
  {
    id: 'skill:teaching-exit-ticket',
    name: '课末终检题生成器 Skill',
    description: '结课前生成一道覆盖契约核心 KC 的新情境终检题（独立于课内检查点）',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Teaching',
    // 与 prompts/core/teaching-exit-ticket.yaml 的 params 对齐（仅展示/兜底，权威在 ACTIVE prompt）
    defaultModelConfig: { temperature: 0.5, maxTokens: 64000 },
    noPromptFile: false
  },
  {
    id: 'skill:teaching-retention-probe',
    name: '延迟保持探针生成器 Skill',
    description: '课后 24–72 小时对已学核心 KC 生成一道新情境单点题（独立判分）',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Teaching',
    // 与 prompts/core/teaching-retention-probe.yaml 的 params 对齐（仅展示/兜底，权威在 ACTIVE prompt）
    defaultModelConfig: { temperature: 0.5, maxTokens: 64000 },
    noPromptFile: false
  },
  // 课堂涌现候选的语义抽取 + 分诊（2026-12-20）：handler-only 直调型（callPrompt；不进 v4-aux 派发表，
  // 因而无 parentAgent / 不属于 teaching-agent 的 agentMembers）。输出经服务层逐条核验后才入候选账本。
  // 模型参数对齐 prompts/core/emergent-kc-extract.yaml params。
  {
    id: 'skill:emergent-kc-extract',
    name: '课堂涌现知识点语义抽取器 Skill',
    description: '从课堂对话与课末产物中语义抽取契约外、非复述的新理解与开放问题，并给出关系/新颖度/相关 KC 等分诊字段',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Teaching',
    defaultModelConfig: { temperature: 0.2, maxTokens: 64000 },
    noPromptFile: false
  },
  // 课堂涌现候选 feed 级语义 gate（2026-12-20）：handler-only 直调型（utils/emergent-kc-feed-gate.ts 直接 callPrompt；
  // 不进 v4-aux 派发表、无 parentAgent）。先 shadow，不接主 feed；模型参数对齐 prompts/core/emergent-kc-feed-gate.yaml params。
  {
    id: 'skill:emergent-kc-feed-gate',
    name: '课堂涌现候选 Feed 语义 Gate Skill',
    description: '按目标 stage/lesson 对涌现候选池复评 keep/relevance/novelty/duplicateOf/anchorNodeId（先 shadow，不改主 feed）',
    category: 'teaching',
    kind: 'skill',
    runtimeEnabled: true,
    userVisible: false,
    monitoringGroup: 'Teaching',
    defaultModelConfig: { temperature: 0.1, maxTokens: 64000 },
    noPromptFile: false
  }
];

const manifestMap = new Map(AGENT_MANIFEST.map(item => [item.id, item]));
const aliasToCanonical = new Map<string, string>();

for (const item of AGENT_MANIFEST) {
  for (const alias of item.aliases || []) {
    aliasToCanonical.set(alias, item.id);
  }
}

// ============================================================
// agentMembers 派生（P1）
// ============================================================

/**
 * 旧手写 agentMembers 过渡镜像（deprecated）：
 * - 用途 1：SKILLS_FILE_DISABLED=1 过渡回滚点（规格 §5.3，仅限一版发布窗口）；
 * - 用途 2：P1 验收"派生结果与手写逐项相等"的 diff 基准（check-skills-file.ts / 单测断言）。
 * 正常路径不读取本表；agentMembers 唯一来源 = prompts/skills.yaml parentAgent。
 */
export const LEGACY_AGENT_MEMBERS: Record<string, string[]> = {
  'goal-agent': ['skill:goal-conversation'],
  // 2026-12-07：path-material-brief 补齐归属（调用方 path.coordinator.materials.ts）
  'path-agent': ['skill:path-planning', 'skill:path-task-design', 'skill:path-reviewer', 'skill:path-kc-mapping', 'skill:path-material-brief'],
  // 2026-12-07：此前只有 3 个 mainline 成员，handler-only / aux 那 6 个 Skill 一直没归属，
  // 在 Skill 目录里显示为「未归属」。归属依据见各 Skill 的调用方注释。
  'teaching-agent': [
    'skill:teaching-turn',
    'skill:teaching-peer-reinforcement',
    'skill:teaching-wrapup',
    'skill:teaching-classroom-judge',
    'skill:teaching-observer',
    'skill:teaching-opening',
    'skill:teaching-exit-ticket',
    'skill:teaching-retention-probe',
    'skill:teaching-replan-attribution'
  ],
  // profile-adaptive-copy 2026-10-14 由 teaching-agent 迁入（产出=学习者页面文案，见 skills.yaml 注释）。
  // 顺序 = skills.yaml 文件顺序（P1 派生等价校验按文件序比对，不能随意排）
  'profile-agent': [
    'skill:profile-adaptive-copy',
    'skill:profile-learner-model',
    'skill:profile-lesson-enrich',
    'skill:profile-learning-predict',
    // 2026-12-07：状态复盘 / 概念归并 / 概念负担三个 aux Skill 补齐归属
    'skill:profile-state-review',
    'skill:profile-concept-consolidate',
    'skill:profile-concept-load'
  ],
  'simulation-agent': [
    'skill:simulation-persona-designer',
    'skill:simulation-scenario-designer',
    'skill:simulation-goal-dialogue',
    'skill:simulation-path-evaluate',
    'skill:simulation-learn-turn',
    'skill:simulation-referee',
    'skill:simulation-memory-curate',
    'skill:simulation-actor-audit',
    'skill:simulation-epistemic-grounding'
  ]
};

let derivedParentAgentMembers: Map<string, string[]> | null = null;

/**
 * 读取某顶层 Agent 下辖的成员 skill id 列表（含 skill: 前缀，顺序 = skills.yaml 文件顺序）。
 * 惰性加载：首次调用时 require skills-file（绝不在模块顶部静态 import，避免循环依赖），
 * 结果进程级缓存。SKILLS_FILE_DISABLED=1 时回退 LEGACY_AGENT_MEMBERS。
 */
export function getAgentMembersOfAgent(agentId: string): string[] {
  if (process.env.SKILLS_FILE_DISABLED === '1') {
    return [...(LEGACY_AGENT_MEMBERS[agentId] || [])];
  }
  if (!derivedParentAgentMembers) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const skillsFile = require('../services/skill-registry/skills-file');
    const book = skillsFile.loadSkillsBookRaw();
    const map = new Map<string, string[]>();
    for (const entry of book.skills) {
      if (!entry.parentAgent) continue;
      const members = map.get(entry.parentAgent) || [];
      members.push(`skill:${entry.skillId}`);
      map.set(entry.parentAgent, members);
    }
    derivedParentAgentMembers = map;
  }
  return [...(derivedParentAgentMembers.get(agentId) || [])];
}

/** 返回带派生 agentMembers 的条目副本（对外 API 形状不变，内容与手写时代一致） */
function withDerivedMembers(entry: AgentManifestEntry): AgentManifestEntry {
  const copy = { ...entry };
  if (copy.kind === 'agent') {
    copy.agentMembers = getAgentMembersOfAgent(copy.id);
  }
  return copy;
}

/**
 * 原始条目（不附加派生 agentMembers），供 skills-file 校验器（F12）与脚本对账使用。
 * 注意：不要在此处调用任何会触发 agentMembers 派生的函数（否则与 loadSkillsFile 互为递归）。
 */
export function listRawManifestEntries(): AgentManifestEntry[] {
  return AGENT_MANIFEST.map(item => ({ ...item }));
}

export function listAgentManifest(): AgentManifestEntry[] {
  return AGENT_MANIFEST.map(withDerivedMembers);
}

export function getAgentManifest(agentId: string): AgentManifestEntry | undefined {
  const canonical = getCanonicalAgentId(agentId);
  const entry = manifestMap.get(canonical);
  return entry ? withDerivedMembers(entry) : undefined;
}

export function getCanonicalAgentId(agentId: string): string {
  // 1) 命中 alias
  const fromAlias = aliasToCanonical.get(agentId);
  if (fromAlias) return fromAlias;
  // 2) 已是 manifest id（带前缀如 skill:xxx / agent:xxx）
  if (manifestMap.has(agentId)) return agentId;
  // 3) 短 id 自动补 skill: / agent: 前缀
  if (!agentId.includes(':')) {
    if (manifestMap.has(`skill:${agentId}`)) return `skill:${agentId}`;
    if (manifestMap.has(`agent:${agentId}`)) return `agent:${agentId}`;
  }
  return agentId;
}

export function isManifestAgent(agentId: string): boolean {
  const entry = getAgentManifest(agentId);
  return entry?.kind === 'agent';
}

export function isManifestSkill(agentId: string): boolean {
  const entry = getAgentManifest(agentId);
  return entry?.kind === 'skill';
}

/**
 * 列出顶层 Agent（kind=agent），用于 Agent 拓扑视图
 */
export function listTopLevelAgents(): AgentManifestEntry[] {
  return AGENT_MANIFEST.filter(item => item.kind === 'agent').map(withDerivedMembers);
}

/**
 * 列出某 Agent 下辖的 Skill 详情
 */
export function listSkillsOfAgent(agentId: string): AgentManifestEntry[] {
  const canonical = getCanonicalAgentId(agentId);
  const agent = manifestMap.get(canonical);
  if (!agent || agent.kind !== 'agent') return [];
  return getAgentMembersOfAgent(canonical)
    .map(memberId => manifestMap.get(getCanonicalAgentId(memberId)))
    .filter((x): x is AgentManifestEntry => !!x);
}

/**
 * 反向查询：某 Skill 隶属于哪个 Agent
 */
export function getAgentOfSkill(skillId: string): AgentManifestEntry | undefined {
  const canonical = getCanonicalAgentId(skillId);
  for (const item of AGENT_MANIFEST) {
    if (item.kind !== 'agent') continue;
    if (getAgentMembersOfAgent(item.id).some(m => getCanonicalAgentId(m) === canonical)) {
      return { ...item };
    }
  }
  return undefined;
}

export function getOfficialAgentDefinitionsForUsers() {
  return AGENT_MANIFEST
    .filter(item => item.userVisible && item.kind !== 'alias')
    .map(item => ({
      id: item.id,
      name: item.name,
      description: item.description,
      category: item.category
    }));
}

/**
 * 用户默认「AI 任务记录」列表（GET /me/agent-logs 不带筛选）放行的 agentId 集合。
 * 口径 = 真实写日志的业务动作（manifest userListed），与「是否顶层编排器」（userVisible）解耦：
 * goal-agent / teaching-agent 虽是 userVisible=true，但全表 0 行，放行它们只会让默认列表结构性
 * 只剩 path-agent；api-gateway / path-kc-mapping / profile-adaptive-copy 等内部行不在集合内，自然被排除。
 */
export function listUserListedAgentIds(): string[] {
  return AGENT_MANIFEST
    .filter(item => item.userListed && item.kind !== 'alias')
    .map(item => item.id);
}

export function getMonitoringGroupMappings() {
  const groupToIds: Record<string, string[]> = {};

  for (const item of AGENT_MANIFEST) {
    if (!item.monitoringGroup || item.kind === 'alias') {
      continue;
    }

    if (!groupToIds[item.monitoringGroup]) {
      groupToIds[item.monitoringGroup] = [];
    }

    groupToIds[item.monitoringGroup].push(item.id);
    for (const alias of item.aliases || []) {
      groupToIds[item.monitoringGroup].push(alias);
    }
  }

  return groupToIds;
}

export function getAgentRelations() {
  return AGENT_MANIFEST
    .filter(item => item.kind === 'agent')
    .filter(item => getAgentMembersOfAgent(item.id).length > 0)
    .map(item => ({
      agentId: item.id,
      group: item.monitoringGroup,
      members: getAgentMembersOfAgent(item.id)
    }));
}

export function getDefaultAgentModelConfigs() {
  return AGENT_MANIFEST
    .filter(item => item.defaultModelConfig)
    .map(item => ({
      agentId: item.id,
      tier: 'chat',
      temperature: item.defaultModelConfig!.temperature,
      maxTokens: item.defaultModelConfig!.maxTokens
    }));
}

/**
 * 启动校验：违反则抛错（fatal）
 *
 * 规则：
 *   - kind=agent 不允许有 defaultModelConfig
 *   - kind=agent 必须有非空 agentMembers（派生自 skills.yaml parentAgent）
 *   - kind=skill id 必须以 'skill:' 开头
 *   - kind=skill 必须有 defaultModelConfig（否则无法运行）
 *   - kind=skill 引用的 Agent.agentMembers 必须能在 manifest 中找到
 *   - alias 不能与 canonical id 冲突
 */
export function validateManifest(): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const ids = new Set(AGENT_MANIFEST.map(item => item.id));

  for (const item of AGENT_MANIFEST) {
    if (item.kind === 'agent') {
      if (item.defaultModelConfig) {
        errors.push(`[manifest] Agent "${item.id}" 不应有 defaultModelConfig（Agent 是编排器，无 prompt 无 LLM 调用）`);
      }
      const members = getAgentMembersOfAgent(item.id);
      if (members.length === 0) {
        errors.push(`[manifest] Agent "${item.id}" 必须有非空 agentMembers（派生自 skills.yaml parentAgent）`);
      } else {
        for (const memberId of members) {
          const canonical = aliasToCanonical.get(memberId) || memberId;
          if (!ids.has(canonical)) {
            errors.push(`[manifest] Agent "${item.id}" 引用的成员 "${memberId}" 在 manifest 中找不到`);
          }
        }
      }
    } else if (item.kind === 'skill') {
      if (!item.id.startsWith('skill:')) {
        errors.push(`[manifest] Skill "${item.id}" 必须以 "skill:" 开头`);
      }
      if (!item.defaultModelConfig && !item.noPromptFile) {
        errors.push(`[manifest] Skill "${item.id}" 必须有 defaultModelConfig（除非 noPromptFile=true）`);
      }
    }

    for (const alias of item.aliases || []) {
      if (ids.has(alias)) {
        errors.push(`[manifest] alias "${alias}" 与 canonical id 冲突`);
      }
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
