import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserTimeZone, clientTimeZoneParams } from '../clientTimeZone';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('clientTimeZone：浏览器 IANA 时区透传参数', () => {
  it('返回浏览器本地 IANA 时区，并作为 tz 查询参数', () => {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(browserTimeZone()).toBe(tz);
    expect(clientTimeZoneParams()).toEqual(tz ? { tz } : {});
  });

  it('resolvedOptions 拿不到时区 → undefined / 空参数（后端回落应用时区）', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({} as Intl.ResolvedDateTimeFormatOptions);
    expect(browserTimeZone()).toBeUndefined();
    expect(clientTimeZoneParams()).toEqual({});
  });

  it('Intl 不可用/抛错时也不崩：返回空参数', () => {
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => { throw new Error('Intl unavailable'); });
    expect(browserTimeZone()).toBeUndefined();
    expect(clientTimeZoneParams()).toEqual({});
  });
});
