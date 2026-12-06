/**
 * parseSessionMinutes 回归测试：
 * 频率/周期类表述（「每周 2 次」「3 天」「2 周」）不得被裸数字兜底误判成 2 分钟 / 3 分钟，
 * 仅纯数字串（如「30」）或带明确时间单位的表述才解析为分钟数。
 */
import { parseSessionMinutes } from '../capacity-authority';

describe('parseSessionMinutes', () => {
  it('拒绝频率/周期类短语的裸数字误匹配', () => {
    expect(parseSessionMinutes('每周 2 次')).toBeNull();
    expect(parseSessionMinutes('每周三次')).toBeNull();
    expect(parseSessionMinutes('3 天')).toBeNull();
    expect(parseSessionMinutes('2 周')).toBeNull();
    expect(parseSessionMinutes('一天1次')).toBeNull();
  });

  it('正确解析纯数字与带时间单位的时长', () => {
    expect(parseSessionMinutes('30')).toBe(30);
    expect(parseSessionMinutes('45分钟')).toBe(45);
    expect(parseSessionMinutes('1.5小时')).toBe(90);
    expect(parseSessionMinutes('一个半小时')).toBe(90);
    expect(parseSessionMinutes('半小时')).toBe(30);
  });

  it('空或非法输入返回 null', () => {
    expect(parseSessionMinutes('')).toBeNull();
    expect(parseSessionMinutes(null)).toBeNull();
    expect(parseSessionMinutes(undefined)).toBeNull();
  });
});
