/**
 * 管理端「登录状态」只读接口的底层判定：
 * - name+IP 桶满只算来源受限，不冒充整个账号锁定；
 * - 账号级（跨 IP 累计）才 locked；
 * - 内存清空后仍能用 login_attempts 的窗口失败记录兜底；
 * - merge name/email 两套登录 key。
 */
jest.mock('../../config/database', () => ({
  __esModule: true,
  default: {
    login_attempts: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
    },
  },
}));

import prisma from '../../config/database';
const db = prisma.login_attempts as unknown as {
  findFirst: jest.Mock; findMany: jest.Mock; create: jest.Mock; count: jest.Mock;
};

const {
  recordLoginAttempt,
  resetLoginAttemptsForTests,
  getLoginLockoutStatus,
  mergeLoginLockoutStatuses,
} = require('../login-rate-limit.middleware') as typeof import('../login-rate-limit.middleware');

const NOW = new Date('2026-12-20T10:00:00.000Z');
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(NOW);
  resetLoginAttemptsForTests();
  db.findFirst.mockReset().mockResolvedValue(null);
  db.findMany.mockReset().mockResolvedValue([]);
  db.create.mockClear();
});
afterEach(() => { jest.useRealTimers(); });

describe('getLoginLockoutStatus', () => {
  it('无失败记录：未锁定', async () => {
    const s = await getLoginLockoutStatus('alice');
    expect(s.locked).toBe(false);
    expect(s.accountLocked).toBe(false);
    expect(s.nameIpLocked).toBe(false);
    expect(s.scopes).toEqual([]);
  });

  it('同一个 name+IP 失败 5 次：只报来源 IP 受限，不把整个账号说成已锁', async () => {
    for (let i = 0; i < 5; i += 1) recordLoginAttempt('alice', '10.0.0.1', false);
    const s = await getLoginLockoutStatus('alice');
    expect(s.locked).toBe(false);
    expect(s.accountLocked).toBe(false);
    expect(s.nameIpLocked).toBe(true);
    expect(s.remainingSeconds).toBe(900);
  });

  it('同一账号跨 10 个 IP 各失败一次：账号级锁定', async () => {
    for (let i = 0; i < 10; i += 1) recordLoginAttempt('alice', `10.0.0.${i}`, false);
    const s = await getLoginLockoutStatus('alice');
    expect(s.locked).toBe(true);
    expect(s.accountLocked).toBe(true);
    expect(s.nameIpLocked).toBe(false);
    expect(s.scopes).toContain('user');
    expect(s.remainingSeconds).toBe(900);
  });

  it('内存为空时用 login_attempts 兜底：账号级窗口失败满 10 条 → 已锁定', async () => {
    const rows = Array.from({ length: 10 }, (_, i) => ({
      createdAt: new Date(NOW.getTime() - i * 1000),
      ip: `10.0.1.${i}`,
    }));
    db.findFirst.mockResolvedValue(null);
    db.findMany.mockImplementation(async (args: { where: { scope: string } }) => (args.where.scope === 'user' ? rows : []));
    const s = await getLoginLockoutStatus('after-restart');
    expect(s.locked).toBe(true);
    expect(s.accountLocked).toBe(true);
    expect(s.scopes).toEqual(['user']);
    expect(s.remainingSeconds).toBeGreaterThan(890);
  });

  it('DB 兜底：同 IP 5 条失败只算来源 IP 桶', async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({
      createdAt: new Date(NOW.getTime() - i * 1000),
      ip: '10.0.2.8',
    }));
    db.findMany.mockImplementation(async (args: { where: { scope: string } }) => (args.where.scope === 'user' ? rows : []));
    const s = await getLoginLockoutStatus('ip-only');
    expect(s.locked).toBe(false);
    expect(s.accountLocked).toBe(false);
    expect(s.nameIpLocked).toBe(true);
  });

  it('name 与 email 两套 key 合并，任一账号级锁定即 locked', async () => {
    const one = await getLoginLockoutStatus('one');
    const two = { ...one, accountLocked: true, locked: true, remainingSeconds: 321, scopes: ['user' as const] };
    const merged = mergeLoginLockoutStatuses([one, two]);
    expect(merged.locked).toBe(true);
    expect(merged.accountLocked).toBe(true);
    expect(merged.remainingSeconds).toBe(321);
    expect(merged.scopes).toEqual(['user']);
  });
});
