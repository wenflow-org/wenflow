/**
 * 课末休眠证据落库（churn-evidence.service）。
 * 语义：休眠是「距上次活跃多久」——没有「上次」（首次上课）就不是休眠。
 * computeDormancy 对「从未活跃」按最坏档返回 lost/risk=1，落库这一层必须自己判空，
 * 否则每个新学习者第一节课就被写成流失风险，并随画像进课堂提示词。
 */
const mockEvidenceFindFirst = jest.fn();
const mockEvidenceCreate = jest.fn();
const mockSessionFindFirst = jest.fn();
const mockNotificationCreate = jest.fn();

jest.mock('../../../config/database', () => ({
  prisma: {
    learner_evidence: {
      findFirst: (...args: unknown[]) => mockEvidenceFindFirst(...args),
      create: (...args: unknown[]) => mockEvidenceCreate(...args),
    },
    teaching_sessions: {
      findFirst: (...args: unknown[]) => mockSessionFindFirst(...args),
    },
    notifications: {
      create: (...args: unknown[]) => mockNotificationCreate(...args),
    },
  },
}));

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { recordChurnRiskAtFinalize } from '../churn-evidence.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-05T10:00:00.000Z');
const SESSION_START = new Date(NOW.getTime() - 20 * 60 * 1000);

function resetMocks(): void {
  mockEvidenceFindFirst.mockReset();
  mockEvidenceCreate.mockReset();
  mockSessionFindFirst.mockReset();
  mockNotificationCreate.mockReset();
  mockEvidenceCreate.mockResolvedValue({});
  mockNotificationCreate.mockResolvedValue({});
}

describe('recordChurnRiskAtFinalize', () => {
  it('首次上课：开课前没有会话也没有证据 → 不写 churn:risk，不发提醒', async () => {
    resetMocks();
    // 第一次 findFirst 是 7 天防重（无记录），第二次是开课前的证据时间线（无记录）
    mockEvidenceFindFirst.mockResolvedValue(null);
    mockSessionFindFirst.mockResolvedValue(null);

    const outcome = await recordChurnRiskAtFinalize({
      userId: 'u-first',
      sessionId: 's-first',
      sessionStartAt: SESSION_START,
      now: NOW,
    });

    expect(outcome.recorded).toBe(false);
    expect(outcome.reason).toBe('no-prior-activity');
    expect(outcome.daysSinceActive).toBeNull();
    expect(mockEvidenceCreate).not.toHaveBeenCalled();
    expect(mockNotificationCreate).not.toHaveBeenCalled();
  });

  it('上次会话在 20 天前 → 写休眠证据并发站内提醒', async () => {
    resetMocks();
    mockEvidenceFindFirst.mockResolvedValue(null);
    mockSessionFindFirst.mockResolvedValue({ startTime: new Date(NOW.getTime() - 20 * DAY_MS) });

    const outcome = await recordChurnRiskAtFinalize({
      userId: 'u-dormant',
      sessionId: 's-dormant',
      sessionStartAt: SESSION_START,
      now: NOW,
    });

    expect(outcome.recorded).toBe(true);
    expect(outcome.bucket).toBe('dormant');
    expect(outcome.notified).toBe(true);
    expect(mockEvidenceCreate).toHaveBeenCalledTimes(1);
    expect(mockNotificationCreate).toHaveBeenCalledTimes(1);
  });

  it('上次会话在 2 天前 → active，什么都不写', async () => {
    resetMocks();
    mockEvidenceFindFirst.mockResolvedValue(null);
    mockSessionFindFirst.mockResolvedValue({ startTime: new Date(NOW.getTime() - 2 * DAY_MS) });

    const outcome = await recordChurnRiskAtFinalize({
      userId: 'u-active',
      sessionId: 's-active',
      sessionStartAt: SESSION_START,
      now: NOW,
    });

    expect(outcome.recorded).toBe(false);
    expect(outcome.bucket).toBe('active');
    expect(outcome.reason).toBe('active');
    expect(mockEvidenceCreate).not.toHaveBeenCalled();
    expect(mockNotificationCreate).not.toHaveBeenCalled();
  });
});
