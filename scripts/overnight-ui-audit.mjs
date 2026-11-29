/**
 * 全站 UI 生命周期巡检（过夜审计，2026-11-30）
 *
 * 这是「确定性脚本扫雷」层：4 视口 × 5 数据态，对每条路由做几何、遮挡、脏值、
 * 控制台、reload、快速切 Tab、慢请求加载态与缩放探针。只读，不点写操作。
 *
 * 依赖独立审计环境：
 *   backend :3012  DATABASE_URL=file:.../audit-dev.db
 *   frontend:5174  VITE_DEV_API_TARGET=http://localhost:3012
 *
 * 用法：
 *   node scripts/overnight-ui-audit.mjs --side admin --states normal,zero,error
 *   node scripts/overnight-ui-audit.mjs --only exec-logs,overview --viewports regular,mobile
 * 产出：
 *   .tmp-overnight-audit/lifecycle-and-dom.json
 *   .tmp-overnight-audit/screenshots/<module>-<viewport>-<state>.png（仅失败项）
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const BACKEND = join(REPO, 'backend');
const OUT = join(REPO, '.tmp-overnight-audit');
const SHOTS = join(OUT, 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const BASE = process.env.AUDIT_BASE || 'http://127.0.0.1:5174';
const reqRoot = createRequire(join(REPO, 'package.json'));
const reqBackend = createRequire(join(BACKEND, 'package.json'));
const { chromium } = reqRoot('playwright');
const jwt = reqBackend('jsonwebtoken');
const sqlite3 = reqBackend('sqlite3');

function readEnv(key) {
  const env = readFileSync(join(BACKEND, '.env'), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && m[1] === key) return m[2].replace(/^["']|["']$/g, '');
  }
  return '';
}
const JWT_SECRET = process.env.JWT_SECRET || readEnv('JWT_SECRET');
if (!JWT_SECRET) throw new Error('JWT_SECRET 未找到');

const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const flag = (name) => args.includes(name);
const ONLY = new Set((arg('--only', '') || '').split(',').map((s) => s.trim()).filter(Boolean));
const SIDE = arg('--side', 'both');
const STATES = new Set((arg('--states', 'normal,zero,filtered,minimal,error') || '').split(',').map((s) => s.trim()).filter(Boolean));
const VIEWPORT_FILTER = new Set((arg('--viewports', 'mobile,compact,regular,large') || '').split(',').map((s) => s.trim()).filter(Boolean));
const NO_LIFECYCLE = flag('--no-lifecycle');
const NO_SHOTS = flag('--no-shots');
const CONCURRENCY = Number(arg('--concurrency', '3'));
const THEME = arg('--theme', 'light');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 隔离库夹具：管理员 / 最富学习者 / 路径 / 任务 ── */
function all(db, sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
}
const db = await new Promise((resolve, reject) => {
  const d = new sqlite3.Database(join(OUT, 'db', 'audit-dev.db'), sqlite3.OPEN_READONLY, (e) => (e ? reject(e) : resolve(d)));
});
const adminRow = (await all(db, "select id,name,email from users where role='admin' order by createdAt asc limit 1"))[0];
const richRow = (await all(db, "select u.id,u.name,count(lp.id) c from users u join learning_paths lp on lp.\"userId\"=u.id group by u.id order by c desc limit 1"))[0];
const pathRow = (await all(db, 'select id,title from learning_paths where "userId"=? order by createdAt desc limit 1', [richRow.id]))[0];
const taskRow = (await all(db, 'select id,title from subtasks where "userId"=? order by "order" asc limit 1', [richRow.id]))[0];
db.close();
if (!adminRow || !richRow || !pathRow) throw new Error('审计库夹具不足');

const sign = (payload, aud) => jwt.sign(payload, JWT_SECRET, {
  algorithm: 'HS256', expiresIn: '6h', issuer: 'wenflow', audience: aud,
});
const ADMIN_TOKEN = sign({ userId: adminRow.id, email: adminRow.email, isAdmin: true, type: 'admin' }, 'wenflow:admin');
const USER_TOKEN = sign({ userId: richRow.id, name: richRow.name, purpose: 'access', type: 'user' }, 'wenflow:user');

