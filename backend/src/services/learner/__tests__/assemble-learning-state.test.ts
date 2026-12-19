/**
 * #155：无 active 路径（路径已完成/归档）时，assembleLearningState 不得把用户级画像整块置空。
 *
 * 旧实现：learning_paths 只查 active（:72），无 active → primaryPath=null → 直接返回
 * learnerSnapshot:null（:146/:153），于是 dashboard / learning-state-guidance / review 三个面
 * 都拿不到任何用户级画像（globalSignals 是跨路径并集，本不依赖具体路径）。
 *
 * 本测试锁定：无 active 路径但存在非 abandoned 路径时，回退该路径作结构锚点并构建快照；
 * 有 active 路径时行为不变（不走回退）；连非 abandoned 路径都没有时仍返回空快照。
 * #205：回退路径不得作画像锚点——快照以 scope:'global'、不传 pathId 构建（currentPath 不伪造），
 * 否则 summary 会给出指向「已下线不可继续学习」路径的 continue-learning/open-path。
 * 显式 pathId 同样只在该路径 status='active' 时才锚定（否则 archived/completed 路径仍会被伪造为 currentPath）。
 */
jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    users: { findUnique: jest.fn() },
    learning_paths: { findMany: jest.fn(), findFirst: jest.fn() },
    subtasks: { findMany: jest.fn() },
    teaching_sessions: { findMany: jest.fn() },
  },
}));
jest.mock('../LearnerSnapshotRefreshService', () => ({
  learnerSnapshotRefreshService: { refresh: jest.fn() },
}));
jest.mock('../deadline-notify.service', () => ({
  notifyDeadlineBehindOnce: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../learning/learning-state.service', () => ({
  __esModule: true,
  default: {
    checkWarnings: jest.fn().mockResolvedValue([]),
    getCurrentStateDisplay: jest.fn().mockResolvedValue(null),
    generateDisplaySuggestion: jest.fn(),
  },
}));
jest.mock('../../ai-teaching/teaching-session-message-store', () => ({
  loadTeachingMessagesForIds: jest.fn().mockResolvedValue(new Map()),
}));

import { assembleLearningState } from '../assemble-learning-state';
import { learnerStateSummaryService } from '../LearnerStateSummaryService';
import { learnerSnapshotRefreshService } from '../LearnerSnapshotRefreshService';

const prisma = require('../../../config/database').default as {
  users: { findUnique: jest.Mock };
  learning_paths: { findMany: jest.Mock; findFirst: jest.Mock };
  subtasks: { findMany: jest.Mock };
  teaching_sessions: { findMany: jest.Mock };
};
const refresh = learnerSnapshotRefreshService.refresh as unknown as jest.Mock;

const NOW = new Date('2026-10-01T10:00:00.000Z');

function pathRow(id: string, status: string) {
  return {
    id,
    userId: 'u1',
    title: id,
    name: id,
    status,
    deadline: null,
    updatedAt: NOW,
    milestones: [],
  };
}

