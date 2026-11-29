/**
 * 隔离库真实业务生命周期 E2E（过夜审计 2026-11-30）
 *
 * 约束：
 * - 只连 :3012 审计后端（DATABASE_URL 指向 .tmp-overnight-audit/db）。
 * - 模型供应商写操作只写 .tmp-overnight-audit/llm-providers.json（后端以
 *   LLM_PROVIDERS_CONFIG 启动），结束后校验仓库 backend/config/llm-providers.json 未变。
 * - 不调用真实 LLM 生成接口；课堂/图谱/状态/历史用库内既有学习者数据只读验证。
 *
 * 用法：node scripts/overnight-lifecycle-e2e.mjs
 * 产出：.tmp-overnight-audit/lifecycle-e2e.json
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const OUT = join(REPO, '.tmp-overnight-audit');
mkdirSync(OUT, { recursive: true });

const API = process.env.AUDIT_API || 'http://127.0.0.1:3012';
const UI = process.env.AUDIT_BASE || 'http://127.0.0.1:5174';
const ADMIN_NAME = process.env.AUDIT_ADMIN || 'admin';
const ADMIN_PASSWORD = process.env.AUDIT_ADMIN_PASSWORD || '';
if (!ADMIN_PASSWORD) throw new Error('请设置 AUDIT_ADMIN_PASSWORD（隔离审计库管理员密码）后再运行');

const reqRoot = createRequire(join(REPO, 'package.json'));
const reqBackend = createRequire(join(REPO, 'backend', 'package.json'));
const { chromium } = reqRoot('playwright');
const sqlite3 = reqBackend('sqlite3');
const jwt = reqBackend('jsonwebtoken');

const results = [];
const step = (name, ok, detail = {}) => {
  results.push({ name, ok, ...detail });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name}${detail.note ? ' — ' + detail.note : ''}`);
};

class Jar {
  constructor() { this.map = new Map(); }
  capture(res) {
    for (const sc of res.headers.getSetCookie?.() || []) {
      const pair = sc.split(';')[0];
      const i = pair.indexOf('=');
      if (i <= 0) continue;
      const k = pair.slice(0, i);
      const v = pair.slice(i + 1);
      if (v) this.map.set(k, v);
      else this.map.delete(k);
    }
  }
  header() { return [...this.map].map(([k, v]) => `${k}=${v}`).join('; '); }
  cookies() {
    return [...this.map].map(([name, value]) => ({ name, value, domain: '127.0.0.1', path: '/' }));
  }
  clear() { this.map.clear(); }
}

async function api(jar, method, path, body, extraHeaders = {}) {
  // 带 Cookie 的写请求要过 CSRF 来源校验；直连审计后端时显式声明同源。
  const headers = { origin: API, ...extraHeaders };
  if (jar?.header()) headers.cookie = jar.header();
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(API + path, { method, headers, body: payload, redirect: 'manual' });
  jar?.capture(res);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: res.status, json, text, headers: res.headers };
}

function later(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function findSeed() {
  const db = await new Promise((resolve, reject) => {
    const d = new sqlite3.Database(join(OUT, 'db', 'audit-dev.db'), sqlite3.OPEN_READONLY, (e) => (e ? reject(e) : resolve(d)));
  });
  const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
  const rich = (await all("select u.id,u.name,count(lp.id) c from users u join learning_paths lp on lp.\"userId\"=u.id group by u.id order by c desc limit 1"))[0];
  const path = (await all('select id,title from learning_paths where "userId"=? order by createdAt desc limit 1', [rich?.id || '']))[0];
  const task = (await all('select id,title from subtasks where "userId"=? order by "order" asc limit 1', [rich?.id || '']))[0];
  db.close();
  return { rich, path, task };
}

function readJwtSecret() {
  const env = readFileSync(join(REPO, 'backend', '.env'), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const m = line.match(/^\s*JWT_SECRET\s*=\s*(.*)\s*$/);
    if (m) return m[1].replace(/^["']|["']$/g, '');
  }
  throw new Error('JWT_SECRET not found');
}

async function uiProbe(browser, jar, paths, label, { forbidOnboarding = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1536, height: 780 }, deviceScaleFactor: 1.25 });
  await ctx.addCookies(jar.cookies());
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + String(e.message).slice(0, 160)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });
  const out = [];
  for (const path of paths) {
    errs.length = 0;
    let body = '';
    let status = null;
    let finalUrl = '';
    try {
      const resp = await page.goto(UI + path, { waitUntil: 'domcontentloaded', timeout: 20000 });
      status = resp?.status() ?? null;
      await page.waitForTimeout(1300);
      body = (await page.locator('body').innerText().catch(() => '')).trim();
      finalUrl = page.url();
    } catch (e) {
      errs.push('goto: ' + String(e.message).slice(0, 160));
    }
    const loginRedirect = /\/login(?:[?#]|$)/.test(finalUrl);
    const onboardingRedirect = /\/onboarding(?:[?#]|$)/.test(finalUrl);
    const bad = body.length < 40 || loginRedirect || (forbidOnboarding && onboardingRedirect) || errs.length > 0 || (status && status >= 500);
    out.push({ path, status, finalUrl, bodyLen: body.length, errors: errs.slice(0, 3), ok: !bad });
    step(`${label} UI ${path}`, !bad, { note: `body=${body.length} url=${finalUrl}${errs.length ? ' err=' + errs[0] : ''}` });
  }
  await ctx.close();
  return out;
}

const repoConfig = join(REPO, 'backend', 'config', 'llm-providers.json');
const repoConfigBefore = createHash('sha256').update(readFileSync(repoConfig)).digest('hex');
const seed = await findSeed();
const jsecret = readJwtSecret();
const stamp = Date.now().toString(36);
const learnerName = `e2e_${stamp}`;
const learnerPassword = 'E2ePass123x';
const adminJar = new Jar();
const learnerJar = new Jar();
let learnerId = null;
let createdUserId = null;
let createdAnnouncementId = null;
let materialId = null;
let manualPathId = null;
let providerId = `e2e-${stamp}`;

/* ── A. 未登录边界 ── */
{
  const anon = new Jar();
  const me = await api(anon, 'GET', '/api/users/me');
  step('未登录访问 /api/users/me → 401', me.status === 401, { status: me.status });
  const admin = await api(anon, 'GET', '/api/admin/users?limit=1');
  step('未登录访问管理 API → 401/403', admin.status === 401 || admin.status === 403, { status: admin.status });
}