/* ── 路由表（来自 v4 巡检，按真实页签修正） ── */
const ADMIN_PAGES = [
  ['overview', '/admin/overview'],
  ['people-account', '/admin/people?tab=account'],
  ['people-state', '/admin/people?tab=state'],
  ['learner-state', '/admin/learner-state', true],
  ['teaching-sessions', '/admin/teaching-sessions'],
  ['goal-conversations', '/admin/goal-conversations'],
  ['learning-paths', '/admin/learning-paths'],
  ['memory-review', '/admin/memory-review'],
  ['virtual-learners', '/admin/virtual-learners'],
  ['virtual-learner-cards', '/admin/virtual-learner-cards'],
  ['orchestrator', '/admin/orchestrator'],
  ['orchestrator-journey', '/admin/orchestrator?tab=journey&stage=teaching'],
  ['orchestrator-routing', '/admin/orchestrator?tab=routing&stage=teaching'],
  ['orchestrator-governance', '/admin/orchestrator?tab=governance&stage=teaching'],
  ['skills-run', '/admin/skills?tab=run'],
  ['skills-model-routing', '/admin/skills?tab=model-routing'],
  ['skills-health', '/admin/skills?tab=health'],
  ['skills-drift', '/admin/skills?tab=drift'],
  ['prompt-eval', '/admin/prompt-eval?peTab=cases'],
  ['prompt-workbench', '/admin/prompt-workbench'],
  ['exec-logs', '/admin/execution-logs?tab=logs'],
  ['exec-trace', '/admin/execution-logs?tab=trace'],
  ['exec-cost', '/admin/execution-logs?tab=cost'],
  ['audit-logs', '/admin/audit-logs'],
  ['api-config-connection', '/admin/api-config?tab=connection'],
  ['api-config-overview', '/admin/api-config?tab=overview'],
  ['api-config-addons', '/admin/api-config?tab=addons', true],
  ['ops-center-tools', '/admin/ops-center?tab=tools'],
  ['ops-center-export', '/admin/ops-center?tab=export'],
  ['ops-center-security', '/admin/ops-center?tab=security'],
  ['ops-hub-todo', '/admin/ops-hub?tab=todo'],
  ['ops-hub-feedback', '/admin/ops-hub?tab=feedback'],
  ['ops-hub-achievements', '/admin/ops-hub?tab=achievements'],
  ['ops-hub-announce', '/admin/ops-hub?tab=announce'],
  ['ops-hub-inapp', '/admin/ops-hub?tab=inapp'],
  ['health-center', '/admin/health-center', true],
  ['token-cost', '/admin/token-cost'],
  ['skill-detail', '/admin/skills?view=skill&id=teaching-turn'],
  ['skill-design', '/admin/skills/teaching-turn'],
  ['user-detail', `/admin/people?view=learner&id=${richRow.id}`],
  ['path-detail', `/admin/learning-paths?view=path&id=${pathRow.id}`],
];

const USER_PAGES = [
  ['home', '/next'],
  ['vision', '/next/vision'],
  ['dashboard', '/dashboard', true],
  ['learning-paths', '/learning-paths'],
  ['learning-state', '/learning-state', true],
  ['knowledge-map', '/knowledge-map'],
  ['path-detail', `/learning-path/${pathRow.id}`],
  ['learn', `/learn/${taskRow.id}`],
  ['goal-conversation', '/goal-conversation'],
  ['user-account', '/user/account'],
  ['user-agent-logs', '/user/agent-logs'],
  ['user-settings', '/user/settings', true],
  ['user-achievements', '/user/achievements'],
  ['user-learning-history', '/user/learning-history'],
];

const VIEWPORTS = [
  { key: 'mobile', width: 390, height: 844, dpr: 3 },
  { key: 'compact', width: 1280, height: 680, dpr: 1.5 },
  { key: 'regular', width: 1536, height: 780, dpr: 1.25 },
  { key: 'large', width: 2560, height: 1300, dpr: 1.5 },
].filter((v) => VIEWPORT_FILTER.has(v.key));

