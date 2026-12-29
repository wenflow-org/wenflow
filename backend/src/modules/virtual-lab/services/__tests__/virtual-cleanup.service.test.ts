/**
 * 虚拟学习者级联删除服务单测（R3）：级联清单、真实用户保护、审计留痕。
 */

const mockProfileFindUnique = jest.fn()
const mockSessionFindMany = jest.fn()
const mockSessionDeleteMany = jest.fn()
const mockProfileDelete = jest.fn()
const mockUserDelete = jest.fn()
const mockTransaction = jest.fn()
const mockAuditCreate = jest.fn()
const mockPurgeOwnerMaterials = jest.fn()
const mockDeleteMany = (table: string) => jest.fn()
const mockTeachingSessionFindMany = jest.fn()
const mockLearningPathFindMany = jest.fn()
const mockBackgroundJobFindMany = jest.fn()
const mockBackgroundJobUpdateMany = jest.fn()
const mockOutboxFindMany = jest.fn()

const db: Record<string, { deleteMany: jest.Mock; findMany?: jest.Mock; updateMany?: jest.Mock }> = {}
const tables = [
  'teaching_sessions',
  'learning_paths',
  'goal_conversations',
  'learning_goals',
  'learning_metrics',
  'achievements',
  'content_feedback',
  'projection_access_grants',
  'learner_evidence',
  'learner_projections',
  'memory_traces',
  'prediction_records',
  'misconception_ledger',
  'learning_pmc_checkpoints',
  'concepts',
  'concept_aliases',
  'concept_edges',
  'user_sessions',
  'login_attempts',
  'virtual_quick_learn_runs',
  'goal_scheduling_ledger',
  'domain_event_outbox',
  'domain_event_inbox',
  'agent_call_logs',
  'prompt_call_logs',
  'llm_execution_attempts',
  'answer_exposure_log',
  'judge_call_logs',
  'background_jobs'
]
for (const table of tables) {
  db[table] = { deleteMany: mockDeleteMany(table) }
}
db.teaching_sessions.findMany = mockTeachingSessionFindMany
db.learning_paths.findMany = mockLearningPathFindMany
db.background_jobs.findMany = mockBackgroundJobFindMany
db.background_jobs.updateMany = mockBackgroundJobUpdateMany
db.domain_event_outbox.findMany = mockOutboxFindMany

jest.mock('../../../../services/materials/material-store', () => ({
  __esModule: true,
  purgeOwnerMaterials: (ownerKey: string) => mockPurgeOwnerMaterials(ownerKey),
}))

const mockTelemetryAgentDelete = jest.fn()
const mockTelemetryPromptDelete = jest.fn()
const mockTelemetryAttemptDelete = jest.fn()
let mockTelemetrySplit = false

jest.mock('../../../../config/telemetry-database', () => ({
  __esModule: true,
  isTelemetryDatabaseSplit: () => mockTelemetrySplit,
  default: {
    agent_call_logs: { deleteMany: (...args: unknown[]) => mockTelemetryAgentDelete(...args) },
    prompt_call_logs: { deleteMany: (...args: unknown[]) => mockTelemetryPromptDelete(...args) },
    llm_execution_attempts: { deleteMany: (...args: unknown[]) => mockTelemetryAttemptDelete(...args) },
  },
}))

jest.mock('../../../../config/database', () => ({
  __esModule: true,
  default: {
    virtual_learner_profiles: { findUnique: mockProfileFindUnique, delete: mockProfileDelete },
    virtual_sessions: { findMany: mockSessionFindMany, deleteMany: mockSessionDeleteMany },
    users: { delete: mockUserDelete },
    admin_audit_logs: { create: mockAuditCreate },
    ...Object.fromEntries(Object.entries(db)),
    $transaction: mockTransaction
  }
}))

import { VirtualCleanupService, VirtualCleanupError } from '../virtual-cleanup.service'

const service = new VirtualCleanupService()

function makeTx() {
  return {
    virtual_learner_profiles: { findUnique: mockProfileFindUnique, delete: mockProfileDelete },
    virtual_sessions: { findMany: mockSessionFindMany, deleteMany: mockSessionDeleteMany },
    users: { delete: mockUserDelete },
    admin_audit_logs: { create: mockAuditCreate },
    ...Object.fromEntries(Object.entries(db))
  }
}