describe('assembleLearningState · 无 active 路径不清零（#155）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: 'u1', name: 'U', xp: 100 });
    prisma.learning_paths.findMany.mockResolvedValue([]);
    prisma.teaching_sessions.findMany.mockResolvedValue([]);
    prisma.subtasks.findMany.mockResolvedValue([]);
    refresh.mockResolvedValue({ knowledgeMemory: { globalSignals: {} } });
  });

  it('无 active 路径但存在归档路径时，回退该路径并构建 learnerSnapshot', async () => {
    prisma.learning_paths.findFirst.mockResolvedValue(pathRow('p1', 'archived'));

    const assembled = await assembleLearningState('u1', { snapshotScope: 'global' });

    expect(assembled).not.toBeNull();
    expect(assembled!.primaryPath?.id).toBe('p1');
    expect(assembled!.learnerSnapshot).toBeTruthy();
    // 回退路径被并入 paths，payload 口径自洽
    expect(assembled!.paths.map((p) => p.id)).toContain('p1');
    // 回退查询排除 abandoned
    expect(prisma.learning_paths.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: 'u1', status: { not: 'abandoned' } } }),
    );
    // #205：回退路径只作结构锚点，不再传给快照——以 global 口径构建，currentPath 不伪造
    const refreshArg = refresh.mock.calls[0][0];
    expect(refreshArg.userId).toBe('u1');
    expect(refreshArg.pathId).toBeUndefined();
    expect(refreshArg.scope).toBe('global');
  });

  it('显式 pathId 指向非 active（archived）路径时，不锚定——仍走 global 口径（#205 复核第二轮）', async () => {
    prisma.learning_paths.findFirst
      .mockResolvedValueOnce(pathRow('p1', 'archived')) // 回退路径（结构锚点）
      .mockResolvedValueOnce(null); // 显式 pathId 非 active → 不锚定

    await assembleLearningState('u1', { snapshotScope: 'path', pathId: 'p9' });

    expect(prisma.learning_paths.findFirst).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { id: 'p9', userId: 'u1', status: 'active' } }),
    );
    const refreshArg = refresh.mock.calls[0][0];
    expect(refreshArg.pathId).toBeUndefined();
    expect(refreshArg.scope).toBe('global');
  });

  it('显式 pathId 指向 active 路径时，按其口径锚定', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([pathRow('ap', 'active')]);
    prisma.learning_paths.findFirst.mockResolvedValue({ id: 'p9' });

    await assembleLearningState('u1', { snapshotScope: 'path', pathId: 'p9' });

    const refreshArg = refresh.mock.calls[0][0];
    expect(refreshArg.pathId).toBe('p9');
    expect(refreshArg.scope).toBe('path');
  });

  it('有 active 路径时不走回退，行为与原先一致', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([pathRow('ap', 'active')]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'global' });

    expect(prisma.learning_paths.findFirst).not.toHaveBeenCalled();
    expect(assembled!.primaryPath?.id).toBe('ap');
    expect(assembled!.learnerSnapshot).toBeTruthy();
  });

  it('连非 abandoned 路径都没有时仍返回空快照（不凭空造画像）', async () => {
    prisma.learning_paths.findFirst.mockResolvedValue(null);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'global' });

    expect(assembled).not.toBeNull();
    expect(assembled!.primaryPath).toBeNull();
    expect(assembled!.learnerSnapshot).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  });
});

/**
 * #188：同一载荷里曾有两套进度口径——learningState.tasks 数**全部路径**的 subtasks，
 * 而 summary.path.progressPercent（页面进度条）按**主路径**算。多路径用户的进度条与
 * 文案数字因此对不上，提示词也被硬绑到语义不同的那个源。
 */
