import { RuntimeDefinitionRecord } from '../../composers/definitions/types';

export const teachingTurnRuntimeDefinition: RuntimeDefinitionRecord = {
  id: 'skill:teaching-turn',
  displayName: '教学回合',
  description: '根据任务、路径、学习者状态和当前对话，生成单轮教学回复与结构化教学状态。',
  category: 'skill',
  inputSchema: {
    type: 'object',
    properties: {
      messages: { type: 'array' },
      scenario: { type: 'object' },
      learner: { type: 'object' },
      knowledge: { type: 'object' },
      controls: { type: 'object' },
    },
    required: ['messages', 'scenario', 'knowledge'],
  },
  outputSchema: {
    type: 'object',
    properties: {
      // 2026-12-07 因果重排：先诊断/控制，最后才写 reply——
      // 让 emotionalState/checkpoint/awaitingLearnerResponse 等信号能真正约束本轮回复，
      // 而不是先写回复再补理由（teaching-turn 非 token 级流式，reply 置底不增加首字延迟）。
      analysis: { type: 'object' },
      knowledge: { type: 'object' },
      pedagogy: { type: 'object' },
      control: { type: 'object' },
      visualIntent: { type: 'object' },
      reply: { type: 'string' },
    },
    required: ['analysis', 'knowledge', 'pedagogy', 'control', 'reply'],
  },
  variableBindings: {
    consumes: [
      'messages[]',
      'scenario.taskTitle',
      'scenario.taskDescription',
      'scenario.taskType',
      'scenario.taskProfile.knowledgeType',
      'scenario.taskProfile.cognitiveLevel',
      'scenario.taskProfile.linkedConceptName',
      'scenario.cognitiveFrame.currentCoreConcept',
      'scenario.cognitiveFrame.targetRelation',
      'scenario.cognitiveFrame.prerequisiteConcepts',
      'scenario.taskKnowledgeScope.primaryConcepts',
      'scenario.taskKnowledgeScope.supportingConcepts',
      'scenario.currentTaskContext.description',
      'scenario.currentTaskContext.acceptanceCriteria',
      'scenario.teachingStrategyGuidance',
      'scenario.currentMilestoneTitle',
      'scenario.currentStageNumber',
      'knowledge.points[]',
      'controls.mode',
    ],
    produces: [
      'reply',
      'analysis.cognitiveLevel',
      'analysis.understanding',
      'analysis.confusionPoints',
      'analysis.engagement',
      'analysis.loadBand',
      'analysis.loadIndex',
      'analysis.loadBasis',
      'knowledge.currentPoint',
      'knowledge.points[]',
      'pedagogy.strategies[]',
      'control.isCompletionCandidate',
      'control.shouldTriggerPeer',
      'control.awaitingLearnerResponse',
    ],
  },
  capabilities: [
    'teaching-turn-generation',
    'cognitive-analysis',
    'knowledge-state-suggestion',
    'teaching-strategy-selection',
  ],
  defaultMaxTokens: 64000,
  // 与 prompts/core/teaching-turn.yaml params.temperature 对齐（参数一致性：core 为真源）
  defaultTemperature: 0.45,
  source: 'code',
  managedByCode: true,
};
