// @vitest-environment node
/**
 * 学习会话窗口口径（2026-12-01）：
 *
 * 学习台 / 学习状态 / 个人中心三处「连续 N 天」必须吃同一份会话数据。
 * 此前学习台按 90 天日期窗口拉取，三处口径不一：连续超过 90 天时，
 * 学习台会把第 91 天起的学习记录丢掉，连续天数被截断。
 *
 * 现统一为「最近 500 条 + calendar 字段」（后端 limit 上限即 500）：
 * - 500 条足够覆盖一年以上的每日一学，不再有 90 天硬窗口；
 * - calendar 只取日期/时长/次数，减少三个页面的重复载荷。
 */
import { describe, expect, it } from 'vitest';
import {
  LEARNING_SESSION_FIELDS,
  LEARNING_SESSION_LIMIT,
  calendarSessionParams,
} from '../sessionWindow';

describe('学习会话窗口口径', () => {
  it('统一最近 500 条 + calendar 字段', () => {
    expect(LEARNING_SESSION_LIMIT).toBe(500);
    expect(LEARNING_SESSION_FIELDS).toBe('calendar');
    expect(calendarSessionParams()).toEqual({ limit: 500, fields: 'calendar' });
  });

  it('每次调用返回独立对象，调用方改参数不会串到其他页面', () => {
    const first = calendarSessionParams();
    const second = calendarSessionParams();
    expect(first).not.toBe(second);
    first.limit = 1;
    expect(second.limit).toBe(500);
  });
});
