// F-03：user_sessions 会话有效性校验 / 按 sid 吊销 / 会话 id 预绑定 单测
jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    user_sessions: {
      create: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn()
    }
  }
}));

jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() }
}));

import crypto from 'crypto';
import prisma from '../../../config/database';
import {
  registerUserSession,
  isUserSessionActive,
  revokeUserSessionById
} from '../user-session.service';

const sessions = prisma.user_sessions as unknown as Record<string, jest.Mock>;
const sessionRow = (over: Record<string, unknown> = {}) => ({
  userId: 'user-1',
  revokedAt: null,
  expiresAt: new Date(Date.now() + 60_000),
  tokenVersion: 0,
  ...over
});

describe('F-03：user-session 会话有效性 / 按 sid 吊销', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sessions.create.mockResolvedValue({});
    sessions.findUnique.mockResolvedValue(sessionRow());
    sessions.updateMany.mockResolvedValue({ count: 1 });
  });

  it('registerUserSession：传入 sessionId 时显式作为 user_sessions.id（与 access/refresh 的 sid 绑定）', async () => {
    await registerUserSession('user-1', 'rt-token', 0, 'sid-1');
    const args = sessions.create.mock.calls[0][0];
    expect(args.data.id).toBe('sid-1');
    expect(args.data.tokenHash).toBe(crypto.createHash('sha256').update('rt-token').digest('hex'));
  });

  it('active 会话：归属一致、未吊销、未过期、tokenVersion 一致 → true', async () => {
    await expect(isUserSessionActive('user-1', 'sid-1', 0)).resolves.toBe(true);
  });

  it('已吊销（登出）/ 不存在 / 归属不符 / 已过期 / tokenVersion 不符 → false', async () => {
    sessions.findUnique.mockResolvedValue(null);
    await expect(isUserSessionActive('user-1', 'sid-x', 0)).resolves.toBe(false);
    sessions.findUnique.mockResolvedValue(sessionRow({ revokedAt: new Date() }));
    await expect(isUserSessionActive('user-1', 'sid-1', 0)).resolves.toBe(false);
    sessions.findUnique.mockResolvedValue(sessionRow({ userId: 'user-2' }));
    await expect(isUserSessionActive('user-1', 'sid-1', 0)).resolves.toBe(false);
    sessions.findUnique.mockResolvedValue(sessionRow({ expiresAt: new Date(Date.now() - 1) }));
    await expect(isUserSessionActive('user-1', 'sid-1', 0)).resolves.toBe(false);
    sessions.findUnique.mockResolvedValue(sessionRow({ tokenVersion: 2 }));
    await expect(isUserSessionActive('user-1', 'sid-1', 0)).resolves.toBe(false);
  });

  it('DB 查询异常 fail-closed → false（不放行带 sid 的令牌）', async () => {
    sessions.findUnique.mockRejectedValue(new Error('db down'));
    await expect(isUserSessionActive('user-1', 'sid-1', 0)).resolves.toBe(false);
  });

  it('revokeUserSessionById：仅吊销属于该用户的指定会话，不波及其它设备行', async () => {
    await revokeUserSessionById('sid-1', 'user-1');
    expect(sessions.updateMany).toHaveBeenCalledWith({
      where: { id: 'sid-1', userId: 'user-1', revokedAt: null },
      data: { revokedAt: expect.any(Date) }
    });
  });
});