/* ── B. 新学习者冷启动 ── */
{
  const reg = await api(learnerJar, 'POST', '/api/auth/register', { name: learnerName, password: learnerPassword });
  learnerId = reg.json?.data?.user?.id || null;
  step('注册新学习者', reg.status === 201 && !!learnerId, { status: reg.status, id: learnerId });
  const hasCookie = [...learnerJar.map.keys()].some((k) => k.includes('token'));
  step('注册后下发用户会话 Cookie', hasCookie, { cookies: [...learnerJar.map.keys()] });

  const me = await api(learnerJar, 'GET', '/api/users/me');
  step('新学习者读取本人资料', me.status === 200 && me.json?.data?.name === learnerName, { status: me.status });

  const onboard = await api(learnerJar, 'POST', '/api/users/me/onboarding');
  step('新学习者完成引导标记', onboard.status === 200, { status: onboard.status });

  const emptyPaths = await api(learnerJar, 'GET', '/api/learning/paths');
  step('冷启动学习路径为空', emptyPaths.status === 200 && (emptyPaths.json?.data?.length ?? 0) === 0, {
    status: emptyPaths.status, count: emptyPaths.json?.data?.length,
  });
  const emptyGoals = await api(learnerJar, 'GET', '/api/learning/goals');
  step('冷启动学习目标为空', emptyGoals.status === 200 && (emptyGoals.json?.data?.length ?? 0) === 0, {
    status: emptyGoals.status, count: emptyGoals.json?.data?.length,
  });

  const goal = await api(learnerJar, 'POST', '/api/learning/goals', { description: 'E2E：两周内掌握二次函数图像', subject: '数学' });
  step('新建学习目标', goal.status === 201 && !!goal.json?.data?.id, { status: goal.status });
  const goals = await api(learnerJar, 'GET', '/api/learning/goals');
  step('新目标出现在目标列表', goals.status === 200 && (goals.json?.data?.length ?? 0) === 1, {
    status: goals.status, count: goals.json?.data?.length,
  });

  const path = await api(learnerJar, 'POST', '/api/learning/paths', {
    name: 'E2E 二次函数基础', title: 'E2E 二次函数基础', description: '隔离库手工路径（不触发生成）',
  });
  manualPathId = path.json?.data?.id || null;
  step('新建手工学习路径', path.status === 201 && !!manualPathId, { status: path.status, id: manualPathId });
  const paths = await api(learnerJar, 'GET', '/api/learning/paths');
  step('新路径出现在路径列表', paths.status === 200 && (paths.json?.data?.some?.((p) => p.id === manualPathId) ?? false), {
    status: paths.status,
  });

  const graph = await api(learnerJar, 'GET', `/api/learning/concept-graph?pathId=${encodeURIComponent(manualPathId)}`);
  const graphNodes = graph.json?.data?.nodes?.length ?? -1;
  step('空路径概念图谱可读取', graph.status === 200 && graphNodes === 0, { status: graph.status, nodes: graphNodes });

  const detail = await api(learnerJar, 'GET', `/api/learning/paths/${encodeURIComponent(manualPathId)}`);
  step('路径详情可读取且归属正确', detail.status === 200 && detail.json?.data?.id === manualPathId, { status: detail.status });

  const stats = await api(learnerJar, 'GET', '/api/learning/stats');
  step('新学习者学习统计可读取', stats.status === 200, { status: stats.status });
}

