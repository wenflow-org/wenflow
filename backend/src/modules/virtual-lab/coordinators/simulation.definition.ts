export const simulationAgentRuntimeDefinition = {
  id: 'simulation-agent',
  displayName: 'Virtual Learner Simulation Agent',
  description: '正式黑盒链路为 Virtual Learner -> Goal Conversation -> Path Result -> AI Teaching；Path Review 仅用于 legacy assisted 调试。persona/scenario 设计为前置配置阶段（modules/virtual-lab/routes/virtual-learners.ts），不在主链 steps 内；referee/auditor 已独立出仿真系统（2026-09-27 拍板）：评估走 routes/admin/session-audits.ts 独立面（POST /api/admin/session-audits/sessions/:id/evaluations，仅 mode=blackbox-api 实验会话），仿真核不调用、assisted autopilot 不自动执行。',
  category: 'agent',
  /**
   * `phase`（2026-12-09）：仿真链是「虚拟学习者陪跑一遍真实链路」，所以按被跑的那一段命名，
   * 而不是按 sim 动作命名——运营读这张图时要对得上 01/02/03 三张主链图：
   *   澄清 claim → 规划 plan → 教学 teach → 评测与沉淀 grade
   * 10 步一字排开约 4100px（适配宽度只能到 32%），折成相位列后每列 2–3 张。
   *
   * epistemic-grounding（2026-12-10 用户走查）：它此前不在 steps 里，图上只能靠「旁路」
   * 勾选才看得到，而 learn-turn 的入参里明明白白写着 `epistemicGrounding`——两个 Skill 是
   * 物理两阶段硬串联（simulation.learn-phase.ts:666 先判决「这一步能不能做对」，再交给
   * 模拟器出回复）。补进 teach 相位、排在 learn-turn 之前，连线才有落点。
   */
  steps: [
    { step: 1, agentId: 'skill:simulation-goal-dialogue', phase: 'claim', role: 'goal-stage-learner-turn-simulation', loopOver: 'goal-rounds' },
    { step: 2, agentId: 'skill:goal-conversation', phase: 'claim', role: 'goal-clarification-and-convergence', loopOver: 'goal-rounds' },
    { step: 3, agentId: 'path-agent', phase: 'plan', role: 'teaching-path-generation', condition: 'when goal stage converges' },
    { step: 4, agentId: 'skill:simulation-path-evaluate', phase: 'plan', role: 'legacy-assisted-path-review', condition: 'legacy assisted mode only' },
    { step: 5, agentId: 'skill:simulation-epistemic-grounding', phase: 'teach', role: 'epistemic-correctness-grounding', condition: 'before every simulated learner turn', loopOver: 'teaching-turns' },
    { step: 6, agentId: 'skill:simulation-learn-turn', phase: 'teach', role: 'teaching-stage-learner-turn-simulation', condition: 'when teaching phase starts', loopOver: 'teaching-turns' },
    { step: 7, agentId: 'teaching-agent', phase: 'teach', role: 'teaching-session-execution', condition: 'when teaching phase starts', loopOver: 'teaching-turns' },
    { step: 8, agentId: 'skill:simulation-referee', phase: 'grade', role: 'platform-quality-referee', condition: 'external: /api/admin/session-audits（裁判独立面，blackbox-api sessions only）' },
    { step: 9, agentId: 'skill:simulation-actor-audit', phase: 'grade', role: 'synthetic-learner-fidelity-audit', condition: 'external: /api/admin/session-audits（裁判独立面，blackbox-api sessions only）' },
    { step: 10, agentId: 'skill:simulation-memory-curate', phase: 'grade', role: 'after-lesson-memory-curation', condition: 'after a lesson/task completes in any chain' },
  ],
  variableGraph: {
    virtualLearnerSimulation: ['persona', 'story', 'learnerState', 'knowledgeState', 'reaction'],
    goalConversation: ['goalConversationId', 'goalStage', 'goalReady', 'collectedData'],
    pathGeneration: ['learningPathId', 'pathSummary', 'milestones'],
    legacyAssistedPathReview: ['review.decision', 'review.reasons', 'review.biggestConcern'],
    aiTeaching: ['teachingSessionId', 'learningProgress', 'teachingLogs'],
    platformRefereeEvaluation: ['verdict', 'scores', 'findings', 'recommendations', 'evidence'],
    actorFidelityAudit: ['verdict', 'scores', 'findings', 'recommendations', 'evidence'],
    afterLessonMemoryCuration: ['masteredConcepts', 'struggleConcepts', 'selfCalibration', 'memoryDelta'],
  },
  source: 'code',
  managedByCode: true,
};
