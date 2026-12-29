/**
 * 学习状态编排定义。
 *
 * `collapseGroup`（2026-12-10）把连续几步声明成「一个紧凑中间态节点」：这三步都是确定性
 * 代码服务（投影证据 → 清缓存 → 重算快照），在画布上各占一张 300px 卡会把主链拉成 4 张卡、
 * 缩到 46%；折成一个胶囊后主链只剩「事件处理 + 课后增强」两段。**只影响展示**——
 * 执行序、impl 指针、每一步的 summary 都保留，胶囊展开可见。
 */
export const learnerAgentRuntimeDefinition = {
  id: 'profile-agent',
  displayName: 'Learner State Agent',
    description: 'Goal/lesson 事件 -> 证据投影 -> 清画像缓存（含快照缓存失效） -> 快照重算 ->（仅 lesson:completed）登记课后知识增强事件 的学习者主链编排（真实执行体：outbox 消费者在 bootstrap/schedulers.ts:162 注册，序列见 events/learner-event-consumer.ts:48-130；课后增强不在本链上 await，由独立泳道 bootstrap/schedulers.ts:164-165 消费）。',
  category: 'agent',
  steps: [
    {
      step: 1,
      agentId: 'LearnerEvidenceProjector',
      collapseGroup: 'learner-event-chain',
      collapseLabel: '事件投影与快照刷新',
      /* 代码服务在 Agent 名册里查不到，卡题会退回机器 id（同一串在标题和副标题复读两遍，
         长类名还会把卡头挤成三行）；与 03 的处理一致，在这里给中文业务名。 */
      displayName: '投影学习者证据',
      kind: 'service',
      impl: 'services/learner/LearnerEvidenceProjector.ts handle（事件 → 学习者证据投影；events/learner-event-consumer.ts:66）',
      role: 'learner-evidence-projection',
      summary: '把领域事件投影成学习者证据，重复事件按收件箱去重',
      condition: 'when learner profile related events arrive'
    },
    {
      step: 2,
      agentId: 'LearnerProfileService',
      collapseGroup: 'learner-event-chain',
      /* 代码服务在 Agent 名册里查不到，卡题会退回机器 id（同一串在标题和副标题复读两遍，
         长类名还会把卡头挤成三行）；与 03 的处理一致，在这里给中文业务名。 */
      displayName: '清画像与快照缓存',
      kind: 'service',
      impl: 'services/learner/LearnerProfileService.ts clear + services/learner/LearnerSnapshotRefreshService.ts invalidate（清画像缓存并同源失效快照缓存，读路径超 TTL 自愈重建；events/learner-event-consumer.ts:78-80）',
      role: 'learner-profile-cache-clear',
      summary: '清画像缓存，并让快照缓存同时失效',
      condition: 'after learner evidence is projected'
    },
    {
      step: 3,
      agentId: 'LearnerSnapshotRefreshService',
      collapseGroup: 'learner-event-chain',
      /* 代码服务在 Agent 名册里查不到，卡题会退回机器 id（同一串在标题和副标题复读两遍，
         长类名还会把卡头挤成三行）；与 03 的处理一致，在这里给中文业务名。 */
      displayName: '重算学习者快照',
      kind: 'service',
      impl: 'services/learner/LearnerSnapshotRefreshService.ts refresh（events/learner-event-consumer.ts:102-110；教学 task:completed 与 goal:understanding:updated 不刷新）',
      role: 'learner-snapshot-refresh',
      summary: '重算学习者快照：掌握度、动态状态与教学提示',
      condition: 'after profile cache is invalidated (skipped for teaching task:completed / goal:understanding:updated)'
    },
    {
      step: 4,
      agentId: 'skill:profile-lesson-enrich',
      kind: 'skill',
      impl: 'events/lesson-enrichment-event.ts enqueueLessonEnrichmentEvent（events/learner-event-consumer.ts:123；仅 lesson:completed，登记独立事件后由泳道 services/learner/LessonKnowledgeEnrichmentConsumer.ts 消费，快路径不 await LLM）',
      role: 'lesson-knowledge-enrichment',
      condition: 'when lesson ends (enqueued asynchronously; the fast path does not await the LLM)'
    },
  ],
  variableGraph: {
    learnerProfile: ['narrativeInsights', 'curriculumControls', 'learning'],
    learnerBackground: ['globalBackground.conceptLedger', 'globalBackground.recurringConfusions', 'globalBackground.transferSignals'],
    learnerProjection: ['dynamicState', 'learningControlState', 'replanSignal'],
  },
  source: 'code',
  managedByCode: true,
}
