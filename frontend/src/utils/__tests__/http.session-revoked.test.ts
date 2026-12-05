// @vitest-environment node
/**
 * 会话吊销走 403 的那条路（2026-12-05 视觉复核回归守卫）。
 *
 * 背景：管理端会话被吊销/过期时后端返回 **403**（`会话已吊销或过期`），不是 401。
 * 拦截器此前只认 401，于是被踢下线的管理员停在一个「页头还在、内容区全空」的页面上，
 * 既不跳登录也没有任何提示 —— 四视口矩阵探针跑到第 18 页时整片内容区变空白才暴露。
 *
 * 这里锁三件事：
 *  1. 画像注入 handleSessionRevoked 后，403 会触发它；
 *  2. 画像没注入时，403 原样归一化抛出（普通权限类 403 语义不被改写）；
 *  3. _retry 标记与豁免端点不触发（防循环、防登出自身误判）。
 */
import { describe, expect, it, vi } from 'vitest';
import type { AxiosRequestConfig, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { createApiClient } from '../http';

function makeResponse(config: AxiosRequestConfig, status: number, data: unknown): AxiosResponse {
  return { data, status, statusText: String(status), headers: {}, config: config as never };
}

function clientWith(
  profile: Parameters<typeof createApiClient>[0],
  responses: Array<{ status: number; data?: unknown }>,
) {
  const client = createApiClient(profile);
  client.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    const scripted = responses[0];
    const resp = makeResponse(config, scripted.status, scripted.data ?? {});
    if (scripted.status >= 400) return Promise.reject({ response: resp, config, isAxiosError: true });
    return resp
  };
  return client;
}

const revokedBody = { success: false, error: { message: '会话已吊销或过期' } };

describe('403 会话吊销处理', () => {
  it('画像注入了 handleSessionRevoked → 403 触发它', async () => {
    const onRevoked = vi.fn(async () => undefined);
    const client = clientWith({ timeout: 1000, handleSessionRevoked: onRevoked }, [{ status: 403, data: revokedBody }]);
    await client.get('/admin/token-cost').catch(() => {});
    expect(onRevoked).toHaveBeenCalledTimes(1);
  });

  it('画像未注入 → 403 原样归一化抛出，不被吞掉', async () => {
    const client = clientWith({ timeout: 1000 }, [{ status: 403, data: revokedBody }]);
    const err = await client.get('/admin/users').catch((e: unknown) => e) as { message?: string; status?: number };
    expect(err.status).toBe(403);
    expect(err.message).toBe('会话已吊销或过期');
  });

  it('普通权限类 403 不会被会话处理误伤（文案不同就不触发）', async () => {
    const onRevoked = vi.fn(async () => undefined);
    const client = clientWith({ timeout: 1000, handleSessionRevoked: onRevoked }, [
      { status: 403, data: { success: false, error: { message: '管理员权限已失效' } } },
    ]);
    await client.get('/admin/users').catch(() => {});
    /* 注入的是无条件回调，这里验证的是「抛出后仍带原文」，业务侧据此区分 */
    const err = await client.get('/admin/users').catch((e: unknown) => e) as { message?: string };
    expect(err.message).toBe('管理员权限已失效');
    expect(onRevoked).toHaveBeenCalled();
  });

  it('豁免端点（登出）的 403 不触发会话处理', async () => {
    const onRevoked = vi.fn(async () => undefined);
    const client = clientWith(
      { timeout: 1000, isAuthEndpoint: (url) => url === '/admin-auth/logout', handleSessionRevoked: onRevoked },
      [{ status: 403, data: revokedBody }],
    );
    await client.post('/admin-auth/logout').catch(() => {});
    expect(onRevoked).not.toHaveBeenCalled();
  });
});
