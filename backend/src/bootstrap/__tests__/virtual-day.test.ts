/**
 * E4 虚拟日后端安全原型测试（不连 DB）：
 * - 默认关闭 / 生产强制关闭 / token 不匹配 / 非法头 → fail-open 真实时钟；
 * - x-virtual-date:YYYY-MM-DD → 应用时区当天 10:00；x-virtual-now:ISO → 精确时刻；
 * - 仅当前请求调用链注入模拟时钟（并发隔离）；响应带 x-server-now/date，虚拟日生效带 x-virtual-day:1；
 * - http-app 已挂载（/api 生效、/health 不受影响）。
 */
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  createVirtualDayMiddleware,
  resolveVirtualDayClock,
  resolveVirtualDayConfig,
  VIRTUAL_DAY_DEFAULT_HOUR,
  type VirtualDayConfig,
} from '../virtual-day';
import { now } from '../../core/clock';
import { dayKeyOf, getAppTimeZone, parseDayKeyStart } from '../../services/time/day-boundary';
import { createHttpApp } from '../http-app';
import { ApplicationLifecycle } from '../../services/platform/application-lifecycle.service';
import type { ReadinessService, ReadinessResult } from '../../services/platform/readiness.service';

function enabledConfig(overrides: Partial<VirtualDayConfig> = {}): VirtualDayConfig {
  return { enabled: true, token: null, timezone: getAppTimeZone(), ...overrides };
}

describe('resolveVirtualDayConfig', () => {
  it('默认关闭；仅非生产 + ENABLE_VIRTUAL_DAY=true 才启用', () => {
    expect(resolveVirtualDayConfig({}).enabled).toBe(false);
    expect(resolveVirtualDayConfig({ ENABLE_VIRTUAL_DAY: 'true' } as NodeJS.ProcessEnv).enabled).toBe(true);
    expect(resolveVirtualDayConfig({ ENABLE_VIRTUAL_DAY: '1' } as NodeJS.ProcessEnv).enabled).toBe(false);
    expect(resolveVirtualDayConfig({ ENABLE_VIRTUAL_DAY: 'true', NODE_ENV: 'production' } as NodeJS.ProcessEnv).enabled).toBe(false);
    expect(resolveVirtualDayConfig({ ENABLE_VIRTUAL_DAY: 'true', NODE_ENV: 'development', VIRTUAL_DAY_TOKEN: '  secret  ' } as NodeJS.ProcessEnv).token).toBe('secret');
  });
});

describe('resolveVirtualDayClock（纯函数）', () => {
  const tz = getAppTimeZone();

  it('未启用 → disabled，忽略任何头', () => {
    const r = resolveVirtualDayClock({ 'x-virtual-date': '2026-12-23' }, { enabled: false, token: null, timezone: tz });
    expect(r).toEqual({ active: false, status: 'disabled', asOf: null, dateKey: null });
  });

  it('无头 → no_header', () => {
    const r = resolveVirtualDayClock({}, enabledConfig());
    expect(r.active).toBe(false);
    expect(r.status).toBe('no_header');
  });

  it('x-virtual-date → 应用时区当天 10:00', () => {
    const r = resolveVirtualDayClock({ 'x-virtual-date': '2026-12-23' }, enabledConfig());
    expect(r.active).toBe(true);
    expect(r.status).toBe('active');
    expect(r.dateKey).toBe('2026-12-23');
    const expected = new Date(parseDayKeyStart('2026-12-23', tz).getTime() + VIRTUAL_DAY_DEFAULT_HOUR * 3600 * 1000);
    expect(r.asOf!.toISOString()).toBe(expected.toISOString());
    expect(dayKeyOf(r.asOf!, tz)).toBe('2026-12-23');
  });

  it('x-virtual-now 精确 ISO；无时区的串视为非法', () => {
    const ok = resolveVirtualDayClock({ 'x-virtual-now': '2026-12-23T10:00:00+08:00' }, enabledConfig());
    expect(ok.active).toBe(true);
    expect(ok.asOf!.toISOString()).toBe('2026-12-23T02:00:00.000Z');
    expect(ok.dateKey).toBe('2026-12-23');

    const noTz = resolveVirtualDayClock({ 'x-virtual-now': '2026-12-23T10:00:00' }, enabledConfig());
    expect(noTz.active).toBe(false);
    expect(noTz.status).toBe('invalid');
  });

  it('x-virtual-date 优先于 x-virtual-now', () => {
    const r = resolveVirtualDayClock({ 'x-virtual-date': '2026-12-23', 'x-virtual-now': '2026-12-24T00:00:00Z' }, enabledConfig());
    expect(r.dateKey).toBe('2026-12-23');
  });

  it('非法日期（13 月 / 2 月 30 日）→ invalid（不抛出）', () => {
    for (const bad of ['2026-13-01', '2026-02-30', '2026-12-23T10:00:00Z', '20261223', '']) {
      const r = resolveVirtualDayClock({ 'x-virtual-date': bad }, enabledConfig());
      expect(r.active).toBe(false);
      expect(['invalid', 'no_header']).toContain(r.status);
    }
  });

  it('配置 token 后必须匹配 x-virtual-day-token，否则 fail-open', () => {
    const config = enabledConfig({ token: 's3cret' });
    const missing = resolveVirtualDayClock({ 'x-virtual-date': '2026-12-23' }, config);
    expect(missing.active).toBe(false);
    expect(missing.status).toBe('token_mismatch');
    const wrong = resolveVirtualDayClock({ 'x-virtual-date': '2026-12-23', 'x-virtual-day-token': 'nope' }, config);
    expect(wrong.active).toBe(false);
    expect(wrong.status).toBe('token_mismatch');
    const ok = resolveVirtualDayClock({ 'x-virtual-date': '2026-12-23', 'x-virtual-day-token': 's3cret' }, config);
    expect(ok.active).toBe(true);
  });
});