/* ── C. 学习者越权边界 ── */
{
  const adminUsers = await api(learnerJar, 'GET', '/api/admin/users?limit=1');
  step('学习者访问管理用户列表 → 401/403', adminUsers.status === 401 || adminUsers.status === 403, { status: adminUsers.status });
  const adminCreate = await api(learnerJar, 'POST', '/api/admin/announcements', { title: 'x', body: 'y' });
  step('学习者创建公告 → 401/403', adminCreate.status === 401 || adminCreate.status === 403, { status: adminCreate.status });
}

/* ── D. 管理员登录与 CRUD ── */
{
  const login = await api(adminJar, 'POST', '/api/admin-auth/login', { name: ADMIN_NAME, password: ADMIN_PASSWORD });
  step('管理员登录', login.status === 200, { status: login.status });
  const list = await api(adminJar, 'GET', '/api/admin/users?limit=5');
  step('管理员读取用户列表', list.status === 200 && Array.isArray(list.json?.data?.users), {
    status: list.status, count: list.json?.data?.users?.length,
  });
  const adminId = login.json?.data?.user?.id;
  if (adminId) {
    const selfDelete = await api(adminJar, 'DELETE', `/api/admin/users/${encodeURIComponent(adminId)}`);
    step('管理员删除自己 → 400', selfDelete.status === 400, { status: selfDelete.status });
  }

  const email = `${learnerName}@example.com`;
  const created = await api(adminJar, 'POST', '/api/admin/users', {
    email, password: 'Created123x', name: `E2E 用户 ${stamp}`, role: 'user',
  });
  createdUserId = created.json?.data?.user?.id || created.json?.data?.id || null;
  step('管理员新建用户', created.status === 201 || created.status === 200, { status: created.status, id: createdUserId });
  if (createdUserId) {
    const search = await api(adminJar, 'GET', `/api/admin/users?limit=10&search=${encodeURIComponent(email)}`);
    const found = search.json?.data?.users?.some?.((u) => u.id === createdUserId) ?? false;
    step('新用户可被搜索到', search.status === 200 && found, { status: search.status, found });
    const renamed = await api(adminJar, 'PATCH', `/api/admin/users/${encodeURIComponent(createdUserId)}`, { name: `E2E 改名 ${stamp}` });
    step('管理员改名用户', renamed.status === 200, { status: renamed.status });
    const del = await api(adminJar, 'DELETE', `/api/admin/users/${encodeURIComponent(createdUserId)}`);
    step('管理员删除用户', del.status === 200, { status: del.status });
    const after = await api(adminJar, 'GET', `/api/admin/users?limit=10&search=${encodeURIComponent(email)}`);
    const still = after.json?.data?.users?.some?.((u) => u.id === createdUserId) ?? false;
    step('已删用户从默认列表消失', after.status === 200 && !still, { status: after.status, still });
  }
}

