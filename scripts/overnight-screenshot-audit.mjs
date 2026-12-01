/**
 * 定点截图审计（过夜审计 2026-11-30）
 * 只做截图，不改数据；供人工/模型目检颜色、遮挡、密度与暗色。
 */
import { readFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { auditPages } from './lib/audit-route-matrix.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const OUT = join(REPO, '.tmp-overnight-audit');
const API = process.env.AUDIT_API || 'http://127.0.0.1:3012';
const UI = process.env.AUDIT_BASE || 'http://127.0.0.1:5174';
const SHOTS = join(OUT, 'screenshots');
mkdirSync(SHOTS, { recursive: true });

const reqRoot = createRequire(join(REPO, 'package.json'));
const reqBackend = createRequire(join(REPO, 'backend', 'package.json'));
const { chromium } = reqRoot('playwright');
const sqlite3 = reqBackend('sqlite3');
const jwt = reqBackend('jsonwebtoken');

function readEnv(key) {
  const env = readFileSync(join(REPO, 'backend', '.env'), 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const m = line.match(new RegExp(`^\\s*${key}\\s*=\\s*(.*)\\s*$`));
    if (m) return m[1].replace(/^["']|["']$/g, '');
  }
  return '';
}
const SECRET = readEnv('JWT_SECRET');

const db = await new Promise((resolve, reject) => {
  const d = new sqlite3.Database(join(OUT, 'db', 'audit-dev.db'), sqlite3.OPEN_READONLY, (e) => (e ? reject(e) : resolve(d)));
});
const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
const rich = (await all("select u.id,u.name,count(lp.id) c from users u join learning_paths lp on lp.\"userId\"=u.id group by u.id order by c desc limit 1"))[0];
const admin = (await all("select id,email from users where role='admin' order by createdAt asc limit 1"))[0];
const path = (await all('select id from learning_paths where "userId"=? order by createdAt desc limit 1', [rich.id]))[0];
const task = (await all('select id from subtasks where "userId"=? order by "order" asc limit 1', [rich.id]))[0];
db.close();

const userToken = jwt.sign(
  { userId: rich.id, name: rich.name, purpose: 'access', type: 'user' },
  SECRET,
  { algorithm: 'HS256', expiresIn: '3h', issuer: 'wenflow', audience: 'wenflow:user' },
);
const adminToken = jwt.sign(
  { userId: admin.id, email: admin.email, isAdmin: true, type: 'admin' },
  SECRET,
  { algorithm: 'HS256', expiresIn: '3h', issuer: 'wenflow', audience: 'wenflow:admin' },
);

const VIEWPORTS = [
  { key: 'mobile', width: 390, height: 844, dpr: 3 },
  { key: 'compact', width: 1280, height: 680, dpr: 1.5 },
  { key: 'regular', width: 1536, height: 780, dpr: 1.25 },
  { key: 'large', width: 2560, height: 1300, dpr: 1.5 },
];

const AUDIT_CONTEXT = { learnerId: rich.id, pathId: path.id, taskId: task.id };
/** 定点截图只取关键页（全量矩阵由 overnight-ui-audit 跑）；名字仍从共享矩阵解析，避免旧重定向进截图。 */
const ADMIN = auditPages('admin', AUDIT_CONTEXT)
  .filter(([name]) => [
    'overview', 'people', 'learner-state', 'exec-logs', 'exec-trace',
    'health-center', 'ops-hub-announce', 'system-settings-api', 'session-audit',
  ].includes(name))
  .map(([name, url]) => [name, url]);
const USER = auditPages('user', AUDIT_CONTEXT)
  .filter(([name]) => [
    'dashboard', 'learning-state', 'knowledge-map', 'learn',
    'goal-conversation', 'user-settings', 'library',
  ].includes(name))
  .map(([name, url]) => [name, url]);

const browser = await chromium.launch();
const capture = async (items, side, theme, viewports) => {
  for (const vp of viewports) {
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: vp.dpr });
    const cookies = side === 'admin'
      ? [{ name: 'wenflow_admin_token', value: adminToken, domain: '127.0.0.1', path: '/' }]
      : [{ name: 'wenflow_token', value: userToken, domain: '127.0.0.1', path: '/' }];
    await ctx.addCookies(cookies);
    await ctx.addInitScript(({ t, sd }) => {
      localStorage.setItem('v2_theme', t);
      localStorage.setItem('wenflow-theme', t);
      localStorage.setItem('wf_admin_theme', t);
      if (sd === 'admin') localStorage.setItem('wenflow_admin_session', '1');
    }, { t: theme, sd: side });
    const page = await ctx.newPage();
    for (const [name, pathname] of items) {
      try {
        await page.goto(UI + pathname, { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(1500);
        const file = join(SHOTS, `${name}-${vp.key}-${theme}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(`[shot] ${name} ${vp.key} ${theme} -> ${file}`);
      } catch (e) {
        console.log(`[shot] FAIL ${name} ${vp.key} ${theme}: ${String(e.message).slice(0, 120)}`);
      }
    }
    await ctx.close();
  }
};

await capture(ADMIN, 'admin', 'light', VIEWPORTS);
await capture(USER, 'user', 'light', VIEWPORTS);
await capture(ADMIN, 'admin', 'dark', VIEWPORTS.filter((v) => v.key === 'regular'));
await capture(USER, 'user', 'dark', VIEWPORTS.filter((v) => v.key === 'regular'));
await browser.close();
console.log('[shot] done');
