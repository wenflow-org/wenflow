/**
 * 学习时长口径（2026-12-04 外部深测 P1-7）。
 *
 * 病历单：首课在浏览器里跨约 3 小时（中途离开），DB duration=178 分钟；评估页/学习台/
 * 近 7 天汇总都按这个数展示。实际有效回合约 25 分钟——挂机时间被计成了学习时长。
 * 口径：消息间隔 > 20 分钟视为离开；首条消息前/最后活动后的收尾窗各封顶 10 分钟。
 */
import { computeEffectiveDurationMinutes } from '../teaching-session-views';
import type { TeachingSessionRecord } from '../teaching-session-repository.types';

const MIN = 60 * 1000;

function sessionWith(input: {
  spanMinutes: number;
  messageOffsets: number[] | null;
}) {
  const start = new Date('2026-12-04T01:00:00.000Z');
  const end = new Date(start.getTime() + input.spanMinutes * MIN);
  const messages = input.messageOffsets === null
    ? []
    : input.messageOffsets.map((offset, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `m${index}`,
      timestamp: new Date(start.getTime() + offset * MIN).toISOString(),
    }));
  return {
    startTime: start,
    endTime: end,
    teachingState: {},
    messages,
  } as unknown as TeachingSessionRecord;
}

describe('computeEffectiveDurationMinutes：挂机不计入学习时长', () => {
  it('25 分钟有效对话 + 之后挂机 3 小时 → 不超过 35 分钟（不再读成 2 小时以上）', () => {
    const session = sessionWith({ spanMinutes: 205, messageOffsets: [0, 3, 7, 12, 18, 25] });
    expect(computeEffectiveDurationMinutes(session)).toBeLessThanOrEqual(35);
    expect(computeEffectiveDurationMinutes(session)).toBeGreaterThanOrEqual(25);
  });

  it('消息时间戳齐全的 10 分钟短课 → 如实 10 分钟', () => {
    const session = sessionWith({ spanMinutes: 10, messageOffsets: [0, 2, 5, 8, 10] });
    expect(computeEffectiveDurationMinutes(session)).toBe(10);
  });

  it('没有任何消息时间戳（存量数据）→ 保留墙钟跨度（不把 legacy 补算压成 1 分钟）', () => {
    const session = sessionWith({ spanMinutes: 178, messageOffsets: null });
    expect(computeEffectiveDurationMinutes(session)).toBe(178);
  });

  it('暂停时长仍被扣除（pausedDurationMs）', () => {
    const session = sessionWith({ spanMinutes: 40, messageOffsets: [0, 5, 10, 15] });
    // 40 分钟墙钟里有 30 分钟处于暂停 → 有效 10 分钟（不被消息封顶的 25 分钟盖过）
    session.teachingState = { sessionArtifacts: { pausedDurationMs: 30 * MIN } };
    expect(computeEffectiveDurationMinutes(session)).toBe(10);
  });
});
