/**
 * 虚拟日（E4 后端安全原型）— 2026-12-21
 *
 * 背景：12/23 跨日验证用的是临时 x-simulated-now 请求头 + 浏览器 Date 注入（都已移除，未提交），
 * 正常运行时客户端与服务器各取各的时钟，测试/演示账号看不到虚拟日。
 *
 * 本模块把「服务端虚拟日」做成默认关闭、显式开启、仅本地/测试可用的请求级能力：
 * - 开关：NODE_ENV !== 'production' 且 ENABLE_VIRTUAL_DAY=true 才启用（生产无论如何忽略）；
 * - 可选 VIRTUAL_DAY_TOKEN：配置后请求必须带匹配的 x-virtual-day-token，否则视为未授权（fail-open 真实时钟）；
 * - 请求头：
 *     x-virtual-date: YYYY-MM-DD  → 取该应用时区日期当天 10:00 作为业务时刻（与 12/23 手工验证同一口径）
 *     x-virtual-now:  ISO-8601    → 精确时刻（x-virtual-date 优先）
 * - 命中后仅当前请求调用链 runWithSimulatedClock(asOf, next)（AsyncLocalStorage，并发请求互不影响，
 *   不污染真实用户/后台任务）；无头/非法头/未启用一律按真实时钟 fail-open；
 * - 每个 /api 响应带 x-server-now（ISO）与 x-server-date（应用时区 YYYY-MM-DD，取自 core/clock 的 now()，
 *   即当前生效业务时钟）；虚拟日生效时再带 x-virtual-day: 1（非法头 invalid / token 不匹配 token_mismatch）。
 *
 * 客户端同频（设计见报告）：浏览器把用户选择的虚拟日同时用于显示（Date/日期格式化）并随请求发送
 * X-Virtual-Date；收到响应后用 x-server-date 校验/纠正页面展示。本轮只落后端安全原型，前端接线另行排期。
 *
 * 纪律：不写 DB、不建用户状态、不改任何疲劳/学习/难度判定规则——只替换「现在」这一输入，
 * 既有规则（包括压力校验问题与已撤销的疲劳硬闸）原样生效，绝不因虚拟日重新打开任何学习硬闸。
 */
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { now as currentBusinessTime, runWithSimulatedClock } from '../core/clock';
import { dayKeyOf, getAppTimeZone, parseDayKeyStart } from '../services/time/day-boundary';

export type VirtualDayHeaderValue = string | string[] | undefined;

export interface VirtualDayConfig {
  enabled: boolean;
  token: string | null;
  timezone: string;
}

/** 应用时区里的「虚拟日默认时刻」：当天 10:00（与 12/23 手工验证同口径）。 */
export const VIRTUAL_DAY_DEFAULT_HOUR = 10;

export function resolveVirtualDayConfig(env: NodeJS.ProcessEnv = process.env): VirtualDayConfig {
  const token = typeof env.VIRTUAL_DAY_TOKEN === 'string' ? env.VIRTUAL_DAY_TOKEN.trim() : '';
  return {
    enabled: env.NODE_ENV !== 'production' && env.ENABLE_VIRTUAL_DAY === 'true',
    token: token || null,
    timezone: getAppTimeZone(),
  };
}

export type VirtualDayRequestStatus = 'disabled' | 'no_header' | 'invalid' | 'token_mismatch' | 'active';

export interface VirtualDayResolution {
  active: boolean;
  status: VirtualDayRequestStatus;
  /** 生效的业务时刻（仅 active 时非 null）。 */
  asOf: Date | null;
  /** 生效的虚拟日日期键（仅 active 且来自 x-virtual-date 时非 null；x-virtual-now 也可推导）。 */
  dateKey: string | null;
}

function firstHeader(value: VirtualDayHeaderValue): string {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0].trim() : '';
  return typeof value === 'string' ? value.trim() : '';
}

function tokensMatch(expected: string, provided: string): boolean {
  if (!provided) return false;
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(provided, 'utf8').digest();
  return timingSafeEqual(a, b);
}

function parseIsoInstant(raw: string): Date | null {
  if (!raw) return null;
  // 必须带时区（Z 或 ±HH:MM），避免把无时区字符串按服务器本地时区随意解释。
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return null;
  const date = new Date(raw);
  return Number.isFinite(date.getTime()) ? date : null;
}

function parseVirtualDateKey(raw: string, timezone: string): { asOf: Date; dateKey: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!match) return null;
  const dateKey = raw;
  const start = parseDayKeyStart(dateKey, timezone);
  if (!start || !Number.isFinite(start.getTime())) return null;
  // parseDayKeyStart 对非法日期会回落/抛错由调用方兜底；这里再确认日键往返一致。
  try {
    if (dayKeyOf(start, timezone) !== dateKey) return null;
  } catch {
    return null;
  }
  const asOf = new Date(start.getTime() + VIRTUAL_DAY_DEFAULT_HOUR * 3600 * 1000);
  return { asOf, dateKey };
}

