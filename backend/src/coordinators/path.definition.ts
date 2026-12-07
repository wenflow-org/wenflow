export const pathAgentRuntimeDefinition = {
  id: 'path-agent',
  displayName: 'Path Generation Agent',
  description: 'Goal 交付 -> Path Agent -> Stage Designer 的直连主链编排（已去除独立归一化层，由 path-planning 直接消费）。',
  category: 'agent',
  steps: [
    {
      step: 1,
      agentId: 'skill:path-planning',
      kind: 'skill',
      role: 'cognitive-core-and-milestones'
    },
    {
      step: 2,
      agentId: 'skill:path-task-design',
      kind: 'skill',
      role: 'stage-task-expansion',
      loopOver: 'milestones'
    },
  ],
  variableGraph: {
    goalConversation: ['goalFinalPayload'],
    pathAgent: ['cognitiveCore', 'milestones', 'normalizedInput', 'planningHints'],
    stageDesigner: ['subtasks'],
  },
  source: 'code',
  managedByCode: true,
};