/* ── 数据态注入：保留响应形状，只清空/压缩数组与计数 ── */
const COUNTER = /(^|_)(total|count|failed|failure|success|error|timeout|canary|used|remaining|pages?|size|length)$/i;
function mutate(value, mode) {
  if (Array.isArray(value)) {
    const limit = mode === 'zero' || mode === 'filtered' ? 0 : 1;
    return value.slice(0, limit).map((v) => mutate(v, mode));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (typeof v === 'number' && COUNTER.test(k)) out[k] = mode === 'zero' || mode === 'filtered' ? 0 : Math.min(v, 1);
      else out[k] = mutate(v, mode);
    }
    return out;
  }
  return value;
}
/** 只有真正的列表页才注入搜索词；详情/课堂/图谱没有筛选器，乱加 query 会伪造 409/空态。 */
const FILTERABLE = [
  '/admin/people', '/admin/teaching-sessions', '/admin/goal-conversations', '/admin/learning-paths',
  '/admin/memory-review', '/admin/virtual-learners', '/admin/execution-logs', '/admin/audit-logs',
  '/admin/skills', '/admin/prompt-eval', '/admin/ops-hub', '/admin/ops-center', '/admin/token-cost',
  '/learning-paths', '/user/agent-logs', '/user/learning-history',
];
function stateUrl(url, state) {
  if (state !== 'filtered') return url;
  const u = new URL(url, BASE);
  if (!FILTERABLE.some((p) => u.pathname === p || u.pathname.startsWith(p + '/'))) return url;
  u.searchParams.set('q', '__overnight_no_match__');
  u.searchParams.set('keyword', '__overnight_no_match__');
  u.searchParams.set('status', '__overnight_no_match__');
  return u.pathname + u.search + u.hash;
}
/** 只匹配后端 API：dev 下若用通配符匹配，会误伤 /src/api 源模块，导致整站白屏。 */
const isBackendApi = (url) => {
  try { return new URL(url).pathname.startsWith('/api/'); } catch { return false; }
};
/** 鉴权/会话引导接口不参与 500 注入：否则整站壳层直接白屏，测不到数据区错误态。 */
const AUTH_BOOTSTRAP = /^\/api\/(?:auth\/|users\/me|admin-auth\/|admin\/session|admin\/me(?:\/|$))/;
async function installState(page, state) {
  if (state === 'normal') return;
  await page.route(isBackendApi, async (route) => {
    const req = route.request();
    if (req.method() !== 'GET') return route.continue();
    if (state === 'error') {
      if (AUTH_BOOTSTRAP.test(new URL(req.url()).pathname)) return route.continue();
      return route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: { message: 'overnight injected failure', status: 500 } }),
      });
    }
    try {
      const resp = await route.fetch();
      const ct = resp.headers()['content-type'] || '';
      if (!ct.includes('json')) return route.fulfill({ response: resp });
      const json = await resp.json();
      return route.fulfill({
        status: resp.status(),
        headers: { 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify(mutate(json, state)),
      });
    } catch {
      return route.continue();
    }
  });
}

