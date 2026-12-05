// @vitest-environment node
/**
 * 审计脚本路由矩阵（2026-12-01 全项目审计 P2）：
 *
 * 四条审计脚本共用 scripts/audit-route-matrix.json。本测试锁三件事：
 * ① 矩阵只收真实可达页面，不再保留已改投的重定向别名；
 * ② 当前场景（session-audit / system-settings 页签（含插件）/ library / 课程评估）都在表里；
 * ③ 所有脚本都从共享矩阵取页面，不再各写一份会腐烂的数组。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

type AuditPage = [name: string, url: string, frozen: boolean, tier: boolean];
type AuditPages = (side: string, context?: Record<string, string | undefined>) => AuditPage[];

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../../../../..');
const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');

const CONTEXT = { learnerId: 'u-1', pathId: 'p-1', taskId: 't-1', sessionId: 's-1' };

/**
 * 与 scripts/lib/audit-route-matrix.mjs 同一解析规则。
 * Vitest 不允许直接 import 前端 root 之外的 .mjs，所以这里对同一份 JSON 执行；
 * 下面另有一条测试锁定脚本侧实现仍引用该 JSON，避免两边分叉。
 */
const MATRIX = JSON.parse(read('scripts/audit-route-matrix.json')) as Record<
  string,
  Array<{ name: string; url: string; frozen?: boolean; tier?: boolean }>
>;
const PLACEHOLDER = /\{\{(\w+)\}\}/g;

const auditPages: AuditPages = (side, context = {}) => {
  const pages = MATRIX[side];
  if (!Array.isArray(pages)) throw new Error(`未知审计侧: ${side}`);
  return pages.flatMap((page) => {
    let missing = '';
    const url = String(page.url || '').replace(PLACEHOLDER, (_match, key) => {
      const value = context[key];
      if (value === undefined || value === null || value === '') {
        missing = key;
        return '';
      }
      return encodeURIComponent(String(value));
    });
    if (missing) return [];
    return [[page.name, url, Boolean(page.frozen), Boolean(page.tier)] as AuditPage];
  });
};

const names = (pages: AuditPage[]) => pages.map(([name]) => name);
const urls = (pages: AuditPage[]) => pages.map(([, url]) => url);

