export const simulationAgentRuntimeDefinition = {
  id: 'simulation-agent',
  displayName: 'Virtual Learner Simulation Agent',
  description: '正式黑盒链路为 Virtual Learner -> Goal Conversation -> Path Result -> AI Teaching；Path Review 仅用于 legacy assisted 调试。persona/scenario 设计为前置配置阶段（routes/admin/virtual-learners.ts），不在主链 steps 内；referee/auditor 已独立出仿真系统（2026-09-27 拍板）：评估走 routes/admin/session-audits.ts 独立面（POST /api/admin/session-audits/sessions/:id/evaluations，仅 mode=blackbox-api 实验会话），仿真核不调用、assisted autopilot 不自动执行。',
  category: 'agent',
  /**
   * `phase`（2026-12-09）：仿真链是「虚拟学习者陪跑一遍真实链路」，所以按被跑的那一段命名，
   * 而不是按 sim 动作命名——运营读这张图时要对得上 01/02/03 三张主链图：
   *   澄清 claim → 规划 plan → 教学 teach → 评测与沉淀 grade
   * 9 步一字排开约 4100px（适配宽度只能到 32%），折成 4 行后最宽 3 格。
   */
  steps: [
    { step: 1, agentId: 'skill:simulation-goal-dialogue', phase: 'claim', role: 'goal-stage-learner-turn-simulation', loopOver: 'goal-rounds' },
    { step: 2, agentId: 'skill:goal-conversation', phase: 'claim', role: 'goal-clarification-and-convergence', loopOver: 'goal-rounds' },
    { step: 3, agentId: 'path-agent', phase: 'plan', role: 'teaching-path-generation', condition: 'when goal stage converges' },
    { step: 4, agentId: 'skill:simulation-path-evaluate', phase: 'plan', role: 'legacy-assisted-path-review', condition: 'legacy assisted mode only' },
    { step: 5, agentId: 'skill:simulation-learn-turn', phase: 'teach', role: 'teaching-stage-learner-turn-simulation', condition: 'when teaching phase starts', loopOver: 'teaching-turns' },
    { step: 6, agentId: 'teaching-agent', phase: 'teach', role: 'teaching-session-execution', condition: 'when teaching phase starts', loopOver: 'teaching-turns' },
    { step: 7, agentId: 'skill:simulation-referee', phase: 'grade', role: 'platform-quality-referee', condition: 'external: /api/admin/session-audits（裁判独立面，blackbox-api sessions only）' },
    { step: 8, agentId: 'skill:simulation-actor-audit', phase: 'grade', role: 'synthetic-learner-fidelity-audit', condition: 'external: /api/admin/session-audits（裁判独立面，blackbox-api sessions only）' },
    { step: 9, agentId: 'skill:simulation-memory-curate', phase: 'grade', role: 'after-lesson-memory-curation', condition: 'after a lesson/task completes in any chain' },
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