/* ── 页面侧确定性断言 ── */
const COLLECT = () => {
  const out = { vw: innerWidth, vh: innerHeight, issues: [] };
  const de = document.documentElement;
  const bodyText = (document.body?.innerText || '').replace(/\u00a0/g, ' ');
  out.bodyLen = bodyText.length;
  out.title = document.title;
  out.finalUrl = location.href;
  if (bodyText.length < 40) {
    out.issues.push({ type: 'blank-page', detail: `${bodyText.length} chars @ ${location.pathname}` });
  }
  if (de.scrollWidth > de.clientWidth + 2) {
    out.issues.push({ type: 'page-overflow', detail: `${de.scrollWidth} > ${de.clientWidth}` });
  }

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const inScroller = (el) => {
    let p = el.parentElement;
    while (p && p !== document.body) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return true;
      p = p.parentElement;
    }
    return false;
  };
  const rightOverflow = [];
  document.querySelectorAll('button, .mk-actions, .mk-c-act, .mk-table td, .mk-table th').forEach((el) => {
    if (!visible(el) || inScroller(el)) return;
    const r = el.getBoundingClientRect();
    if (r.right > innerWidth + 2) rightOverflow.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 50), text: (el.textContent || '').trim().slice(0, 24) });
  });
  if (rightOverflow.length) out.issues.push({ type: 'right-overflow', detail: rightOverflow.slice(0, 8) });

  // 脏值与转义串：只扫可见正文，排除 script/style
  const dirtyRe = /(^|[\s(（:：])(undefined|null|NaN|unknown|\[object Object\])(?=$|[\s)）.,，。:：])/i;
  const dirty = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walker.nextNode())) {
    const t = (n.nodeValue || '').trim();
    if (!t || !n.parentElement || !visible(n.parentElement)) continue;
    if (n.parentElement.closest('script, style, textarea, pre, code, .hc-check__code, .fdp__drift-val, .fdp__drift-key')) continue;
    if (dirtyRe.test(t) || (/\\n/.test(t) && t.length > 30)) {
      dirty.push({ text: t.slice(0, 80), cls: String(n.parentElement.className || '').slice(0, 40) });
      if (dirty.length >= 10) break;
    }
  }
  if (dirty.length) out.issues.push({ type: 'dirty-text', detail: dirty });

  // 单字竖排/异常折行：宽极窄、高很高、文本极短（数字/拉丁字形的窄高是字号效果，不是竖排）
  const vertical = [];
  document.querySelectorAll('body *').forEach((el) => {
    if (el.children.length || !visible(el)) return;
    const t = (el.textContent || '').trim();
    if (!t || t.length > 2 || !/[\u3400-\u9fff]/.test(t)) return;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.width < 22 && r.height > 34) vertical.push({ text: t, w: Math.round(r.width), h: Math.round(r.height), cls: String(el.className || '').slice(0, 40) });
  });
  if (vertical.length) out.issues.push({ type: 'vertical-text', detail: vertical.slice(0, 8) });

  // 遮挡：关键按钮中心点是否被别的元素盖住（忽略 toast/浮层关闭钮）
  // 只测「真实可见的中心点」：滚出视口或被滚动容器裁掉的按钮，几何中心会落到别的元素上，
  // 之前把坐标 clamp 进视口会伪造出「分页器压住行尾操作」的假阳性。
  const centerVisible = (el, r) => {
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || x > innerWidth || y < 0 || y > innerHeight) return false;
    let p = el.parentElement;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (/(auto|scroll|hidden)/.test(cs.overflowX + cs.overflowY)) {
        const pr = p.getBoundingClientRect();
        if (x < pr.left || x > pr.right || y < pr.top || y > pr.bottom) return false;
      }
      p = p.parentElement;
    }
    return true;
  };
  const covered = [];
  const buttons = Array.from(document.querySelectorAll('.mk-btn--primary, .mk-btn--danger, .mk-actions button, .mk-subtab, .mk-tab')).filter(visible).slice(0, 30);
  for (const btn of buttons) {
    const r = btn.getBoundingClientRect();
    if (!centerVisible(btn, r)) continue;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || btn.contains(hit) || hit.contains(btn)) continue;
    if (getComputedStyle(hit).pointerEvents === 'none') continue;
    if (hit.closest('[role="status"], .toast, .mk-toast, .mk-drawer__mask, .ac-error, .mk-modal')) continue;
    // 同一行/同一张卡里的子元素（按钮被卡片自身文字/图标包住）不是遮挡；
    // 只报跨容器覆盖（如固定分页器压住行尾操作）。
    const btnBox = btn.closest('tr, .rankrow, .mk-card, .mk-panel, li');
    const hitBox = hit.closest('tr, .rankrow, .mk-card, .mk-panel, li');
    if (btnBox && hitBox && btnBox === hitBox) continue;
    covered.push({ btn: (btn.textContent || '').trim().slice(0, 24), hit: hit.tagName + '.' + String(hit.className || '').slice(0, 30) });
  }
  if (covered.length) out.issues.push({ type: 'occlusion', detail: covered.slice(0, 8) });

  // 弹层/抽屉底部主按钮是否在矮屏可见或内部可滚
  const panes = Array.from(document.querySelectorAll('.mk-modal, .mk-drawer__panel')).filter(visible);
  const paneIssues = [];
  for (const pane of panes) {
    const foot = pane.querySelector('.mk-modal__foot, .mk-drawer__foot, footer');
    if (!foot || !visible(foot)) continue;
    const fr = foot.getBoundingClientRect();
    if (fr.bottom > innerHeight + 2 && getComputedStyle(pane).overflowY !== 'auto') {
      paneIssues.push({ pane: String(pane.className).slice(0, 40), footBottom: Math.round(fr.bottom), vh: innerHeight });
    }
  }
  if (paneIssues.length) out.issues.push({ type: 'pane-foot-offscreen', detail: paneIssues });

  // 图谱/图表白屏：canvas 存在但尺寸为 0
  const canvasIssues = [];
  document.querySelectorAll('canvas').forEach((c) => {
    const r = c.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) canvasIssues.push({ w: Math.round(r.width), h: Math.round(r.height), cls: String(c.className || '').slice(0, 40) });
  });
  if (canvasIssues.length) out.issues.push({ type: 'canvas-zero', detail: canvasIssues.slice(0, 6) });

  // 暗色代码块：背景与文字同时接近白/同时接近黑
  const lum = (rgb) => {
    const m = String(rgb).match(/rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/);
    if (!m) return null;
    const [r, g, b] = [+m[1], +m[2], +m[3]].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrastIssues = [];
  document.querySelectorAll('pre').forEach((el) => {
    if (!visible(el)) return;
    const cs = getComputedStyle(el);
    const lb = lum(cs.backgroundColor);
    const lf = lum(cs.color);
    if (lb == null || lf == null) return;
    const ratio = (Math.max(lb, lf) + 0.05) / (Math.min(lb, lf) + 0.05);
    if (ratio < 2.5) contrastIssues.push({ ratio: Number(ratio.toFixed(2)), bg: cs.backgroundColor, fg: cs.color, cls: String(el.className || '').slice(0, 40) });
  });
  if (contrastIssues.length) out.issues.push({ type: 'code-contrast', detail: contrastIssues.slice(0, 6) });

  out.hasTabs = document.querySelectorAll('[role="tab"]').length;
  out.hasCanvas = document.querySelectorAll('canvas').length;
  return out;
};