/* ── E. 公告生命周期 ── */
{
  const title = `E2E 公告 ${stamp}`;
  const created = await api(adminJar, 'POST', '/api/admin/announcements', {
    title, body: '隔离库 E2E 公告正文', severity: 'info', audience: 'all', publishNow: false,
  });
  createdAnnouncementId = created.json?.data?.id || null;
  step('新建公告草稿', created.status === 200 && !!createdAnnouncementId, { status: created.status, id: createdAnnouncementId });
  if (createdAnnouncementId) {
    const pub = await api(adminJar, 'PUT', `/api/admin/announcements/${encodeURIComponent(createdAnnouncementId)}/publish`);
    step('发布公告', pub.status === 200, { status: pub.status });
    const active = await api(learnerJar, 'GET', '/api/announcements/active');
    const hit = active.json?.data?.items?.some?.((a) => a.title === title) ?? active.json?.data?.some?.((a) => a.title === title) ?? false;
    step('学习者公告栏收到已发布公告', active.status === 200 && hit, { status: active.status, hit });
    const archive = await api(adminJar, 'PUT', `/api/admin/announcements/${encodeURIComponent(createdAnnouncementId)}/archive`);
    step('下线公告', archive.status === 200, { status: archive.status });
    const del = await api(adminJar, 'DELETE', `/api/admin/announcements/${encodeURIComponent(createdAnnouncementId)}`);
    step('删除公告', del.status === 200, { status: del.status });
    const list = await api(adminJar, 'GET', '/api/admin/announcements');
    const still = list.json?.data?.items?.some?.((a) => a.id === createdAnnouncementId) ?? false;
    step('公告从管理列表消失', list.status === 200 && !still, { status: list.status, still });
    createdAnnouncementId = null;
  }
}

/* ── F. 学习者资料上传/删除 ── */
{
  const form = new FormData();
  const materialBody = [
    `E2E 资料正文 ${stamp}`,
    '这份资料用于验证上传、入库、列表与删除的完整生命周期。',
    '二次函数的一般式是 y = ax² + bx + c（a ≠ 0），顶点坐标为 (-b/2a, (4ac-b²)/4a)。',
    '当 a > 0 时开口向上，当 a < 0 时开口向下；判别式 Δ = b² - 4ac 决定与 x 轴的交点个数。',
    '配方法可以把一般式化为顶点式 y = a(x-h)² + k，从而直接读出顶点与对称轴。',
    '以上文字同时用于检查解析器对中文、公式符号和换行的处理是否稳定。',
  ].join('\n');
  form.append('file', new Blob([materialBody], { type: 'text/plain' }), `e2e-${stamp}.txt`);
  const up = await api(learnerJar, 'POST', '/api/materials', form);
  materialId = up.json?.data?.id || null;
  step('学习者上传文本资料', up.status === 200 && !!materialId, { status: up.status, id: materialId });
  const list = await api(learnerJar, 'GET', '/api/materials');
  const hit = list.json?.data?.items?.some?.((m) => m.id === materialId) ?? false;
  step('资料出现在资料库', list.status === 200 && hit, { status: list.status, hit });
  if (materialId) {
    const del = await api(learnerJar, 'DELETE', `/api/materials/${encodeURIComponent(materialId)}`);
    step('删除资料', del.status === 200, { status: del.status });
    const after = await api(learnerJar, 'GET', '/api/materials');
    const still = after.json?.data?.items?.some?.((m) => m.id === materialId) ?? false;
    step('资料从资料库消失', after.status === 200 && !still, { status: after.status, still });
    materialId = null;
  }
}

