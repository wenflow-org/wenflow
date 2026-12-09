/**
 * 教学阶段编排定义。
 *
 * `phase`（2026-12-09 新增）声明这一步落在哪个**业务相位**里：
 *   build 装配 → open 开场 → loop 回合循环 → close 收尾。
 * 它不是执行顺序的另一种写法，而是「这一步什么时候会跑」的唯一声明：
 *   · open / close 一个会话只跑一次；
 *   · loop 里的每一步都由「学生又说了一句」驱动重新进入（`loopOver: messages`）；
 *   · build 每回合前置，装配完才进 loop。
 * 没有这层声明，管理端只能把 8 张卡平铺成一条链，读起来像「一步接一步跑一遍」，
 * 而真实的 `AITeachingCoordinator` 是一个 `LearnStage` 状态机（见
 * services/ai-teaching/teaching-classroom-flow.ts:31）。相位声明是「业务流程」的展示源。
 *
 * `variableNode` 指向本定义 `variableGraph` 的键：这一步**产出的运行时对象**
 * （不是路由字段，代码直接消费）。管理端据此把「0 输入 0 产出」的服务卡填上真实产物，
 * 而不是靠前端写死一张映射表。
 */
export const AITeachingCoordinatorRuntimeDefinition = {
  id: 'teaching-agent',
  displayName: 'AI Teaching Agent',
  description: 'Task -> Context Build -> Opening -> Teaching Turn -> Peer/Checkpoint -> Wrapup/Advisory 的教学主链（真实执行体：services/ai-teaching/AITeachingCoordinator.ts LearnStage 状态机）。',
  category: 'agent',
  steps: [
    {
      step: 1,
      agentId: 'TeachingContextBuilder',
      kind: 'service',
      displayName: '装配课堂上下文',
      phase: 'build',
      impl: 'services/ai-teaching/TeachingContextBuilder.ts buildTeachingScenarioContext',
      role: 'teaching-context-build',
      summary: '装配教学上下文：学习者快照、当前任务、画像信号与控制项',
      variableNode: 'contextBuilder'
    },
    {
      step: 2,
      agentId: 'skill:teaching-opening',
      kind: 'skill',
      phase: 'open',
      role: 'opening-generation',
      condition: 'on session start'
    },
    {
      step: 3,
      agentId: 'skill:teaching-turn',
      kind: 'skill',
      phase: 'loop',
      role: 'teaching-turn-generation',
      loopOver: 'messages'
    },
    {
      step: 4,
      agentId: 'skill:teaching-peer-reinforcement',
      kind: 'skill',
      phase: 'loop',
      role: 'teaching-peer-reinforcement',
      condition: 'when control.shouldTriggerPeer = true'
    },
    {
      step: 5,
      agentId: 'AITeachingCoordinator.submitCheckpoint',
      kind: 'service',
      displayName: '提交检查点',
      phase: 'loop',
      impl: 'services/ai-teaching/AITeachingCoordinator.ts submitCheckpoint（teaching-turn 可选输出 control.checkpoint 产生 pendingCheckpoint）',
      role: 'checkpoint-decision',
      summary: '学生作答后裁决本轮检查点，结果重进下个教学回合',
      condition: 'when a pending checkpoint is returned',
      variableNode: 'checkpointEngine'
    },
    {
      step: 6,
      agentId: 'skill:teaching-exit-ticket',
      kind: 'skill',
      phase: 'loop',
      role: 'exit-ticket-generation',
      // 不挂 variableNode：aux 卡已有一句产物去向说明（AUX_PRODUCT_NOTE），
      // 再列一遍 `exitTicket` 就是同一件事写两行。
      condition: 'when completion is ready and the end-of-lesson exit ticket has not passed'
    },
    {
      step: 7,
      agentId: 'skill:teaching-wrapup',
      kind: 'skill',
      phase: 'close',
      role: 'teaching-wrapup',
      condition: 'when session ends'
    },
    {
      step: 8,
      agentId: 'ReplanAdvisoryService',
      kind: 'service',
      displayName: '生成重规划建议',
      phase: 'close',
      impl: 'services/ai-teaching/ReplanAdvisoryService.ts build（endSession 流内调用）',
      role: 'replan-advisory',
      summary: '课后生成重规划建议（保持、补强、放慢、重排、加速），只记录不执行',
      condition: 'after wrapup and learner projection refresh',
      variableNode: 'replanAdvisory'
    },
  ],
  variableGraph: {
    contextBuilder: ['scenario', 'scenario.cognitiveFrame', 'learner', 'knowledge', 'controls'],
    teachingTurn: ['reply', 'analysis', 'knowledge.points', 'pedagogy.strategies', 'control'],
    peerAgent: ['peer.message', 'peer.followUpQuestions'],
    checkpointEngine: ['pendingCheckpoint'],
    exitTicket: ['exitTicket'],
    sessionWrapup: ['wrapup', 'evaluation'],
    replanAdvisory: ['advisory'],
  },
  source: 'code',
  managedByCode: true,
};
