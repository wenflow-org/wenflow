/**
 * auth-cookie 性质测试（fast-check）
 *
 * 这个模块是两条认证链路的取 token 入口（auth.middleware 的 user/admin、admin.middleware）。
 * 它出错不会抛异常，只会**读到错误的身份**——所以性质都围绕「类型不串门」：
 *  - user 与 admin 的 Cookie 名永不相等（否则后端会把管理员会话当普通用户收下）；
 *  - resolveAuthToken 只读自己这一型的 Cookie，不因另一型存在而返回它；
 *  - Authorization: Bearer 优先于 Cookie（升级路径：老前端只带 header，新前端只带 cookie）；
 *  - 空/非字符串/空白 cookie 一律视为「没有」，不返回空串或 undefined 之外的东西；
 *  - 写入的 Cookie 恒为 HttpOnly + SameSite=strict + path=/（前端 JS 读不到 token）。
 *
 * 2026-12-05 新增：此前该模块零测试覆盖。
 */
import fc from 'fast-check';
import type { Request, Response } from 'express';
import {
  ADMIN_AUTH_COOKIE,
  USER_AUTH_COOKIE,
  USER_REFRESH_COOKIE,
  clearAuthCookie,
  getAuthCookieName,
  resolveAuthToken,
  resolveRefreshToken,
  setAuthCookie,
} from '../auth-cookie';
import type { SessionTokenType } from '../session-token';

/** 只实现被测代码用到的三样：headers / cookies / cookie()。 */
const req = (init: { authorization?: string; cookies?: Record<string, unknown> } = {}): Request =>
  ({ headers: init.authorization === undefined ? {} : { authorization: init.authorization }, cookies: init.cookies }) as unknown as Request;

const recordingRes = () => {
  const calls: { name: string; value: string; opts: Record<string, unknown> }[] = [];
  const res = {
    cookie: (name: string, value: string, opts: Record<string, unknown>) => {
      calls.push({ name, value, opts });
      return res;
    },
  };
  return { res: res as unknown as Response, calls };
};

const TOKEN_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-';
const token = fc.string({ unit: fc.constantFrom(...TOKEN_CHARS), minLength: 1, maxLength: 40 });
const tokenType = fc.constantFrom<SessionTokenType>('user', 'admin');