/* ── G. 模型供应商 CRUD（只写隔离注册表） ── */
{
  const providers = await api(adminJar, 'GET', '/api/admin/model-providers');
  step('读取模型供应商注册表', providers.status === 200, { status: providers.status });
  const created = await api(adminJar, 'POST', '/api/admin/model-providers', {
    id: providerId, name: 'E2E 临时供应商', baseUrl: 'https://e2e.invalid/v1', apiKeyEnv: 'E2E_AUDIT_KEY',
  });
  step('新建临时供应商（隔离注册表）', created.status === 200, { status: created.status, id: providerId });
  if (created.status === 200) {
    const updated = await api(adminJar, 'PATCH', `/api/admin/model-providers/${providerId}`, { name: 'E2E 临时供应商（改名）' });
    step('修改供应商名称', updated.status === 200, { status: updated.status });
    const model = await api(adminJar, 'POST', `/api/admin/model-providers/${providerId}/models`, {
      id: 'e2e-model', label: 'E2E Model', tier: 'chat',
    });
    step('供应商下新增模型', model.status === 200, { status: model.status });
    const delModel = await api(adminJar, 'DELETE', `/api/admin/model-providers/${providerId}/models/e2e-model`);
    step('删除供应商模型', delModel.status === 200, { status: delModel.status });
    const del = await api(adminJar, 'DELETE', `/api/admin/model-providers/${providerId}`);
    step('删除临时供应商', del.status === 200, { status: del.status });
  }
  const repoConfigAfter = createHash('sha256').update(readFileSync(repoConfig)).digest('hex');
  step('仓库 llm-providers.json 未被写入', repoConfigAfter === repoConfigBefore, {
    before: repoConfigBefore.slice(0, 12), after: repoConfigAfter.slice(0, 12),
  });
  const temp = readFileSync(join(OUT, 'llm-providers.json'), 'utf8');
  step('临时注册表已清除测试供应商', !temp.includes(providerId));
}

/* ── H. 会话吊销边界 ── */
if (createdUserId) {
  /* createdUserId 已在 D 段删除；本次新建独立账号做踢下线，避免与 CRUD 删除交叉 */
}
{
  const kickName = `lifecycle_kick_${stamp}`;
  const kickEmail = `${kickName}@example.com`;
  const kickPassword = 'KickPass123x';
  const made = await api(adminJar, 'POST', '/api/admin/users', {
    email: kickEmail, password: kickPassword, name: kickName, role: 'user',
  });
  const kickJar = new Jar();
  const login = await api(kickJar, 'POST', '/api/auth/login', { name: kickName, password: kickPassword });
  const kickId = login.json?.data?.user?.id || made.json?.data?.user?.id || made.json?.data?.id;
  step('管理员建号后学习者可登录', login.status === 200 && !!kickId, { status: login.status, id: kickId });
  const before = await api(kickJar, 'GET', '/api/learning/paths');
  step('踢下线前学习者会话可用', before.status === 200, { status: before.status });
  if (kickId) {
    const reset = await api(adminJar, 'PATCH', `/api/admin/users/${encodeURIComponent(kickId)}`, { password: 'ResetPass123x' });
    step('管理员重置密码触发 tokenVersion+1', reset.status === 200, { status: reset.status });
    await later(200);
    const after = await api(kickJar, 'GET', '/api/learning/paths');
    step('旧会话在重置密码后失效 → 401', after.status === 401, { status: after.status });
    const del = await api(adminJar, 'DELETE', `/api/admin/users/${encodeURIComponent(kickId)}`);
    step('清理踢下线测试账号', del.status === 200, { status: del.status });
  }
}

/* ── I. 前端双击提交：公告草稿只应落一条 ── */
{
  const title = `E2E 双击草稿 ${stamp}`;
  const listBefore = await api(adminJar, 'GET', '/api/admin/announcements');
  const before = listBefore.json?.data?.items?.length ?? 0;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1536, height: 780 }, deviceScaleFactor: 1.25 });
  await ctx.addCookies(adminJar.cookies());
  await ctx.addInitScript(() => localStorage.setItem('wenflow_admin_session', '1'));
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e.message).slice(0, 120)));
  let doubleOk = false;
  try {
    await page.goto(UI + '/admin/ops-hub?tab=announce', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: '新建公告' }).first().click();
    await page.getByPlaceholder('例如：系统维护通知').fill(title);
    await page.locator('textarea.mk-field__textarea').fill('双击提交只应产生一条草稿。');
    await page.getByRole('button', { name: '存为草稿' }).click({ clickCount: 2, delay: 10 });
    await page.waitForTimeout(1800);
    const listAfter = await api(adminJar, 'GET', '/api/admin/announcements');
    const items = listAfter.json?.data?.items || [];
    const created = items.filter((a) => a.title === title);
    doubleOk = created.length === 1 && items.length === before + 1 && errs.length === 0;
    step('前端双击「存为草稿」只落一条', doubleOk, {
      before, after: items.length, matched: created.length, errors: errs.slice(0, 2),
    });
    for (const a of created) await api(adminJar, 'DELETE', `/api/admin/announcements/${encodeURIComponent(a.id)}`);
  } catch (e) {
    step('前端双击「存为草稿」只落一条', false, { note: String(e.message).slice(0, 160) });
  }
  await ctx.close();
  await browser.close();
}