describe('assembleLearningState · 进度口径统一到主路径（#188）', () => {
  function pathWithTasks(id: string, statuses: string[]) {
    return {
      id,
      userId: 'u1',
      title: id,
      name: id,
      status: 'active',
      deadline: null,
      updatedAt: NOW,
      milestones: [
        {
          id: `${id}-m1`,
          title: 'M1',
          stageNumber: 1,
          subtasks: statuses.map((status, index) => ({
            id: `${id}-t${index}`,
            title: `T${index}`,
            status,
            estimatedMinutes: 10,
            completedAt: null,
          })),
        },
      ],
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: 'u1', name: 'U', xp: 100 });
    prisma.teaching_sessions.findMany.mockResolvedValue([]);
    refresh.mockResolvedValue({
      dynamicState: {
        metrics: { lss: 4, ktl: 5, lf: 3, lsb: 1 },
        recentTrend: 'stable',
        fatigueRisk: 'low',
        recommendedPacing: 'moderate',
      },
      knowledgeMemory: {
        globalSignals: { masteredConcepts: [], fragileConcepts: [], strugglingConcepts: [] },
        globalBackground: {},
        // 快照的 currentPath 锚在主路径：4 个任务完成 1 个（= 25%）
        currentPath: {
          learningPathId: 'A',
          pathTitle: 'A',
          progress: { totalTasks: 4, completedTasks: 1 },
          currentPosition: { milestoneTitle: 'M1', taskTitle: 'T1' },
          prerequisiteGaps: [],
        },
      },
    });
    // 主路径 A：4 个任务完成 1 个；另一条 active 路径 B：3 个任务全完成
    prisma.learning_paths.findMany.mockResolvedValue([
      pathWithTasks('A', ['completed', 'in_progress', 'todo', 'todo']),
      pathWithTasks('B', ['completed', 'completed', 'completed']),
    ]);
    // 全量 subtasks 查询（跨路径）：修复前 tasks.* 由它派生 → total=7
    prisma.subtasks.findMany.mockResolvedValue([
      ...['completed', 'in_progress', 'todo', 'todo'].map((status) => ({ status, estimatedMinutes: 10, completedAt: null })),
      ...['completed', 'completed', 'completed'].map((status) => ({ status, estimatedMinutes: 10, completedAt: null })),
    ]);
  });

  it('tasks 只数主路径（不再是全路径总和），并显式声明口径', async () => {
    const assembled = await assembleLearningState('u1', { snapshotScope: 'path' });
    const tasks = assembled!.learningState.tasks;

    expect(tasks.scope).toBe('primary-path');
    expect(tasks.total).toBe(4);          // 修复前 = 7（A+B）
    expect(tasks.completed).toBe(1);      // 修复前 = 4
    expect(tasks.inProgress).toBe(1);
    expect(tasks.todo).toBe(2);
    expect(tasks.completionRate).toBe(25);
  });

  it('同一载荷内 tasks 派生值与 summary.path.progressPercent 同口径', async () => {
    const assembled = await assembleLearningState('u1', { snapshotScope: 'path' });
    const tasks = assembled!.learningState.tasks;
    const summary = learnerStateSummaryService.build({
      learnerSnapshot: assembled!.learnerSnapshot,
      learningState: assembled!.learningState,
      path: assembled!.primaryPath,
    });

    const fromTasks = tasks.total > 0 ? Math.round((tasks.completed / tasks.total) * 100) : 0;
    expect(summary.path?.progressPercent).toBe(25);
    expect(fromTasks).toBe(summary.path!.progressPercent);
    // 时间块的进度与 tasks 同源（同一载荷只允许一套完成任务百分比）
    expect(assembled!.learningState.time.progress).toBe(tasks.completionRate);
    expect(assembled!.learningState.time.completionRate).toBe('25.0');
  });
});

/**
 * 2026-11-29 生命周期走查：多路径下「上节总结」不得跨路径借用。
 * 旧实现主路径无会话时回退 sessions[0]（用户最近一条，可能属于另一条路径），
 * dashboard 问候因此把别的路径的课后总结当成本路径「上节」，拼出
 * 「上节刚把有氧呼吸…今天拆 SQL」这种不存在的连续性。
 */
describe('assembleLearningState · 上节总结不跨路径（多路径不串味）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: 'u1', name: 'U', xp: 100 });
    prisma.learning_paths.findFirst.mockResolvedValue(null);
    prisma.subtasks.findMany.mockResolvedValue([]);
    refresh.mockResolvedValue({ knowledgeMemory: { globalSignals: {} } });
  });

  it('两条 active 路径中最近上过课的是 p2：主路径跟到 p2，只取 p2 自己的上节总结', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([pathRow('p1', 'active'), pathRow('p2', 'active')]);
    prisma.teaching_sessions.findMany.mockResolvedValue([
      {
        id: 's2',
        learningPathId: 'p2',
        duration: 8,
        startTime: NOW,
        endTime: NOW,
        updatedAt: NOW,
        status: 'completed',
        wrapup: JSON.stringify({ summary: '另一条路径的上节总结' }),
        advisory: null,
        messages: null,
        teachingState: null,
      },
    ]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'global' });

    expect(assembled!.primaryPath?.id).toBe('p2');
    expect(assembled!.sessionWrapup).toEqual({ summary: '另一条路径的上节总结' });
  });

  it('最近有课的路径不在 active 候选里：保持默认主路径，且不借用那条会话的总结', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([pathRow('p1', 'active'), pathRow('p2', 'active')]);
    prisma.teaching_sessions.findMany.mockResolvedValue([
      {
        id: 's3',
        learningPathId: 'p3',
        duration: 8,
        startTime: NOW,
        endTime: NOW,
        updatedAt: NOW,
        status: 'completed',
        wrapup: JSON.stringify({ summary: '别处的上节总结' }),
        advisory: null,
        messages: null,
        teachingState: null,
      },
    ]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'global' });

    expect(assembled!.primaryPath?.id).toBe('p1');
    expect(assembled!.sessionWrapup).toBeNull();
  });

  it('老会话没有 learningPathId 且只有一条路径时仍沿用（不误伤单路径用户）', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([pathRow('p1', 'active')]);
    prisma.teaching_sessions.findMany.mockResolvedValue([
      {
        id: 's1',
        learningPathId: null,
        duration: 8,
        startTime: NOW,
        endTime: NOW,
        updatedAt: NOW,
        status: 'completed',
        wrapup: JSON.stringify({ summary: '老会话总结' }),
        advisory: null,
        messages: null,
        teachingState: null,
      },
    ]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'global' });

    expect(assembled!.sessionWrapup).toEqual({ summary: '老会话总结' });
  });
});