describe('auth-cookie · 性质', () => {
  it('user 与 admin 的 Cookie 名永不相等（串名就是把管理员会话当用户收下）', () => {
    const names = new Set([USER_AUTH_COOKIE, ADMIN_AUTH_COOKIE, USER_REFRESH_COOKIE]);
    expect(names.size).toBe(3);
    expect(getAuthCookieName('user')).not.toBe(getAuthCookieName('admin'));
  });

  it('getAuthCookieName 对每一型都稳定返回同一个名字（幂等、无副作用）', () => {
    fc.assert(
      fc.property(tokenType, (type) => {
        expect(getAuthCookieName(type)).toBe(getAuthCookieName(type));
        expect(getAuthCookieName(type)).toBe(type === 'admin' ? ADMIN_AUTH_COOKIE : USER_AUTH_COOKIE);
      }),
      { numRuns: 20 },
    );
  });

  it('resolveAuthToken 只读自己这一型的 Cookie：另一型存在也不返回它', () => {
    fc.assert(
      fc.property(tokenType, token, token, (type, mine, other) => {
        fc.pre(mine !== other);
        const otherType: SessionTokenType = type === 'admin' ? 'user' : 'admin';
        const request = req({ cookies: { [getAuthCookieName(type)]: mine, [getAuthCookieName(otherType)]: other } });
        expect(resolveAuthToken(request, type)).toBe(mine);
      }),
      { numRuns: 200 },
    );
  });

  it('两种 Cookie 都在、但请求的是另一型时，不会串读到对方的 token', () => {
    fc.assert(
      fc.property(token, token, (userToken, adminToken) => {
        fc.pre(userToken !== adminToken);
        const request = req({ cookies: { [USER_AUTH_COOKIE]: userToken, [ADMIN_AUTH_COOKIE]: adminToken } });
        expect(resolveAuthToken(request, 'user')).toBe(userToken);
        expect(resolveAuthToken(request, 'admin')).toBe(adminToken);
      }),
      { numRuns: 200 },
    );
  });

  it('Authorization: Bearer 优先于 Cookie（header 是升级前的老路径）', () => {
    fc.assert(
      fc.property(tokenType, token, token, (type, headerToken, cookieToken) => {
        fc.pre(headerToken !== cookieToken);
        const request = req({
          authorization: `Bearer ${headerToken}`,
          cookies: { [getAuthCookieName(type)]: cookieToken },
        });
        expect(resolveAuthToken(request, type)).toBe(headerToken);
      }),
      { numRuns: 200 },
    );
  });

  it('非 Bearer 的 Authorization 头不被当成 token（且回退 Cookie）', () => {
    fc.assert(
      fc.property(tokenType, token, fc.constantFrom('Basic', 'bearer', 'Token', 'JWT', ''), (type, cookieToken, scheme) => {
        const request = req({ authorization: `${scheme} abc.def`, cookies: { [getAuthCookieName(type)]: cookieToken } });
        expect(resolveAuthToken(request, type)).toBe(cookieToken);
      }),
      { numRuns: 100 },
    );
  });

  it('空串 / 非字符串 / 缺失 cookie 一律视为没有（不返回空串）', () => {
    fc.assert(
      fc.property(tokenType, fc.oneof(fc.constant(''), fc.integer(), fc.constant(null), fc.constant({}), fc.constant([])), (type, junk) => {
        const request = req({ cookies: { [getAuthCookieName(type)]: junk } });
        expect(resolveAuthToken(request, type)).toBeUndefined();
      }),
      { numRuns: 60 },
    );

    expect(resolveAuthToken(req(), 'user')).toBeUndefined();
    expect(resolveAuthToken(req({ cookies: {} }), 'admin')).toBeUndefined();
    // 头是裸 "Bearer "（空 token）时不应返回空串，而应回退 Cookie
    expect(resolveAuthToken(req({ authorization: 'Bearer ' }), 'user')).toBeUndefined();
  });

  it('修复回归：裸 Bearer 不返回空串，且仍回退到 Cookie', () => {
    fc.assert(
      fc.property(tokenType, token, (type, cookieToken) => {
        const request = req({ authorization: 'Bearer ', cookies: { [getAuthCookieName(type)]: cookieToken } });
        // 修前返回 ''（依赖调用方的 `!token` 兜住）；修后视为「没提供」，回退 Cookie
        expect(resolveAuthToken(request, type)).toBe(cookieToken);
      }),
      { numRuns: 100 },
    );
    // 没有任何 Cookie 时就是「没有」，不是空串
    expect(resolveAuthToken(req({ authorization: 'Bearer ' }), 'admin')).toBeUndefined();
  });

  it('refresh token 与访问 token 互不串读', () => {
    fc.assert(
      fc.property(token, token, (refreshToken, accessToken) => {
        fc.pre(refreshToken !== accessToken);
        const request = req({ cookies: { [USER_REFRESH_COOKIE]: refreshToken, [USER_AUTH_COOKIE]: accessToken } });
        expect(resolveRefreshToken(request)).toBe(refreshToken);
        // resolveAuthToken 不会把 refresh token 当成访问凭据
        expect(resolveAuthToken(request, 'user')).toBe(accessToken);
      }),
      { numRuns: 200 },
    );
  });

  it('写 Cookie 恒为 HttpOnly + SameSite=strict + path=/（前端 JS 读不到 token）', () => {
    fc.assert(
      fc.property(tokenType, token, fc.oneof(fc.constant(null), fc.nat({ max: 1e9 })), (type, value, maxAgeMs) => {
        const { res, calls } = recordingRes();
        setAuthCookie(res, value, type, maxAgeMs);

        expect(calls).toHaveLength(1);
        const [call] = calls;
        expect(call.name).toBe(getAuthCookieName(type));
        expect(call.value).toBe(value);
        expect(call.opts.httpOnly).toBe(true);
        expect(call.opts.sameSite).toBe('strict');
        expect(call.opts.path).toBe('/');
        // maxAgeMs=null → 会话 Cookie（不写 maxAge）
        if (maxAgeMs === null) expect('maxAge' in call.opts).toBe(false);
        else expect(call.opts.maxAge).toBe(maxAgeMs);
      }),
      { numRuns: 200 },
    );
  });

  it('clearAuthCookie 用与写时相同的属性清除（否则浏览器留不下删除指令）', () => {
    fc.assert(
      fc.property(tokenType, (type) => {
        const cleared: { name: string; opts: Record<string, unknown> }[] = [];
        const res = {
          clearCookie: (name: string, opts: Record<string, unknown>) => {
            cleared.push({ name, opts });
            return res;
          },
        } as unknown as Response;

        clearAuthCookie(res, type);

        expect(cleared).toHaveLength(1);
        expect(cleared[0].name).toBe(getAuthCookieName(type));
        // path 必须一致，否则浏览器上会同时留着两条同名不同 path 的 Cookie
        expect(cleared[0].opts.path).toBe('/');
        expect(cleared[0].opts.httpOnly).toBe(true);
      }),
      { numRuns: 20 },
    );
  });
});
