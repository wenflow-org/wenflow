import { isVirtualLabEnabled, parseVirtualLabEnabled } from '../virtual-lab';

describe('virtual-lab 开关解析（ENABLE_VIRTUAL_LAB）', () => {
  const original = process.env.ENABLE_VIRTUAL_LAB;

  afterEach(() => {
    if (original === undefined) delete process.env.ENABLE_VIRTUAL_LAB;
    else process.env.ENABLE_VIRTUAL_LAB = original;
  });

  it('缺省（undefined / null / 空白）默认开启，保持现网行为', () => {
    expect(parseVirtualLabEnabled(undefined)).toBe(true);
    expect(parseVirtualLabEnabled(null)).toBe(true);
    expect(parseVirtualLabEnabled('')).toBe(true);
    expect(parseVirtualLabEnabled('   ')).toBe(true);
  });

  it('显式 true 值开启', () => {
    expect(parseVirtualLabEnabled('true')).toBe(true);
    expect(parseVirtualLabEnabled('TRUE')).toBe(true);
    expect(parseVirtualLabEnabled('1')).toBe(true);
    expect(parseVirtualLabEnabled('on')).toBe(true);
    expect(parseVirtualLabEnabled('yes')).toBe(true);
  });

  it('显式关闭值关闭（大小写/空白不敏感）', () => {
    for (const value of ['false', 'FALSE', '0', 'off', 'OFF', 'no', 'disabled', '  false  ']) {
      expect(parseVirtualLabEnabled(value)).toBe(false);
    }
  });

  it('未知值按缺省开启处理，避免拼写错误意外关闭域', () => {
    expect(parseVirtualLabEnabled('maybe')).toBe(true);
  });

  it('isVirtualLabEnabled 每次读取 process.env', () => {
    delete process.env.ENABLE_VIRTUAL_LAB;
    expect(isVirtualLabEnabled()).toBe(true);
    process.env.ENABLE_VIRTUAL_LAB = 'false';
    expect(isVirtualLabEnabled()).toBe(false);
    process.env.ENABLE_VIRTUAL_LAB = 'true';
    expect(isVirtualLabEnabled()).toBe(true);
  });
});