/* ── 生命周期探针 ── */
async function lifecycleProbe(page, route, viewport, state) {
  const issues = [];
  if (NO_LIFECYCLE || state !== 'normal') return issues;

  // 1) F5 / 直链：reload 后不白屏、不被踢回登录
  const beforeUrl = page.url();
  await page.reload({ waitUntil: 'domcontentloaded' }).catch((e) => issues.push({ type: 'reload-failed', detail: String(e.message).slice(0, 120) }));
  await page.waitForTimeout(900);
  const after = await page.evaluate(() => ({ url: location.href, len: document.body?.innerText.trim().length || 0 }));
  if (after.len < 40) issues.push({ type: 'reload-blank', detail: after });
  if (!beforeUrl.includes('/login') && /\/login/.test(after.url)) issues.push({ type: 'reload-kicked-to-login', detail: after.url });

  // 2) 快速切 Tab：100ms 内 0→1→0，最终选中应与最后一次点击一致
  const tabs = page.locator('[role="tab"]');
  const tabCount = await tabs.count();
  if (tabCount >= 2) {
    try {
      await tabs.nth(0).click({ force: true, timeout: 1500 });
      await page.waitForTimeout(100);
      await tabs.nth(1).click({ force: true, timeout: 1500 });
      await page.waitForTimeout(100);
      await tabs.nth(0).click({ force: true, timeout: 1500 });
      await page.waitForTimeout(500);
      const selected = await page.evaluate(() => Array.from(document.querySelectorAll('[role="tab"]')).findIndex((t) => t.getAttribute('aria-selected') === 'true'));
      if (selected !== 0) issues.push({ type: 'rapid-tab-lost', detail: { selected, tabCount } });
    } catch (e) {
      issues.push({ type: 'rapid-tab-error', detail: String(e.message).slice(0, 120) });
    }
  }
  return issues;
}

