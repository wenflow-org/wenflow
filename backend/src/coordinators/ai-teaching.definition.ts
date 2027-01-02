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
      variableNode: 'contextBuilder',
      /* 这一步是代码服务，但**不是零模型调用**（2026-12-10 用户：「代码服务」不能读成纯代码）：
         buildTeachingScenarioContext 内部 executeSkill(learningPredictorDefinition) 发起一次
         学习表现预测（TeachingContextBuilder.ts:675，deferPrediction 并行，失败不阻断装配）。
         声明出来，卡上才能标「内部 LLM → 学习表现预测」。 */
      callsSkills: ['skill:profile-learning-predict'],
      /* 运行时对象的流向（2026-12-10 用户：图上「装配课堂上下文」看起来是个孤岛，
         好像教学入口把上下文直接给了回合）。它不是路由链的一环——DB 直读装配，
         产物是一个对象，被两处**直接传入**：
           · teaching-session-lifecycle.ts:309 装配 → :482 generateOpening(context)（开场）
           · teaching-turn-engine.ts:260 装配 → 同一函数内交给教学回合
         这里显式声明「这个对象喂给谁」，画布据此画虚线对象边（与字段路由边分线型）。 */
      feeds: ['skill:teaching-opening', 'skill:teaching-turn'],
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
      agentId: 'TeachingPrecheckService',
      kind: 'service',
      displayName: '前置意图判决',
      phase: 'loop',
      timing: 'T0-sync',
      impl: 'services/ai-teaching/teaching-precheck.service.ts + turn-move.ts',
      role: 'turn-precheck',
      summary: '回合前轻量决策模型零正则判决意图（困惑/求助/情绪/要例子/套话复述）并经唯一仲裁器 turn-move 产出本轮主指令',
      variableNode: 'turnPrecheck',
      feeds: ['skill:teaching-turn'],
      infraModels: ['Decision (SystemOne)'],
    },
    {
      step: 4,
      agentId: 'skill:teaching-turn',
      kind: 'skill',
      phase: 'loop',
      timing: 'T1-stream',
      role: 'teaching-turn-generation',
      loopOver: 'messages'
    },
    {
      step: 5,
      agentId: 'skill:teaching-peer-reinforcement',
      kind: 'skill',
      phase: 'loop',
      timing: 'T2-async',
      role: 'teaching-peer-reinforcement',
      condition: 'when control.shouldTriggerPeer = true'
    },
    {
      step: 6,
      agentId: 'skill:teaching-board-design',
      kind: 'skill',
      phase: 'loop',
      timing: 'T2-async',
      role: 'visual-canvas-board',
      condition: 'when board needs creation or refresh (deferred on orient in V2)'
    },
    {
      step: 7,
      agentId: 'skill:teaching-observer',
      kind: 'skill',
      phase: 'loop',
      timing: 'T2-async',
      role: 'turn-independent-judge',
      condition: 'after turn commit when TEACHING_OBSERVER_MODE != off'
    },
    {
      step: 8,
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
      step: 9,
      agentId: 'skill:teaching-exit-ticket',
      kind: 'skill',
      phase: 'loop',
      role: 'exit-ticket-generation',
      // 不挂 variableNode：aux 卡已有一句产物去向说明（AUX_PRODUCT_NOTE），
      // 再列一遍 `exitTicket` 就是同一件事写两行。
      condition: 'when completion is ready and the end-of-lesson exit ticket has not passed'
    },
    {
      step: 10,
      agentId: 'skill:teaching-wrapup',
      kind: 'skill',
      phase: 'close',
      role: 'teaching-wrapup',
      condition: 'when session ends'
    },
    {
      step: 11,
      agentId: 'ReplanAdvisoryService',
      kind: 'service',
      displayName: '生成重规划建议',
      phase: 'close',
      impl: 'services/ai-teaching/ReplanAdvisoryService.ts build + ReplanAttributionService.ts attribute（teaching-session-end.ts:649/675/706）',
      role: 'replan-advisory',
      summary: '课后生成重规划建议（保持、补强、放慢、重排、加速），只记录不执行',
      condition: 'after wrapup and learner projection refresh',
      variableNode: 'replanAdvisory',
      /* 同一步里另有一次 LLM 归因（不是 build 内部）：阈值建议成立时才调，
         90s 硬超时、失败降级为阈值版——所以它不会拖垮收束。 */
      callsSkills: ['skill:teaching-replan-attribution']
    },
  ],
  variableGraph: {
    contextBuilder: ['scenario', 'scenario.cognitiveFrame', 'learner', 'knowledge', 'controls'],
    turnPrecheck: ['precheck', 'turnDirective', 'widgetOpportunity'],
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