async function withServer<T>(app: express.Express, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    return await fn('http://127.0.0.1:' + port);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function buildMiniApp(config: VirtualDayConfig): express.Express {
  const app = express();
  app.use(createVirtualDayMiddleware(config));
  app.get('/api/clock', (_req, res) => {
    const current = now();
    res.json({ now: current.toISOString(), date: dayKeyOf(current, config.timezone) });
  });
  app.get('/not-api', (_req, res) => res.json({ ok: true }));
  return app;
}

describe('createVirtualDayMiddleware（真实 express + 临时端口）', () => {
  it('启用 + x-virtual-date → 路由内 core/clock 看到虚拟时刻，响应头同频', async () => {
    const config = enabledConfig();
    const app = buildMiniApp(config);
    await withServer(app, async (base) => {
      const res = await fetch(base + '/api/clock', { headers: { 'x-virtual-date': '2026-12-23' } });
      const body = (await res.json()) as { now: string; date: string };
      expect(res.status).toBe(200);
      expect(body.now).toBe('2026-12-23T02:00:00.000Z');
      expect(body.date).toBe('2026-12-23');
      expect(res.headers.get('x-virtual-day')).toBe('1');
      expect(res.headers.get('x-server-date')).toBe('2026-12-23');
      expect(res.headers.get('x-server-now')).toBe('2026-12-23T02:00:00.000Z');
      // 2026-12-21：管理端执行日志/安全页据此按应用时区格式化并标注（不再回退浏览器 PST）
      expect(res.headers.get('x-server-timezone')).toBe(config.timezone);
    });
  });

  it('无头请求在虚拟日启用时仍走真实时钟（响应头有 server date，不带 x-virtual-day）', async () => {
    const config = enabledConfig();
    const app = buildMiniApp(config);
    await withServer(app, async (base) => {
      const before = Date.now();
      const res = await fetch(base + '/api/clock');
      const body = (await res.json()) as { now: string; date: string };
      const after = Date.now();
      const actual = new Date(body.now).getTime();
      expect(actual).toBeGreaterThanOrEqual(before - 1000);
      expect(actual).toBeLessThanOrEqual(after + 1000);
      expect(res.headers.get('x-virtual-day')).toBeNull();
      expect(res.headers.get('x-server-date')).toBe(dayKeyOf(new Date(body.now), config.timezone));
    });
  });

  it('非法头 → fail-open 真实时钟 + x-virtual-day: invalid', async () => {
    const app = buildMiniApp(enabledConfig());
    await withServer(app, async (base) => {
      const res = await fetch(base + '/api/clock', { headers: { 'x-virtual-date': '2026-02-30' } });
      const body = (await res.json()) as { now: string };
      expect(Math.abs(new Date(body.now).getTime() - Date.now())).toBeLessThan(60000);
      expect(res.headers.get('x-virtual-day')).toBe('invalid');
      expect(res.headers.get('x-server-date')).not.toBe('2026-02-30');
    });
  });

  it('未启用时忽略日期头，且不带 x-virtual-day', async () => {
    const app = buildMiniApp({ enabled: false, token: null, timezone: getAppTimeZone() });
    await withServer(app, async (base) => {
      const res = await fetch(base + '/api/clock', { headers: { 'x-virtual-date': '2026-12-23' } });
      const body = (await res.json()) as { now: string };
      expect(Math.abs(new Date(body.now).getTime() - Date.now())).toBeLessThan(60000);
      expect(res.headers.get('x-virtual-day')).toBeNull();
      expect(res.headers.get('x-server-now')).toBeTruthy();
    });
  });

  it('并发隔离：虚拟日请求与真实时钟请求同时进行互不影响', async () => {
    const app = buildMiniApp(enabledConfig());
    await withServer(app, async (base) => {
      const [virtual, real] = await Promise.all([
        fetch(base + '/api/clock', { headers: { 'x-virtual-date': '2026-12-23' } }).then((r) => r.json() as Promise<{ now: string }>),
        fetch(base + '/api/clock').then((r) => r.json() as Promise<{ now: string }>),
        fetch(base + '/api/clock', { headers: { 'x-virtual-date': '2026-12-24' } }).then((r) => r.json() as Promise<{ now: string }>),
      ]);
      expect(virtual.now).toBe('2026-12-23T02:00:00.000Z');
      // 真实时钟请求仍是当前真实时间（不是任何虚拟日时刻）
      expect(Math.abs(new Date(real.now).getTime() - Date.now())).toBeLessThan(60000);
      expect(real.now).not.toBe('2026-12-23T02:00:00.000Z');
    });
  });

  it('非 /api 路径不注入虚拟时钟、不设时钟响应头', async () => {
    const app = buildMiniApp(enabledConfig());
    await withServer(app, async (base) => {
      const res = await fetch(base + '/not-api', { headers: { 'x-virtual-date': '2026-12-23' } });
      expect(res.headers.get('x-server-now')).toBeNull();
      expect(res.headers.get('x-virtual-day')).toBeNull();
    });
  });

  it('token 不匹配 → 不生效并标 token_mismatch；匹配才生效', async () => {
    const app = buildMiniApp(enabledConfig({ token: 's3cret' }));
    await withServer(app, async (base) => {
      const denied = await fetch(base + '/api/clock', { headers: { 'x-virtual-date': '2026-12-23', 'x-virtual-day-token': 'wrong' } });
      const deniedBody = (await denied.json()) as { now: string };
      expect(denied.headers.get('x-virtual-day')).toBe('token_mismatch');
      expect(Math.abs(new Date(deniedBody.now).getTime() - Date.now())).toBeLessThan(60000);
      const ok = await fetch(base + '/api/clock', { headers: { 'x-virtual-date': '2026-12-23', 'x-virtual-day-token': 's3cret' } });
      const okBody = (await ok.json()) as { now: string };
      expect(ok.headers.get('x-virtual-day')).toBe('1');
      expect(okBody.now).toBe('2026-12-23T02:00:00.000Z');
    });
  });
});

describe('http-app 已挂载虚拟日中间件（默认关闭零影响；开启后 /api 生效）', () => {
  const ALL_OK: ReadinessResult = {
    ready: true,
    checks: { mainDatabase: 'ok', systemDatabase: 'ok', telemetryDatabase: 'ok', migrations: 'ok', corePrompts: 'ok', aiConfiguration: 'ok', fieldRouting: 'ok', gatewayRegistry: 'ok' },
  };
  const originalEnable = process.env.ENABLE_VIRTUAL_DAY;
  const originalToken = process.env.VIRTUAL_DAY_TOKEN;
  afterEach(() => {
    if (originalEnable === undefined) delete process.env.ENABLE_VIRTUAL_DAY;
    else process.env.ENABLE_VIRTUAL_DAY = originalEnable;
    if (originalToken === undefined) delete process.env.VIRTUAL_DAY_TOKEN;
    else process.env.VIRTUAL_DAY_TOKEN = originalToken;
  });

  function appWithClockRoute(): express.Express {
    const lifecycle = new ApplicationLifecycle();
    lifecycle.markReady();
    const app = createHttpApp({ lifecycle, readinessService: { check: jest.fn().mockResolvedValue(ALL_OK) } as unknown as ReadinessService });
    app.get('/api/__virtual_day_clock', (_req, res) => {
      res.json({ now: now().toISOString(), date: dayKeyOf(now(), getAppTimeZone()) });
    });
    return app;
  }

  it('默认未开 ENABLE_VIRTUAL_DAY → 日期头被忽略（正常运行时真实日期）', async () => {
    delete process.env.ENABLE_VIRTUAL_DAY;
    const app = appWithClockRoute();
    await withServer(app, async (base) => {
      const res = await fetch(base + '/api/__virtual_day_clock', { headers: { 'x-virtual-date': '2026-12-23' } });
      const body = (await res.json()) as { now: string };
      expect(Math.abs(new Date(body.now).getTime() - Date.now())).toBeLessThan(60000);
      expect(res.headers.get('x-virtual-day')).toBeNull();
      expect(res.headers.get('x-server-now')).toBeTruthy();
      expect(res.headers.get('x-server-date')).toBe(dayKeyOf(new Date(body.now), getAppTimeZone()));
    });
  });

  it('开启 ENABLE_VIRTUAL_DAY → /api 路由拿到 12/23 虚拟时刻；/health 不受影响', async () => {
    process.env.ENABLE_VIRTUAL_DAY = 'true';
    delete process.env.VIRTUAL_DAY_TOKEN;
    const app = appWithClockRoute();
    await withServer(app, async (base) => {
      const res = await fetch(base + '/api/__virtual_day_clock', { headers: { 'x-virtual-date': '2026-12-23' } });
      const body = (await res.json()) as { now: string; date: string };
      expect(body).toEqual({ now: '2026-12-23T02:00:00.000Z', date: '2026-12-23' });
      expect(res.headers.get('x-virtual-day')).toBe('1');
      const health = await fetch(base + '/health', { headers: { 'x-virtual-date': '2026-12-23' } });
      expect(health.status).toBe(200);
      expect(health.headers.get('x-server-now')).toBeNull();
    });
  });
});