function authContext(ctx, side, theme) {
  return ctx.addCookies([
    { name: 'wenflow_admin_token', value: ADMIN_TOKEN, domain: '127.0.0.1', path: '/' },
    { name: 'wenflow_token', value: USER_TOKEN, domain: '127.0.0.1', path: '/' },
  ]).then(() => ctx.addInitScript(({ th, sd }) => {
    try {
      localStorage.setItem('v2_theme', th);
      localStorage.setItem('wenflow-theme', th);
      localStorage.setItem('wf_admin_theme', th);
      if (sd === 'admin') localStorage.setItem('wenflow_admin_session', '1');
    } catch {}
  }, { th: theme, sd: side }));
}

async function runJob(browser, job) {
  const { route, viewport, state, side } = job;
  const ctx = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: viewport.dpr });
  await authContext(ctx, side, THEME);
  const page = await ctx.newPage();
  const errs = [];
  const http = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + String(e.message).slice(0, 160)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 160)); });
  page.on('response', (r) => {
    const u = r.url();
    if (!isBackendApi(u)) return;
    if (r.status() >= 400 && state !== 'error') http.push({ status: r.status(), url: u.replace(BASE, '').slice(0, 140) });
  });
  await installState(page, state);
  let data = { error: null };
  try {
    await page.goto(BASE + stateUrl(route.url, state), { waitUntil: 'domcontentloaded', timeout: 20000 });
    // 先等正文出现（最多 4s），再给渲染 250ms 沉降：复杂页首屏可能要 2-3s，
    // 固定 900ms 会把「慢」误判成「空白」；真空白仍会在超时后被抓到。
    await page.waitForFunction(
      () => (document.body?.innerText || '').trim().length >= 40,
      null,
      { timeout: 4000 },
    ).catch(() => {});
    await page.waitForTimeout(250);
    data = await page.evaluate(COLLECT);
    const life = await lifecycleProbe(page, route, viewport, state);
    data.issues = [...(data.issues || []), ...life];
  } catch (e) {
    data.error = String(e.message).slice(0, 200);
  }
  data.pageErrors = errs.slice(0, 8);
  data.httpErrors = http.slice(0, 8);
  const relevantErrs = state === 'error'
    ? errs.filter((e) => !/Failed to load resource|status of 500|Internal Server Error|injected failure|refresh\w* failed/i.test(e))
    : errs;
  if (relevantErrs.length) data.issues = [...(data.issues || []), { type: 'console-errors', detail: relevantErrs.slice(0, 5) }];
  if (http.length) data.issues = [...(data.issues || []), { type: 'http-errors', detail: http.slice(0, 5) }];

  // 缩放探针：常规本加载后实时切大屏再切移动端，只看溢出/canvas 归零
  if (!NO_LIFECYCLE && state === 'normal' && viewport.key === 'regular') {
    try {
      const seq = [];
      for (const [w, h] of [[2560, 1300], [390, 844]]) {
        await page.setViewportSize({ width: w, height: h });
        await page.waitForTimeout(500);
        const m = await page.evaluate(COLLECT);
        seq.push({ w, h, issues: m.issues.filter((i) => ['page-overflow', 'canvas-zero', 'right-overflow'].includes(i.type)) });
      }
      if (seq.some((s) => s.issues.length)) data.issues.push({ type: 'resize', detail: seq });
    } catch (e) {
      data.issues.push({ type: 'resize-error', detail: String(e.message).slice(0, 120) });
    }
  }

  const failed = !!data.error || (data.issues || []).length > 0;
  if (failed && !NO_SHOTS && viewport.key === 'regular') {
    const file = join(SHOTS, `${route.name}-${viewport.key}-${state}${THEME === 'light' ? '' : '-dark'}.png`);
    await page.screenshot({ path: file, fullPage: false }).catch(() => {});
    data.screenshot = file.replace(REPO + '\\', '').replace(REPO + '/', '');
  }

  await ctx.close();
  return {
    name: route.name,
    side,
    url: route.url,
    frozen: !!route.frozen,
    viewport: viewport.key,
    viewportSize: `${viewport.width}x${viewport.height}`,
    theme: THEME,
    state,
    finalUrl: data.finalUrl,
    bodyLen: data.bodyLen,
    error: data.error,
    issues: data.issues || [],
    pageErrors: data.pageErrors || [],
    httpErrors: data.httpErrors || [],
    screenshot: data.screenshot || null,
  };
}

