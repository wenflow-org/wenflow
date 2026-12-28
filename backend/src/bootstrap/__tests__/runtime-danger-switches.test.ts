/**
 * 危险开关启动硬门（2026-12-08）。
 *
 * 契约有三条，每条都对应一种「文档写了但代码不拦」的失效方式：
 * 1. 生产环境开着阻断档开关 → 必须拒绝启动（此前只靠 ENVIRONMENT_VARIABLES.md 的文字约定）；
 * 2. 非生产环境开着同样的开关 → 不阻断（本地调试正是用途），但要能被上层识别出来记日志；
 * 3. 只认显式开启（`1` / `true`）——留空或 `0` 不能算开，否则 `.env.example` 里的
 *    `SKIP_PERMISSIONS_AUDIT=` 空占位会误判成开着。
 */
import {
  assertDangerSwitchesSafe,
  isSwitchOn,
  scanDangerSwitches,
  GUARD_WEAKENING_SWITCHES,
  BEHAVIOR_SWITCHES,
} from '../runtime-danger-switches';

describe('isSwitchOn', () => {
  it('只认 1 / true（大小写与空白宽容）', () => {
    expect(isSwitchOn('1')).toBe(true);
    expect(isSwitchOn('true')).toBe(true);
    expect(isSwitchOn(' TRUE ')).toBe(true);
    expect(isSwitchOn('0')).toBe(false);
    expect(isSwitchOn('false')).toBe(false);
    expect(isSwitchOn('')).toBe(false);
    expect(isSwitchOn('yes')).toBe(false);
    expect(isSwitchOn(undefined)).toBe(false);
  });
});

describe('scanDangerSwitches', () => {
  it('空环境 → 两档都空', () => {
    const scan = scanDangerSwitches({});
    expect(scan.blocking).toEqual([]);
    expect(scan.behavioral).toEqual([]);
  });

  it('阻断档与行为开关分流，互不串档', () => {
    const scan = scanDangerSwitches({
      SKIP_PERMISSIONS_AUDIT: '1',
      WENFLOW_ALLOW_MULTI_INSTANCE: '1',
      TEACHING_VISUAL_ENABLED: '1',
    });
    expect(scan.blocking.map((item) => item.name)).toEqual([
      'SKIP_PERMISSIONS_AUDIT',
      'WENFLOW_ALLOW_MULTI_INSTANCE',
    ]);
    expect(scan.behavioral.map((item) => item.name)).toEqual(['TEACHING_VISUAL_ENABLED']);
  });

  it('WENFLOW_ALLOW_KEYRING_KEY_REMOVAL 是行为开关，绝不能进入生产阻断档', () => {
    const scan = scanDangerSwitches({ WENFLOW_ALLOW_KEYRING_KEY_REMOVAL: '1' });
    expect(scan.blocking).toEqual([]);
    expect(scan.behavioral.map((item) => item.name)).toEqual(['WENFLOW_ALLOW_KEYRING_KEY_REMOVAL']);
    expect(() => assertDangerSwitchesSafe({ WENFLOW_ALLOW_KEYRING_KEY_REMOVAL: '1' }, 'production')).not.toThrow();
  });

  it('模板空占位（= 空字符串）不算开启', () => {
    const scan = scanDangerSwitches({ SKIP_PERMISSIONS_AUDIT: '' });
    expect(scan.blocking).toEqual([]);
  });
});

describe('assertDangerSwitchesSafe', () => {
  it('生产环境 + 阻断档开关 → 抛错，且错误里列出每个变量的风险', () => {
    expect(() => assertDangerSwitchesSafe(
      { SKIP_PERMISSIONS_AUDIT: '1', KC_PROMOTION_ALLOW_REAL: '1' },
      'production'
    )).toThrow(/SKIP_PERMISSIONS_AUDIT[\s\S]*KC_PROMOTION_ALLOW_REAL/);
  });

  it('生产环境 + 仅行为开关 → 不抛错，原样返回供日志输出', () => {
    const scan = assertDangerSwitchesSafe(
      { TEACHING_VISUAL_ENABLED: '1', TEACHING_PRECHECK_DECISION: '1' },
      'production'
    );
    expect(scan.blocking).toEqual([]);
    expect(scan.behavioral.map((item) => item.name)).toEqual([
      'TEACHING_PRECHECK_DECISION',
      'TEACHING_VISUAL_ENABLED',
    ]);
  });

  it('非生产环境开着阻断档 → 放行（本地调试用途），但开关仍出现在结果里', () => {
    const scan = assertDangerSwitchesSafe({ SKIP_PERMISSIONS_AUDIT: '1' }, 'development');
    expect(scan.blocking.map((item) => item.name)).toEqual(['SKIP_PERMISSIONS_AUDIT']);
  });

  it('阻断档开关置 0 → 生产照常启动', () => {
    expect(() => assertDangerSwitchesSafe({ SKIP_PERMISSIONS_AUDIT: '0' }, 'production')).not.toThrow();
  });
});

describe('清单自身的一致性', () => {
  it('两档变量名不重叠（同一个开关不能既是阻断又是行为开关）', () => {
    const blocking = new Set(GUARD_WEAKENING_SWITCHES.map((item) => item.name));
    const overlap = BEHAVIOR_SWITCHES.filter((item) => blocking.has(item.name));
    expect(overlap).toEqual([]);
  });

  it('每条都写了风险说明（空说明会让启动错误变成「=1」而无上下文）', () => {
    for (const item of [...GUARD_WEAKENING_SWITCHES, ...BEHAVIOR_SWITCHES]) {
      expect(item.risk.trim().length).toBeGreaterThan(8);
    }
  });

  it('变量名不重复', () => {
    const names = [...GUARD_WEAKENING_SWITCHES, ...BEHAVIOR_SWITCHES].map((item) => item.name);
    expect(new Set(names).size).toBe(names.length);
  });
});
