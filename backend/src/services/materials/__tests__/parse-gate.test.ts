/**
 * 共享资料解析闸门：上限占用、429 语义、异常/正常路径都释放、复位。
 */
import {
  MAX_CONCURRENT_MATERIAL_PARSES,
  MaterialParseBusyError,
  getActiveMaterialParseCount,
  isMaterialParseBusy,
  releaseMaterialParseSlot,
  resetMaterialParseGateForTests,
  tryAcquireMaterialParseSlot,
  withMaterialParseSlot,
} from '../parse-gate';

describe('materials/parse-gate', () => {
  beforeEach(() => {
    resetMaterialParseGateForTests();
  });

  it('最多允许 MAX_CONCURRENT_MATERIAL_PARSES 个并发槽位，超限返回 false', () => {
    for (let i = 0; i < MAX_CONCURRENT_MATERIAL_PARSES; i += 1) {
      expect(tryAcquireMaterialParseSlot()).toBe(true);
    }
    expect(getActiveMaterialParseCount()).toBe(MAX_CONCURRENT_MATERIAL_PARSES);
    expect(isMaterialParseBusy()).toBe(true);
    expect(tryAcquireMaterialParseSlot()).toBe(false);
    releaseMaterialParseSlot();
    expect(isMaterialParseBusy()).toBe(false);
    expect(tryAcquireMaterialParseSlot()).toBe(true);
  });

  it('withMaterialParseSlot 超限时抛 429 语义错误，不执行任务', async () => {
    const held: Array<() => void> = [];
    const runners = Array.from({ length: MAX_CONCURRENT_MATERIAL_PARSES }, () =>
      withMaterialParseSlot(() => new Promise<void>((resolve) => held.push(resolve)))
    );
    await Promise.resolve();
    const run = jest.fn(async () => 'should-not-run');
    await expect(withMaterialParseSlot(run)).rejects.toMatchObject({
      name: 'MaterialParseBusyError',
      status: 429,
      code: 'MATERIAL_PARSE_BUSY',
    });
    await expect(withMaterialParseSlot(run)).rejects.toBeInstanceOf(MaterialParseBusyError);
    expect(run).not.toHaveBeenCalled();
    for (const release of held) release();
    await Promise.all(runners);
    expect(getActiveMaterialParseCount()).toBe(0);
  });

  it('任务成功或抛错都会释放槽位', async () => {
    await expect(withMaterialParseSlot(async () => {
      expect(getActiveMaterialParseCount()).toBe(1);
      return 'ok';
    })).resolves.toBe('ok');
    expect(getActiveMaterialParseCount()).toBe(0);

    await expect(withMaterialParseSlot(async () => {
      throw new Error('parse failed');
    })).rejects.toThrow('parse failed');
    expect(getActiveMaterialParseCount()).toBe(0);
  });

  it('release 不会把计数减成负数', () => {
    releaseMaterialParseSlot();
    releaseMaterialParseSlot();
    expect(getActiveMaterialParseCount()).toBe(0);
  });
});