async function slowProbe(browser, viewport, route, side) {
  if (NO_LIFECYCLE) return null;
  const ctx = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: viewport.dpr });
  await authContext(ctx, side, THEME);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message.slice(0, 120)));
  page.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 120)); });
  await page.route('**/api/**', async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    await sleep(1400);
    return r.continue();
  });
  await page.goto(BASE + stateUrl(route.url, 'normal'), { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(250);
  const early = await page.evaluate(() => ({
    text: document.body?.innerText || '',
    busy: !!document.querySelector('[aria-busy="true"], .mk-loading, .skl, .skeleton, .exec-skel'),
  }));
  const earlyEmpty = /暂无|没有数据|还没有|空空|无记录/.test(early.text) && !early.busy;
  await page.waitForTimeout(1800);
  await ctx.close();
  return { route: route.name, side, earlyEmpty, earlyBusy: early.busy, errors: errs.slice(0, 4) };
}

/* ── 任务池 ── */
const routes = [];
if (SIDE !== 'user') routes.push(...ADMIN_PAGES.map(([name, url, frozen]) => ({ name, url, side: 'admin', frozen })));
if (SIDE !== 'admin') routes.push(...USER_PAGES.map(([name, url, frozen]) => ({ name, url, side: 'user', frozen })));
const selectedRoutes = routes.filter((r) => !ONLY.size || ONLY.has(r.name));
const states = [...STATES];
const jobs = [];
for (const route of selectedRoutes) {
  for (const viewport of VIEWPORTS) {
    for (const state of states) jobs.push({ route, viewport, state, side: route.side });
  }
}

const browser = await chromium.launch({ headless: true });
const results = [];
let cursor = 0;
let done = 0;
async function worker() {
  while (cursor < jobs.length) {
    const job = jobs[cursor++];
    const r = await runJob(browser, job);
    results.push(r);
    done += 1;
    if (done % 10 === 0) console.log(`[audit] ${done}/${jobs.length} ${job.route.name} ${job.viewport.key} ${job.state} issues=${r.issues.length}`);
  }
}
await Promise.all(Array.from({ length: Math.max(1, Math.min(CONCURRENCY, jobs.length)) }, worker));

// 慢请求加载态抽检（关键页）
const slowTargets = selectedRoutes.filter((r) => ['overview', 'exec-logs', 'learner-state', 'knowledge-map', 'dashboard', 'people-account'].includes(r.name));
const slow = [];
for (const route of slowTargets) {
  const s = await slowProbe(browser, VIEWPORTS.find((v) => v.key === 'regular') || VIEWPORTS[0], route, route.side);
  if (s) slow.push(s);
}
await browser.close();

const report = {
  generatedAt: new Date().toISOString(),
  base: BASE,
  branch: execSync('git branch --show-current', { cwd: REPO }).toString().trim(),
  fixtures: { admin: adminRow.id, user: richRow.id, path: pathRow.id, task: taskRow.id },
  viewports: VIEWPORTS,
  states,
  theme: THEME,
  totals: {
    jobs: jobs.length,
    failed: results.filter((r) => r.error || r.issues.length).length,
    errors: results.filter((r) => r.error).length,
    console: results.filter((r) => r.pageErrors.length).length,
    http: results.filter((r) => r.httpErrors.length).length,
  },
  slow,
  results,
};
writeFileSync(join(OUT, 'lifecycle-and-dom.json'), JSON.stringify(report, null, 2));
console.log(`[audit] done ${results.length} jobs, failed=${report.totals.failed}, errors=${report.totals.errors}`);