describe('VirtualCleanupService.cascadeDeleteProfile', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockProfileFindUnique.mockResolvedValue({
      id: 'profile-1',
      userId: 'user-1',
      users: { id: 'user-1', isVirtualLearner: true, name: 'virtual_a', email: 'virtual_a@test.local' }
    })
    mockSessionFindMany.mockResolvedValue([{ id: 'session-1' }, { id: 'session-2' }])
    mockSessionDeleteMany.mockResolvedValue({ count: 2 })
    mockProfileDelete.mockResolvedValue({ id: 'profile-1' })
    mockUserDelete.mockResolvedValue({ id: 'user-1' })
    mockAuditCreate.mockResolvedValue({ id: 'audit-1' })
    mockPurgeOwnerMaterials.mockReturnValue(0)
    mockTeachingSessionFindMany.mockResolvedValue([{ id: 'ts-1' }])
    mockLearningPathFindMany.mockResolvedValue([{ id: 'path-1' }])
    mockBackgroundJobFindMany.mockResolvedValue([])
    mockBackgroundJobUpdateMany.mockResolvedValue({ count: 0 })
    mockOutboxFindMany.mockResolvedValue([])
    mockTelemetrySplit = false
    mockTelemetryAgentDelete.mockResolvedValue({ count: 0 })
    mockTelemetryPromptDelete.mockResolvedValue({ count: 0 })
    mockTelemetryAttemptDelete.mockResolvedValue({ count: 0 })
    for (const table of tables) {
      db[table].deleteMany.mockResolvedValue({ count: 0 })
    }
    mockTransaction.mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work(makeTx()))
  })

  it('级联删除全部虚拟数据并返回清理清单', async () => {
    db.learner_evidence.deleteMany.mockResolvedValue({ count: 7 })
    db.teaching_sessions.deleteMany.mockResolvedValue({ count: 3 })
    db.learning_paths.deleteMany.mockResolvedValue({ count: 2 })
    db.agent_call_logs.deleteMany.mockResolvedValue({ count: 9 })
    db.prediction_records.deleteMany.mockResolvedValue({ count: 4 })
    db.misconception_ledger.deleteMany.mockResolvedValue({ count: 5 })
    db.answer_exposure_log.deleteMany.mockResolvedValue({ count: 6 })
    db.judge_call_logs.deleteMany.mockResolvedValue({ count: 8 })

    const manifest = await service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1' })

    expect(manifest.virtualSessions).toEqual(['session-1', 'session-2'])
    expect(manifest.teachingSessions).toBe(3)
    expect(manifest.learningPaths).toBe(2)
    expect(manifest.learnerEvidence).toBe(7)
    expect(manifest.agentCallLogs).toBe(9)
    expect(manifest.predictionRecords).toBe(4)
    expect(manifest.misconceptionLedger).toBe(5)
    expect(manifest.answerExposureLog).toBe(6)
    expect(manifest.judgeCallLogs).toBe(8)
    expect(manifest.userId).toBe('user-1')

    expect(mockSessionDeleteMany).toHaveBeenCalledWith({ where: { virtualProfileId: 'profile-1' } })
    expect(db.teaching_sessions.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.learner_evidence.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.learner_projections.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.memory_traces.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.prediction_records.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.misconception_ledger.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.learning_pmc_checkpoints.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.concepts.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.concept_aliases.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.concept_edges.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.user_sessions.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.login_attempts.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.agent_call_logs.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.prompt_call_logs.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.llm_execution_attempts.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.answer_exposure_log.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(db.judge_call_logs.deleteMany).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(mockProfileDelete).toHaveBeenCalledWith({ where: { id: 'profile-1' } })
    expect(mockUserDelete).toHaveBeenCalledWith({ where: { id: 'user-1' } })
  })

  it('D4-01：删除前取消该用户 pending/running 的后台任务（按 payload userId/sessionId/pathId 匹配）', async () => {
    mockBackgroundJobFindMany.mockResolvedValue([
      { id: 'job-user', payloadJson: JSON.stringify({ userId: 'user-1' }) },
      { id: 'job-context-user', payloadJson: JSON.stringify({ context: { userId: 'user-1' } }) },
      { id: 'job-session', payloadJson: JSON.stringify({ sessionId: 'ts-1' }) },
      { id: 'job-teaching-session', payloadJson: JSON.stringify({ teachingSessionId: 'ts-1' }) },
      { id: 'job-path', payloadJson: JSON.stringify({ pathId: 'path-1' }) },
      { id: 'job-other', payloadJson: JSON.stringify({ userId: 'user-2', sessionId: 'ts-other', pathId: 'path-other' }) },
      { id: 'job-bad-json', payloadJson: '{bad' },
    ])
    mockBackgroundJobUpdateMany.mockResolvedValue({ count: 5 })

    const manifest = await service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1' })

    expect(mockTeachingSessionFindMany).toHaveBeenCalledWith({ where: { userId: 'user-1' }, select: { id: true } })
    expect(mockLearningPathFindMany).toHaveBeenCalledWith({ where: { userId: 'user-1' }, select: { id: true } })
    expect(mockBackgroundJobFindMany).toHaveBeenCalledWith({
      where: { status: { in: ['pending', 'running'] } },
      select: { id: true, payloadJson: true },
    })
    expect(mockBackgroundJobUpdateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['job-user', 'job-context-user', 'job-session', 'job-teaching-session', 'job-path'] },
        status: { in: ['pending', 'running'] },
      },
      data: expect.objectContaining({
        status: 'cancelled',
        lockedUntil: null,
        lockOwner: null,
        lastError: 'USER_DELETED',
        finishedAt: expect.any(Date),
      }),
    })
    expect(manifest.backgroundJobsCancelled).toBe(5)
    // 取消必须先于删除 outbox / 教学会话，缩小在途窗口
    expect(mockBackgroundJobUpdateMany.mock.invocationCallOrder[0])
      .toBeLessThan(db.domain_event_outbox.deleteMany.mock.invocationCallOrder[0])
    expect(mockBackgroundJobUpdateMany.mock.invocationCallOrder[0])
      .toBeLessThan(db.teaching_sessions.deleteMany.mock.invocationCallOrder[0])
  })

  it('D4-01：无匹配后台任务时不更新 background_jobs，清单计数为 0', async () => {
    mockBackgroundJobFindMany.mockResolvedValue([
      { id: 'job-other', payloadJson: JSON.stringify({ userId: 'user-2' }) },
    ])

    const manifest = await service.cascadeDeleteProfile('profile-1')

    expect(mockBackgroundJobUpdateMany).not.toHaveBeenCalled()
    expect(manifest.backgroundJobsCancelled).toBe(0)
  })

  it('D6-04：删除 outbox 前先按该用户 outbox 的 eventId 清 inbox 回执，并计入清单/审计', async () => {
    mockOutboxFindMany.mockResolvedValue([{ id: 'evt-1' }, { id: 'evt-2' }])
    db.domain_event_inbox.deleteMany.mockResolvedValue({ count: 3 })
    db.domain_event_outbox.deleteMany.mockResolvedValue({ count: 2 })

    const manifest = await service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1' })

    expect(mockOutboxFindMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      select: { id: true },
    })
    expect(db.domain_event_inbox.deleteMany).toHaveBeenCalledWith({
      where: { eventId: { in: ['evt-1', 'evt-2'] } },
    })
    // 先删 inbox 回执，再删 outbox：否则回执永远匹配不到
    expect(db.domain_event_inbox.deleteMany.mock.invocationCallOrder[0])
      .toBeLessThan(db.domain_event_outbox.deleteMany.mock.invocationCallOrder[0])
    expect(manifest.domainEventInbox).toBe(3)
    expect(manifest.domainEventOutbox).toBe(2)

    const after = JSON.parse((mockAuditCreate.mock.calls[0][0] as { data: { afterJson: string } }).data.afterJson)
    expect(after.deletedDomainEventInbox).toBe(3)
  })

  it('D6-04：该用户没有 outbox 行时不触碰 inbox 回执', async () => {
    mockOutboxFindMany.mockResolvedValue([])

    const manifest = await service.cascadeDeleteProfile('profile-1')

    expect(db.domain_event_inbox.deleteMany).not.toHaveBeenCalled()
    expect(manifest.domainEventInbox).toBe(0)
  })

  it('分库部署（TELEMETRY_DATABASE_URL 已配置）时改用 telemetryPrisma 清理遥测表', async () => {
    mockTelemetrySplit = true
    mockTelemetryAgentDelete.mockResolvedValue({ count: 11 })
    mockTelemetryPromptDelete.mockResolvedValue({ count: 12 })
    mockTelemetryAttemptDelete.mockResolvedValue({ count: 13 })

    const manifest = await service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1' })

    expect(db.agent_call_logs.deleteMany).not.toHaveBeenCalled()
    expect(db.prompt_call_logs.deleteMany).not.toHaveBeenCalled()
    expect(db.llm_execution_attempts.deleteMany).not.toHaveBeenCalled()
    expect(mockTelemetryAgentDelete).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(mockTelemetryPromptDelete).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(mockTelemetryAttemptDelete).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(manifest.agentCallLogs).toBe(11)
    expect(manifest.promptCallLogs).toBe(12)
    expect(manifest.llmExecutionAttempts).toBe(13)
  })

  it('写 admin_audit_logs 级联审计（before=清理范围，after=删除清单）', async () => {
    db.learner_evidence.deleteMany.mockResolvedValue({ count: 7 })
    db.teaching_sessions.deleteMany.mockResolvedValue({ count: 3 })
    db.prediction_records.deleteMany.mockResolvedValue({ count: 4 })
    db.misconception_ledger.deleteMany.mockResolvedValue({ count: 5 })
    db.answer_exposure_log.deleteMany.mockResolvedValue({ count: 6 })
    db.judge_call_logs.deleteMany.mockResolvedValue({ count: 8 })

    await service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1', adminName: 'admin@x' })

    expect(mockAuditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      adminId: 'admin-1',
      adminName: 'admin@x',
      action: 'virtual-cascade-delete',
      targetType: 'virtual-learner',
      targetId: 'profile-1',
      method: 'DELETE',
      success: true
    }) })
    const auditCall = (mockAuditCreate.mock.calls[0][0] as { data: { afterJson: string; beforeJson: string } }).data
    const after = JSON.parse(auditCall.afterJson)
    expect(after.deletedTeachingSessions).toBe(3)
    expect(after.deletedEvidence).toBe(7)
    expect(after.deletedPredictionRecords).toBe(4)
    expect(after.deletedMisconceptions).toBe(5)
    expect(after.deletedAnswerExposureLogs).toBe(6)
    expect(after.deletedJudgeCallLogs).toBe(8)
    expect(after.deletedSessions).toEqual(['session-1', 'session-2'])
    expect(JSON.parse(auditCall.beforeJson)).toEqual({
      profileId: 'profile-1',
      userId: 'user-1',
      hasAccount: true,
      userName: 'virtual_a',
      userEmail: 'virtual_a@test.local'
    })
  })

  it('拒绝删除非虚拟学习者（真实用户保护）', async () => {
    mockProfileFindUnique.mockResolvedValue({
      id: 'profile-1',
      userId: 'user-1',
      users: { id: 'user-1', isVirtualLearner: false, name: 'alice', email: 'alice@x.com' }
    })

    await expect(service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1' }))
      .rejects.toThrow(VirtualCleanupError)
    await expect(service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1' }))
      .rejects.toMatchObject({ code: 'VIRTUAL_PROFILE_REAL_USER_PROTECTED', statusCode: 409 })

    expect(mockTransaction).not.toHaveBeenCalled()
    expect(mockUserDelete).not.toHaveBeenCalled()
    expect(mockAuditCreate).not.toHaveBeenCalled()
  })

  it('profile 不存在时抛 404 且不执行任何删除', async () => {
    mockProfileFindUnique.mockResolvedValue(null)

    await expect(service.cascadeDeleteProfile('nope')).rejects.toMatchObject({
      code: 'VIRTUAL_PROFILE_NOT_FOUND',
      statusCode: 404
    })
    expect(mockTransaction).not.toHaveBeenCalled()
    expect(mockAuditCreate).not.toHaveBeenCalled()
  })

  it('事务抛错时整个级联回滚且不写审计', async () => {
    mockTransaction.mockImplementation(async () => {
      throw new Error('database is locked')
    })

    await expect(service.cascadeDeleteProfile('profile-1')).rejects.toThrow('database is locked')
    expect(mockAuditCreate).not.toHaveBeenCalled()
    expect(mockUserDelete).not.toHaveBeenCalled()
  })

  /* 2026-10-29 卡库不是账号：模板卡是纯档案（userId=null），删除时只删档案 + 卡归属键资料目录 */
  it('无账号纯档案卡：删档案 + 清理卡归属键资料目录，不删 users、不触发真实用户保护', async () => {
    mockProfileFindUnique.mockResolvedValue({ id: 'profile-1', userId: null, users: null })
    mockPurgeOwnerMaterials.mockReturnValue(3)

    const manifest = await service.cascadeDeleteProfile('profile-1', { adminId: 'admin-1' })

    expect(manifest.userId).toBeNull()
    expect(manifest.accountDeleted).toBe(false)
    expect(manifest.materialsDeleted).toBe(3)
    expect(mockProfileDelete).toHaveBeenCalledWith({ where: { id: 'profile-1' } })
    expect(mockUserDelete).not.toHaveBeenCalled()
    expect(mockPurgeOwnerMaterials).toHaveBeenCalledWith('card-profile-1')
    // 无 userId 时不做任何 userId 维度的清库（避免 where userId:null 误伤）
    expect(db.teaching_sessions.deleteMany).not.toHaveBeenCalled()
    expect(db.learning_paths.deleteMany).not.toHaveBeenCalled()
    expect(mockBackgroundJobFindMany).not.toHaveBeenCalled()
    expect(mockBackgroundJobUpdateMany).not.toHaveBeenCalled()
    expect(mockSessionDeleteMany).toHaveBeenCalledWith({ where: { virtualProfileId: 'profile-1' } })
    expect(mockAuditCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      action: 'virtual-cascade-delete',
      targetId: 'profile-1',
      success: true
    }) })
    const after = JSON.parse((mockAuditCreate.mock.calls[0][0] as { data: { afterJson: string } }).data.afterJson)
    expect(after.deletedMaterials).toBe(3)
    expect(after.accountDeleted).toBe(false)
  })
})