/** 纯函数：请求头 + 配置 → 本次请求是否启用虚拟日、虚拟时刻是什么。 */
export function resolveVirtualDayClock(
  headers: Pick<IncomingHttpHeaders, 'x-virtual-date' | 'x-virtual-now' | 'x-virtual-day-token'> | Record<string, unknown>,
  config: VirtualDayConfig,
): VirtualDayResolution {
  if (!config.enabled) return { active: false, status: 'disabled', asOf: null, dateKey: null };
  const get = (name: string): string => firstHeader((headers as Record<string, VirtualDayHeaderValue>)[name]);
  const rawDate = get('x-virtual-date');
  const rawNow = get('x-virtual-now');
  const rawToken = get('x-virtual-day-token');
  if (config.token && !tokensMatch(config.token, rawToken)) {
    // 未授权请求即使带了日期头也不生效；避免通过错误信息区分「未带 token」与「token 错误」。
    return { active: false, status: rawDate || rawNow ? 'token_mismatch' : 'no_header', asOf: null, dateKey: null };
  }
  if (!rawDate && !rawNow) return { active: false, status: 'no_header', asOf: null, dateKey: null };
  if (rawDate) {
    const parsed = parseVirtualDateKey(rawDate, config.timezone);
    if (!parsed) return { active: false, status: 'invalid', asOf: null, dateKey: null };
    return { active: true, status: 'active', asOf: parsed.asOf, dateKey: parsed.dateKey };
  }
  const instant = parseIsoInstant(rawNow);
  if (!instant) return { active: false, status: 'invalid', asOf: null, dateKey: null };
  let dateKey: string | null = null;
  try {
    dateKey = dayKeyOf(instant, config.timezone);
  } catch {
    dateKey = null;
  }
  return { active: true, status: 'active', asOf: instant, dateKey };
}

function setServerClockHeaders(
  res: { setHeader: (name: string, value: string) => void },
  resolution: VirtualDayResolution,
  timezone: string,
): void {
  const instant = currentBusinessTime();
  res.setHeader('x-server-now', instant.toISOString());
  let dateKey = '';
  try {
    dateKey = dayKeyOf(instant, timezone);
  } catch {
    dateKey = instant.toISOString().slice(0, 10);
  }
  res.setHeader('x-server-date', dateKey);
  /* 2026-12-21：管理端时间显示统一按应用时区（概览/成本原本已是），前端用该头格式化日志/安全等页；
     没有这个头时日志页会回退浏览器本地，出现同一时刻 PST/上海 混排。 */
  res.setHeader('x-server-timezone', timezone);
  if (resolution.active) {
    res.setHeader('x-virtual-day', '1');
    if (resolution.dateKey) res.setHeader('x-virtual-date', resolution.dateKey);
  } else if (resolution.status === 'invalid' || resolution.status === 'token_mismatch') {
    res.setHeader('x-virtual-day', resolution.status);
  }
}

type NextFn = (error?: unknown) => void;

export interface VirtualDayResponseLike {
  setHeader: (name: string, value: string) => void;
}

/**
 * Express 中间件工厂。只对 /api 请求生效（其他路径直接 next，不碰响应头/时钟）。
 * 必须在路由与异步处理开始前挂载（http-app 在 CORS 之后、限流/路由之前挂载）。
 */
export function createVirtualDayMiddleware(config: VirtualDayConfig = resolveVirtualDayConfig()) {
  return function virtualDayMiddleware(
    req: { path?: string; originalUrl?: string; headers: Record<string, VirtualDayHeaderValue> },
    res: VirtualDayResponseLike,
    next: NextFn,
  ): void {
    const requestPath = req.path || req.originalUrl || '';
    if (!requestPath.startsWith('/api')) {
      next();
      return;
    }
    const resolution = resolveVirtualDayClock(req.headers, config);
    if (resolution.active && resolution.asOf) {
      runWithSimulatedClock(resolution.asOf, () => {
        setServerClockHeaders(res, resolution, config.timezone);
        next();
      });
      return;
    }
    setServerClockHeaders(res, resolution, config.timezone);
    next();
  };
}

/** 客户端若要读取这些响应头，需要 CORS expose；供 http-app 统一引用。 */
export const VIRTUAL_DAY_REQUEST_HEADERS = ['X-Virtual-Date', 'X-Virtual-Now', 'X-Virtual-Day-Token'] as const;
export const VIRTUAL_DAY_RESPONSE_HEADERS = ['X-Server-Now', 'X-Server-Date', 'X-Server-Timezone', 'X-Virtual-Day', 'X-Virtual-Date'] as const;

export type VirtualDayOutgoingHeaders = OutgoingHttpHeaders;