/* ── J. 既有学习者：课堂/图谱/状态/历史只读闭环 ── */
{
  if (!seed.rich?.id || !seed.task?.id || !seed.path?.id) {
    step('库内既有学习者夹具可用', false, { note: 'missing seed' });
  } else {
    const token = jwt.sign(
      { userId: seed.rich.id, name: seed.rich.name, purpose: 'access', type: 'user' },
      jsecret,
      { algorithm: 'HS256', expiresIn: '2h', issuer: 'wenflow', audience: 'wenflow:user' },
    );
    const richJar = new Jar();
    richJar.map.set('wenflow_token', token);
    const task = await api(richJar, 'GET', `/api/learning/tasks/${encodeURIComponent(seed.task.id)}`);
    step('既有学习者课堂任务可恢复', task.status === 200, { status: task.status, task: seed.task.id });
    const graph = await api(richJar, 'GET', `/api/learning/concept-graph?pathId=${encodeURIComponent(seed.path.id)}`);
    step('既有学习者知识图谱可读取', graph.status === 200, {
      status: graph.status, nodes: graph.json?.data?.nodes?.length, edges: graph.json?.data?.edges?.length,
    });
    const stats = await api(richJar, 'GET', '/api/learning/stats');
    step('既有学习者学习统计可读取', stats.status === 200, { status: stats.status });
    const history = await api(richJar, 'GET', '/api/users/me/sessions?limit=5');
    step('既有学习者课堂历史可读取', history.status === 200, { status: history.status });
    const browser = await chromium.launch();
    const ui = await uiProbe(browser, richJar, [
      `/learn/${seed.task.id}`, `/knowledge-map`, `/learning-state`, `/user/learning-history`,
    ], '既有学习者');
    await browser.close();
    step('既有学习者四页 DOM 有内容且无控制台错误', ui.every((u) => u.ok), { pages: ui });
  }
}

/* ── J. 新学习者 UI 冷启动 ── */
{
  const paths = ['/dashboard', '/learning-paths', '/learning-state', '/knowledge-map', '/goal-conversation', '/user/learning-history'];
  const browser = await chromium.launch();
  const ui = await uiProbe(browser, learnerJar, paths, '新学习者', { forbidOnboarding: true });
  await browser.close();
  step('新学习者空态六页均有内容且无控制台错误', ui.every((u) => u.ok), { pages: ui });
}

/* ── 清理：手工路径 + 新学习者账号 ── */
{
  if (manualPathId) {
    const del = await api(learnerJar, 'DELETE', `/api/learning/paths/${encodeURIComponent(manualPathId)}`);
    step('清理手工学习路径', del.status === 200 || del.status === 204, { status: del.status });
  }
  if (learnerId) {
    const del = await api(adminJar, 'DELETE', `/api/admin/users/${encodeURIComponent(learnerId)}`);
    step('清理新学习者账号', del.status === 200, { status: del.status });
  }
}

const summary = {
  generatedAt: new Date().toISOString(),
  api: API,
  ui: UI,
  seed: { user: seed.rich?.id, path: seed.path?.id, task: seed.task?.id },
  totals: { steps: results.length, passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length },
  results,
};
writeFileSync(join(OUT, 'lifecycle-e2e.json'), JSON.stringify(summary, null, 2));
console.log(`\n[e2e] ${summary.totals.passed}/${summary.totals.steps} passed, ${summary.totals.failed} failed`);
process.exit(summary.totals.failed ? 1 : 0);
