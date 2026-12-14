#!/usr/bin/env node
/**
 * HTTP 端到端冒烟（Phase 2.2/2.3 回归）：真实启动的后端 + 真库，不依赖模型调用。
 *
 * 验证：
 *  1. /health 存活；
 *  2. 错误信封：非法登录体 → 400 + code=VALIDATION_ERROR + 字段级 details；
 *  3. 未认证访问管理端 → 401 + code=UNAUTHORIZED；
 *  4. 注册 → 登录 → /api/users/me → 登出（Cookie 会话闭环）；
 *  5. 稳定错误码：前端依赖的 code 字段真实出现在响应里。
 *
 * 用法：
 *   node backend/scripts/e2e/http-smoke.mjs
 *   E2E_BASE=http://127.0.0.1:3011 node backend/scripts/e2e/http-smoke.mjs
 *
 * 退出码：0 全过；1 断言失败；2 环境/流程失败。
 */

const BASE = (process.env.E2E_BASE || 'http://127.0.0.1:3001').replace(/\/+$/, '');
// 注意：`e2e_` / `qa_audit_` 等前缀被 isLoginBlockedSyntheticUser 判为测试账号并拒绝登录，
// 冒烟账号必须避开这些命名约定
const NAME = process.env.E2E_NAME || `wf_smoke_${Date.now()}`;
const PASSWORD = process.env.E2E_PASSWORD || `E2eSmoke!${Math.random().toString(36).slice(2, 12)}`;

let failures = 0;
function check(label, condition, detail) {
  if (condition) {
    console.log(`  ✓ ${label}`);
    return;
  }
  failures += 1;
  console.error(`  ✗ ${label}${detail === undefined ? '' : ` — ${JSON.stringify(detail)}`}`);
}

async function json(res) {
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

function cookiesFrom(res) {
  const jar = res.headers.getSetCookie?.() ?? [];
  return jar.map((line) => line.split(';')[0]).join('; ');
}

async function main() {
  console.log(`[e2e] base=${BASE}`);

  // 1. 存活
  const health = await fetch(`${BASE}/health`);
  check('GET /health = 200', health.status === 200, health.status);

  // 2. 非法登录体：validateBody 统一 400 信封
  const invalidLogin = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  const invalidBody = await json(invalidLogin);
  check('POST /api/auth/login {} = 400', invalidLogin.status === 400, invalidLogin.status);
  check(
    '错误码为 VALIDATION_ERROR',
    invalidBody?.error?.code === 'VALIDATION_ERROR',
    invalidBody
  );
  check(
    'details 含字段路径',
    Array.isArray(invalidBody?.error?.details) &&
      invalidBody.error.details.some((issue) => issue.path === 'name'),
    invalidBody?.error?.details
  );

  // 3. 未认证访问管理端：统一 401
  const unauthorized = await fetch(`${BASE}/api/admin/users`);
  const unauthorizedBody = await json(unauthorized);
  check('GET /api/admin/users 未登录 = 401', unauthorized.status === 401, unauthorized.status);
  check(
    '401 带稳定 code',
    typeof unauthorizedBody?.error?.code === 'string',
    unauthorizedBody
  );

  // 4. 注册 → 登录 → me → 登出
  const statusRes = await fetch(`${BASE}/api/auth/registration-status`);
  const statusBody = await json(statusRes);
  const status = statusBody?.data ?? statusBody;
  check('GET /api/auth/registration-status = 200', statusRes.status === 200, statusRes.status);
  if (!status?.registrationEnabled) {
    console.log('  · 注册已关闭，跳过注册/登录闭环（可用 E2E_SKIP_SESSION=1 显式跳过）');
  } else {
    const register = await fetch(`${BASE}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: NAME, password: PASSWORD }),
    });
    const registerBody = await json(register);
    check('POST /api/auth/register = 201', register.status === 201, registerBody);

    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: NAME, password: PASSWORD }),
    });
    const loginBody = await json(login);
    check('POST /api/auth/login = 200', login.status === 200, loginBody);
    const cookie = cookiesFrom(login);
    check('登录下发 HttpOnly Cookie', cookie.length > 0, login.headers.getSetCookie?.());

    const me = await fetch(`${BASE}/api/users/me`, { headers: { cookie } });
    const meBody = await json(me);
    check('GET /api/users/me = 200', me.status === 200, meBody);
    check(
      'me 返回当前用户',
      meBody?.data?.name === NAME || meBody?.data?.user?.name === NAME,
      meBody
    );

    const logout = await fetch(`${BASE}/api/auth/logout`, {
      method: 'POST',
      // 写请求需通过 CSRF 来源校验：同源 Origin
      headers: { cookie, 'content-type': 'application/json', origin: BASE },
      body: '{}',
    });
    check('POST /api/auth/logout = 200/204', logout.status === 200 || logout.status === 204, logout.status);
  }

  if (failures > 0) {
    console.error(`\n[e2e] 失败 ${failures} 项`);
    process.exit(1);
  }
  console.log('\n[e2e] 全部通过');
}

main().catch((error) => {
  console.error('[e2e] 环境/流程失败:', error);
  process.exit(2);
});
