// 运维脚本测试：只测纯函数 parsePurgeArgs；mock prisma 避免实例化真实客户端
jest.mock('../../../src/config/database', () => ({
  __esModule: true,
  default: { $disconnect: jest.fn() }
}))
jest.mock('../../../src/config/telemetry-database', () => ({
  __esModule: true,
  default: {},
  isTelemetryDatabaseSplit: () => false,
  disconnectTelemetryDatabase: jest.fn()
}))

import { parsePurgeArgs, purgeSoftDeletedUsers } from '../purge-soft-deleted-users';

describe('parsePurgeArgs（purge-soft-deleted-users）', () => {
  it('默认：全部软删用户、dry-run（安全默认）', () => {
    const args = parsePurgeArgs([]);
    expect(args).toEqual({ before: undefined, ids: [], dryRun: true });
  });

  it('--dry-run 置位', () => {
    expect(parsePurgeArgs(['--dry-run']).dryRun).toBe(true);
  });

  it('--apply 才实际删除', () => {
    expect(parsePurgeArgs(['--apply']).dryRun).toBe(false);
  });

  it('--before 解析为 Date', () => {
    const args = parsePurgeArgs(['--before=2026-01-01T00:00:00Z']);
    expect(args.before?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('--ids 逗号分隔并去空白', () => {
    const args = parsePurgeArgs(['--ids=u1, u2 ,u3']);
    expect(args.ids).toEqual(['u1', 'u2', 'u3']);
  });

  it('--ids= 空值解析为空数组', () => {
    expect(parsePurgeArgs(['--ids=']).ids).toEqual([]);
  });

  it('非法 --before 抛错', () => {
    expect(() => parsePurgeArgs(['--before=not-a-date'])).toThrow('不是合法日期');
  });

  it('未知参数抛错', () => {
    expect(() => parsePurgeArgs(['--oops'])).toThrow('未知参数');
  });
});

describe('purgeSoftDeletedUsers（无 FK 表删除覆盖）', () => {
  const fkLessTables = [
    'memory_traces',
    'learner_evidence',
    'learner_projections',
    'virtual_quick_learn_runs',
    'goal_scheduling_ledger',
    'agent_call_logs',
    'prompt_call_logs',
    'llm_execution_attempts',
    'domain_event_outbox',
    'prediction_records',
    'misconception_ledger',
    'learning_pmc_checkpoints',
    'concept_edges',
    'concept_aliases',
    'concepts',
    'user_sessions',
    'login_attempts',
    'answer_exposure_log',
    'judge_call_logs'
  ];

  interface MockTableModel {
    groupBy?: jest.Mock;
    deleteMany?: jest.Mock;
    findMany?: jest.Mock;
  }

  interface MockPurgeDatabase {
    users: { findMany: jest.Mock; deleteMany: jest.Mock };
    virtual_learner_profiles: { findMany: jest.Mock };
    [table: string]: MockTableModel;
  }

  function makeDatabase(): MockPurgeDatabase {
    const tableModels: Record<string, { groupBy: jest.Mock; deleteMany: jest.Mock }> = {};
    for (const table of fkLessTables) {
      tableModels[table] = {
        groupBy: jest.fn().mockResolvedValue([{ userId: 'u1', _count: { _all: 2 } }]),
        deleteMany: jest.fn().mockResolvedValue({ count: 2 })
      };
    }
    const outboxModel = {
      ...tableModels.domain_event_outbox,
      findMany: jest.fn().mockResolvedValue([{ id: 'evt-u1-1', userId: 'u1' }])
    };
    const inboxModel = {
      groupBy: jest.fn().mockResolvedValue([{ eventId: 'evt-u1-1', _count: { _all: 1 } }]),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 })
    };
    return {
      users: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'u1',
            email: 'u1@x.com',
            name: 'u1',
            deletedAt: new Date('2026-01-01T00:00:00Z'),
            deletedBy: null
          }
        ]),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      virtual_learner_profiles: { findMany: jest.fn().mockResolvedValue([]) },
      ...tableModels,
      domain_event_outbox: outboxModel,
      domain_event_inbox: inboxModel
    };
  }

  it('prediction_records 与 misconception_ledger 被显式按 userId 删除并计入报告', async () => {
    const database = makeDatabase();

    const result = await purgeSoftDeletedUsers({ ids: [], dryRun: false }, database);

    expect(database.prediction_records.groupBy).toHaveBeenCalledWith({
      by: ['userId'],
      where: { userId: { in: ['u1'] } },
      _count: { _all: true }
    });
    expect(database.misconception_ledger.groupBy).toHaveBeenCalledWith({
      by: ['userId'],
      where: { userId: { in: ['u1'] } },
      _count: { _all: true }
    });
    expect(database.prediction_records.deleteMany).toHaveBeenCalledWith({ where: { userId: { in: ['u1'] } } });
    expect(database.misconception_ledger.deleteMany).toHaveBeenCalledWith({ where: { userId: { in: ['u1'] } } });
    expect(result.tableTotals.prediction_records).toBe(2);
    expect(result.tableTotals.misconception_ledger).toBe(2);
    expect(database.users.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1'] }, deletedAt: { not: null } }
    });
  });

  it('D6-01：answer_exposure_log 与 judge_call_logs 按 userId 显式删除并计入报告', async () => {
    const database = makeDatabase();

    const result = await purgeSoftDeletedUsers({ ids: [], dryRun: false }, database);

    for (const table of ['answer_exposure_log', 'judge_call_logs']) {
      expect(database[table].groupBy).toHaveBeenCalledWith({
        by: ['userId'],
        where: { userId: { in: ['u1'] } },
        _count: { _all: true }
      });
      expect(database[table].deleteMany).toHaveBeenCalledWith({ where: { userId: { in: ['u1'] } } });
      expect(result.tableTotals[table]).toBe(2);
      expect(result.perUser.u1[table]).toBe(2);
    }
  });

  it('dry-run 时仅统计不删除（含两张新表）', async () => {
    const database = makeDatabase();

    await purgeSoftDeletedUsers({ ids: [], dryRun: true }, database);

    expect(database.prediction_records.groupBy).toHaveBeenCalled();
    expect(database.misconception_ledger.groupBy).toHaveBeenCalled();
    expect(database.prediction_records.deleteMany).not.toHaveBeenCalled();
    expect(database.misconception_ledger.deleteMany).not.toHaveBeenCalled();
    expect(database.users.deleteMany).not.toHaveBeenCalled();
  });

  it('传入遥测库时三张遥测表额外按 userId 清理并合并统计', async () => {
    const database = makeDatabase();
    const telemetryTable = () => ({
      groupBy: jest.fn().mockResolvedValue([{ userId: 'u1', _count: { _all: 3 } }]),
      deleteMany: jest.fn().mockResolvedValue({ count: 3 })
    });
    const telemetry = {
      agent_call_logs: telemetryTable(),
      prompt_call_logs: telemetryTable(),
      llm_execution_attempts: telemetryTable()
    };

    const result = await purgeSoftDeletedUsers({ ids: [], dryRun: false }, database, telemetry);

    expect(telemetry.agent_call_logs.deleteMany).toHaveBeenCalledWith({ where: { userId: { in: ['u1'] } } });
    expect(telemetry.prompt_call_logs.deleteMany).toHaveBeenCalledWith({ where: { userId: { in: ['u1'] } } });
    expect(telemetry.llm_execution_attempts.deleteMany).toHaveBeenCalledWith({ where: { userId: { in: ['u1'] } } });
    // 主库 mock 每表 2 行 + 遥测库 3 行
    expect(result.tableTotals.agent_call_logs).toBe(5);
    expect(result.perUser.u1.agent_call_logs).toBe(5);
  });

  it('apply 时按 userId 清理无 FK 学习记忆/会话表，并清理资料目录', async () => {
    const database = makeDatabase();
    const purgeMaterials = jest.fn().mockReturnValue(3);

    const result = await purgeSoftDeletedUsers({ ids: [], dryRun: false }, database, undefined, { purgeMaterials });

    for (const table of ['learning_pmc_checkpoints', 'concept_edges', 'concept_aliases', 'concepts', 'user_sessions', 'login_attempts']) {
      expect(database[table].deleteMany).toHaveBeenCalledWith({ where: { userId: { in: ['u1'] } } });
      expect(result.tableTotals[table]).toBe(2);
    }
    expect(purgeMaterials).toHaveBeenCalledWith('u1');
    expect(result.materialsDeleted).toEqual({ u1: 3 });
  });

  it('dry-run 不删除资料文件', async () => {
    const database = makeDatabase();
    const purgeMaterials = jest.fn().mockReturnValue(3);

    const result = await purgeSoftDeletedUsers({ ids: [], dryRun: true }, database, undefined, { purgeMaterials });

    expect(purgeMaterials).not.toHaveBeenCalled();
    expect(result.materialsDeleted).toEqual({});
  });

  it('D6-04：先按目标用户 outbox 的 id 清 domain_event_inbox 回执，再删 outbox，并计入合计/用户统计', async () => {
    const database = makeDatabase();

    const result = await purgeSoftDeletedUsers({ ids: [], dryRun: false }, database);

    expect(database.domain_event_outbox.findMany).toHaveBeenCalledWith({
      where: { userId: { in: ['u1'] } },
      select: { id: true, userId: true }
    });
    expect(database.domain_event_inbox.groupBy).toHaveBeenCalledWith({
      by: ['eventId'],
      where: { eventId: { in: ['evt-u1-1'] } },
      _count: { _all: true }
    });
    expect(database.domain_event_inbox.deleteMany).toHaveBeenCalledWith({
      where: { eventId: { in: ['evt-u1-1'] } }
    });
    // 回执必须在 outbox 行仍存在时先删（否则子查询永远匹配不到）
    expect(database.domain_event_inbox.deleteMany!.mock.invocationCallOrder[0])
      .toBeLessThan(database.domain_event_outbox.deleteMany!.mock.invocationCallOrder[0]);
    expect(result.tableTotals.domain_event_inbox).toBe(1);
    expect(result.perUser.u1.domain_event_inbox).toBe(1);
  });

  it('D6-04：dry-run 只统计 inbox 回执数量，不执行删除', async () => {
    const database = makeDatabase();

    const result = await purgeSoftDeletedUsers({ ids: [], dryRun: true }, database);

    expect(database.domain_event_inbox.groupBy).toHaveBeenCalled();
    expect(database.domain_event_inbox.deleteMany).not.toHaveBeenCalled();
    expect(result.tableTotals.domain_event_inbox).toBe(1);
    expect(result.perUser.u1.domain_event_inbox).toBe(1);
  });
});