describe('审计脚本共享路由矩阵', () => {
  it('管理员侧：名称/URL 不重复，覆盖当前真实场景与页签', () => {
    const admin = auditPages('admin', CONTEXT);
    expect(admin.length).toBeGreaterThanOrEqual(30);
    expect(new Set(names(admin)).size, '路由名不能重复').toBe(admin.length);
    expect(new Set(urls(admin)).size, '同一 URL 不重复扫').toBe(admin.length);

    const expected = [
      'overview', 'glossary', 'people', 'learner-state', 'session-audit',
      'system-settings-api', 'system-settings-addons', 'system-settings-export', 'system-settings-security', 'system-settings-access',
      'ops-hub-feedback', 'ops-hub-achievements', 'ops-hub-announce', 'ops-hub-inapp',
      'exec-logs', 'exec-trace', 'exec-cost', 'skill-detail', 'user-detail', 'path-detail',
    ];
    for (const name of expected) expect(names(admin), `缺少 ${name}`).toContain(name);
  });

  it('学习端：覆盖资料库、课程评估与个人中心全部页面', () => {
    const user = auditPages('user', CONTEXT);
    expect(new Set(names(user)).size).toBe(user.length);
    expect(new Set(urls(user)).size).toBe(user.length);

    for (const name of [
      'dashboard', 'library', 'learning-paths', 'learning-state', 'knowledge-map',
      'path-detail', 'learn', 'evaluation', 'goal-conversation',
      'user-account', 'user-agent-logs', 'user-settings', 'user-achievements', 'user-learning-history',
    ]) {
      expect(names(user), `缺少 ${name}`).toContain(name);
    }
  });

  it('不再收录已改投的旧 URL / 退役页签', () => {
    const adminUrls = urls(auditPages('admin', CONTEXT));
    const userUrls = urls(auditPages('user', CONTEXT));
    const retiredPath = [
      '/admin/prompt-eval',
      '/admin/prompt-workbench',
      '/admin/ops-center',
      '/admin/api-config',
      '/admin/sessions',
      '/admin/skill-workbench',
      '/admin/users',
      '/admin/learner-center',
      '/admin/feedback',
      '/admin/announcements',
      '/admin/session-security',
      '/admin/trace-waterfall',
      '/admin/addons',
    ];
    for (const url of adminUrls) {
      const path = new URL(url, 'http://audit.local').pathname;
      expect(retiredPath, `${url} 已是重定向别名`).not.toContain(path);
    }
    for (const query of [
      '?tab=health', '?tab=drift', '?tab=recon', '?tab=model-routing', '?tab=todo',
    ]) {
      expect(adminUrls.some((url) => url.includes(query)), `${query} 是退役页签`).toBe(false);
    }
    expect(userUrls).not.toContain('/learning-history');
    expect(userUrls).not.toContain('/profile');
  });

  it('缺少详情上下文时跳过该页，不生成 /undefined', () => {
    const adminNoDetail = auditPages('admin', {});
    expect(names(adminNoDetail)).not.toContain('user-detail');
    expect(names(adminNoDetail)).not.toContain('path-detail');
    for (const [, url] of adminNoDetail) expect(url).not.toContain('undefined');

    const userNoSession = auditPages('user', { pathId: 'p-1', taskId: 't-1' });
    expect(names(userNoSession)).not.toContain('evaluation');
    for (const [, url] of userNoSession) expect(url).not.toContain('undefined');

    const withSession = auditPages('user', CONTEXT);
    expect(names(withSession)).toContain('evaluation');
    expect(urls(withSession)).toContain('/learn/t-1/evaluation/s-1');
  });

  it('详情页参数做 URL 编码', () => {
    const admin = auditPages('admin', { ...CONTEXT, learnerId: 'u 1', pathId: 'p/1' });
    expect(urls(admin)).toContain('/admin/people?view=learner&id=u%201');
    expect(urls(admin)).toContain('/admin/learning-paths?view=path&id=p%2F1');
  });

  it('管理员路由首段都能在 manifest 的场景 id 里找到', () => {
    const manifest = read('frontend/src/views/admin-redesign/manifest.ts');
    const sceneIds = new Set([...manifest.matchAll(/\bid:\s*'([^']+)'/g)].map((m) => m[1]));
    for (const [name, url] of auditPages('admin', CONTEXT)) {
      const segment = new URL(url, 'http://audit.local').pathname.split('/')[2];
      expect(sceneIds.has(segment), `${name} 指向不存在的 scene: ${segment}`).toBe(true);
    }
  });

  it('学习端路由都能在 router 里找到对应 path', () => {
    const router = read('frontend/src/router/index.ts');
    const patterns = [...router.matchAll(/\bpath:\s*'([^']+)'/g)].map((m) => m[1]);
    const toRegex = (pattern: string) =>
      new RegExp(
        `^${pattern
          .replace(/\/:pathMatch\(\.\*\)\*/g, '(?:/.*)?')
          .replace(/\/:pathMatch\(\.\*\)\+/g, '/.+')
          .replace(/\/:(\w+)\?/g, '(?:/[^/]+)?')
          .replace(/:(\w+)\+/g, '.+')
          .replace(/:(\w+)/g, '[^/]+')
          .replace(/\//g, '\\/')}$`
      );
    const compiled = patterns.map(toRegex);
    for (const [name, url] of auditPages('user', CONTEXT)) {
      const pathname = new URL(url, 'http://audit.local').pathname;
      expect(compiled.some((re) => re.test(pathname)), `${name} 指向不存在的 route: ${pathname}`).toBe(true);
    }
  });

  it('四套审计脚本都从共享矩阵取页面', () => {
    for (const file of [
      'scripts/overnight-ui-audit.mjs',
      'scripts/v4-ui-audit.mjs',
      'scripts/overnight-screenshot-audit.mjs',
      'scripts/admin-audit.mjs',
      'scripts/admin-explore.mjs',
    ]) {
      expect(read(file), `${file} 未接共享矩阵`).toContain("from './lib/audit-route-matrix.mjs'");
    }
    const lib = read('scripts/lib/audit-route-matrix.mjs');
    expect(lib).toContain("join(HERE, '..', 'audit-route-matrix.json')");
    expect(lib).toContain('encodeURIComponent');
  });
});
