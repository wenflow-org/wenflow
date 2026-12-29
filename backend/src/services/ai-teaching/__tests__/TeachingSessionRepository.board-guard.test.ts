/**
 * D3-05：patchSessionBoard 会话状态守卫。
 * 后台异步板书任务在 final 后最多再跑 90s，期间会话可能已 complete/abandon/supersede；
 * 终态行不得再被写回 teachingState（幽灵写回），仅 active/paused/timeout/finalizing 允许写入。
 */
const mockTx = {
  teaching_sessions: {
    findUnique: jest.fn(),
    update: jest.fn(),
  },
};
const mockTransaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx));
const mockLoggerInfo = jest.fn();

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { $transaction: mockTransaction },
}));

jest.mock('../../../utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: (...args: unknown[]) => mockLoggerInfo(...args), debug: jest.fn() },
}));

import { teachingSessionRepository } from '../TeachingSessionRepository';

function boardSession(status: string, state: Record<string, unknown> = {}) {
  return {
    taskId: 'task-1',
    status,
    teachingState: JSON.stringify({ sessionArtifacts: { board: { taskId: 'task-1', revision: 1 }, ...state } }),
  };
}

const nextBoard = { taskId: 'task-1', revision: 2, figure: { kind: 'new' } };

beforeEach(() => {
  jest.clearAllMocks();
  mockTx.teaching_sessions.update.mockResolvedValue({});
});

describe('patchSessionBoard 终态守卫（D3-05）', () => {
  it.each(['completed', 'abandoned', 'superseded', 'discarded', 'failed', 'finalization_failed'])(
    '终态 %s → 跳过写入并打日志（不产生幽灵板书）',
    async (status) => {
      mockTx.teaching_sessions.findUnique.mockResolvedValue(boardSession(status));

      const written = await teachingSessionRepository.patchSessionBoard('sess-1', 'task-1', nextBoard);

      expect(written).toBe(false);
      expect(mockTx.teaching_sessions.update).not.toHaveBeenCalled();
      expect(mockLoggerInfo).toHaveBeenCalledWith(
        expect.stringContaining('终态会话忽略异步板书回写'),
        expect.objectContaining({ sessionId: 'sess-1', taskId: 'task-1', status }),
      );
    },
  );

  it.each(['active', 'paused', 'timeout', 'finalizing'])('仍在学/收束中状态 %s → 允许写回更高版本板书', async (status) => {
    mockTx.teaching_sessions.findUnique.mockResolvedValue(boardSession(status));

    const written = await teachingSessionRepository.patchSessionBoard('sess-1', 'task-1', nextBoard);

    expect(written).toBe(true);
    expect(mockTx.teaching_sessions.update).toHaveBeenCalledTimes(1);
    const data = mockTx.teaching_sessions.update.mock.calls[0][0].data;
    const next = JSON.parse(String(data.teachingState));
    expect(next.sessionArtifacts.board).toMatchObject({ taskId: 'task-1', revision: 2 });
  });

  it('taskId 不匹配（会话已被新任务复用）→ 跳过不写', async () => {
    mockTx.teaching_sessions.findUnique.mockResolvedValue(boardSession('active'));

    const written = await teachingSessionRepository.patchSessionBoard('sess-1', 'task-other', nextBoard);

    expect(written).toBe(false);
    expect(mockTx.teaching_sessions.update).not.toHaveBeenCalled();
  });

  it('板版本不更新 → 仍按既有 CAS 跳过（不看状态日志）', async () => {
    mockTx.teaching_sessions.findUnique.mockResolvedValue(boardSession('active'));

    const written = await teachingSessionRepository.patchSessionBoard('sess-1', 'task-1', {
      taskId: 'task-1',
      revision: 1,
      figure: { kind: 'stale' },
    });

    expect(written).toBe(false);
    expect(mockTx.teaching_sessions.update).not.toHaveBeenCalled();
  });
});