/**
 * 显式主路径 primaryPathId（2026-12-06）：课末状态评审要把结论落在「刚上完课的那条路径」上，
 * 而默认选法（pickPrimaryPath：最近更新且有可做任务的 active 路径）在多路径用户下常常是另一条。
 * 这里锁定：指定路径确属本用户且 active 时，主路径 / 任务进度 / 最近会话 / 快照锚点全部改按它；
 * 认不出来时维持默认选法（不锚到查不到的路径上）。
 */
describe('assembleLearningState · 显式主路径 primaryPathId', () => {
  /** 带一个里程碑与若干子任务的 active 路径行（任务计数按路径可区分） */
  function pathWithTasks(id: string, statuses: string[]) {
    return {
      ...pathRow(id, 'active'),
      milestones: [
        {
          id: `ms-${id}`,
          subtasks: statuses.map((status, index) => ({ id: `${id}-t${index}`, status, estimatedMinutes: 30, completedAt: null })),
        },
      ],
    };
  }

  function sessionRow(id: string, learningPathId: string, summary: string) {
    return {
      id,
      learningPathId,
      duration: 8,
      startTime: NOW,
      endTime: NOW,
      updatedAt: NOW,
      status: 'completed',
      wrapup: JSON.stringify({ summary }),
      advisory: null,
      messages: null,
      teachingState: null,
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.users.findUnique.mockResolvedValue({ id: 'u1', name: 'U', xp: 100 });
    prisma.teaching_sessions.findMany.mockResolvedValue([]);
    prisma.subtasks.findMany.mockResolvedValue([]);
    refresh.mockResolvedValue({ knowledgeMemory: { globalSignals: {} } });
  });

  it('指定的路径确属本用户且 active：主路径、任务进度、最近会话、快照锚点全部改按它', async () => {
    // 默认选法会选 pa（排在首位且有可做任务）；这里指定 pb
    prisma.learning_paths.findMany.mockResolvedValue([
      pathWithTasks('pa', ['completed', 'todo']),
      pathWithTasks('pb', ['todo', 'todo', 'todo', 'todo']),
    ]);
    prisma.teaching_sessions.findMany.mockResolvedValue([
      sessionRow('s-a', 'pa', 'pa 的上节总结'),
      sessionRow('s-b', 'pb', 'pb 的上节总结'),
    ]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'path', primaryPathId: 'pb' });

    expect(assembled!.primaryPath?.id).toBe('pb');
    // 任务进度是 pb 的 4 个任务，不是 pa 的 2 个
    expect(assembled!.learningState.tasks.total).toBe(4);
    expect(assembled!.learningState.tasks.completed).toBe(0);
    // 最近会话取 pb 自己的，不串到 pa
    expect(assembled!.sessionWrapup).toEqual({ summary: 'pb 的上节总结' });
    // 快照锚点跟随（不需要再单传 pathId）
    const refreshArg = refresh.mock.calls[0][0];
    expect(refreshArg.pathId).toBe('pb');
    expect(refreshArg.scope).toBe('path');
  });

  it('指定的路径不在本用户的 active 路径里（别人的 / 已归档 / 被 pathsTake 截掉）：维持默认选法', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([
      pathWithTasks('pa', ['completed', 'todo']),
      pathWithTasks('pb', ['todo', 'todo', 'todo', 'todo']),
    ]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'path', primaryPathId: 'not-in-active-list' });

    expect(assembled!.primaryPath?.id).toBe('pa');
    expect(assembled!.learningState.tasks.total).toBe(2);
    expect(refresh.mock.calls[0][0].pathId).toBe('pa');
    // 只认本次已查到的 active 路径，不另查路径表（否则别人的路径 id 也能被查成主路径）
    expect(prisma.learning_paths.findFirst).not.toHaveBeenCalled();
  });

  it('不传 primaryPathId：与原先一致（默认选法）', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([
      pathWithTasks('pa', ['completed', 'todo']),
      pathWithTasks('pb', ['todo', 'todo', 'todo', 'todo']),
    ]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'path' });

    expect(assembled!.primaryPath?.id).toBe('pa');
    expect(refresh.mock.calls[0][0].pathId).toBe('pa');
  });

  it('不传 primaryPathId：多条 active 都有课可做时，默认主路径跟最近上过课的路径，而不是 updatedAt 更新的那条', async () => {
    const pa = pathWithTasks('pa', ['completed', 'todo']);
    pa.updatedAt = new Date('2026-10-01T12:00:00.000Z');
    const pb = pathWithTasks('pb', ['completed', 'todo']);
    pb.updatedAt = new Date('2026-10-01T09:00:00.000Z');
    prisma.learning_paths.findMany.mockResolvedValue([pa, pb]);
    prisma.teaching_sessions.findMany.mockResolvedValue([
      { ...sessionRow('s-a', 'pa', 'pa 旧课'), endTime: new Date('2026-10-01T09:30:00.000Z'), updatedAt: new Date('2026-10-01T09:30:00.000Z') },
      { ...sessionRow('s-b', 'pb', 'pb 新课'), endTime: new Date('2026-10-01T11:00:00.000Z'), updatedAt: new Date('2026-10-01T11:00:00.000Z') },
    ]);

    const assembled = await assembleLearningState('u1', { snapshotScope: 'path' });

    expect(assembled!.primaryPath?.id).toBe('pb');
    expect(refresh.mock.calls[0][0].pathId).toBe('pb');
    expect(assembled!.sessionWrapup).toEqual({ summary: 'pb 新课' });
  });

  it('allowCompletedPrimaryPath：显式指定 completed 路径可出完成态 review（4/4、100%），但快照不锚 completed', async () => {
    prisma.learning_paths.findMany.mockResolvedValue([pathWithTasks('pa', ['todo', 'todo'])]);
    const pc = { ...pathWithTasks('pc', ['completed', 'completed', 'completed', 'completed']), status: 'completed' };
    prisma.learning_paths.findFirst.mockResolvedValue(pc);
    prisma.teaching_sessions.findMany.mockResolvedValue([
      { ...sessionRow('s-c', 'pc', 'pc 完成总结'), endTime: new Date('2026-10-01T11:00:00.000Z') },
    ]);

    const assembled = await assembleLearningState('u1', {
      snapshotScope: 'path',
      primaryPathId: 'pc',
      allowCompletedPrimaryPath: true,
    });

    expect(assembled!.primaryPath?.id).toBe('pc');
    expect(assembled!.learningState.tasks.total).toBe(4);
    expect(assembled!.learningState.tasks.completed).toBe(4);
    expect(assembled!.learningState.tasks.completionRate).toBe(100);
    expect(assembled!.sessionWrapup).toEqual({ summary: 'pc 完成总结' });
    // #205：completed 只用于 summary/review 口径，不当快照锚点、不伪造 currentPath
    expect(refresh.mock.calls[0][0].pathId).toBeUndefined();
    expect(refresh.mock.calls[0][0].scope).toBe('global');
    expect(prisma.learning_paths.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'pc', userId: 'u1', status: 'completed' },
    }));
  });
});
