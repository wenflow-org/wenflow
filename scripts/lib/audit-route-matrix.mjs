/**
 * 审计脚本路由矩阵（2026-12-01 全项目审计 P2）。
 *
 * 背景：v4 / overnight / screenshot / admin 四套审计脚本各维护一份页面清单，
 * 路由改投后清单没有同步——`/admin/prompt-eval`、`/admin/ops-center`、
 * `/admin/skills?tab=health` 等早已是重定向，`/admin/session-audit`、`/admin/addons`、
 * `/admin/system-settings` 反而从未被扫到。矩阵收进 audit-route-matrix.json，
 * 所有脚本从这里取页面，避免再各写一份。
 *
 * `{{learnerId}}` / `{{pathId}}` / `{{taskId}}` / `{{sessionId}}` 由调用方注入；
 * 缺少上下文的详情页直接跳过，不生成 `/undefined` 这类假页面。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MATRIX_PATH = join(HERE, '..', 'audit-route-matrix.json');

export const AUDIT_ROUTE_MATRIX = JSON.parse(readFileSync(MATRIX_PATH, 'utf8'));

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

/**
 * 取某一侧的可访问页面。
 * @returns {Array<[name: string, url: string, frozen: boolean, tier: boolean]>}
 *   保持元组格式，兼容既有脚本的 `[name, url]` / `[name, url, frozen]` 解构。
 */
export function auditPages(side, context = {}) {
  const pages = AUDIT_ROUTE_MATRIX[side];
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
    return [[page.name, url, Boolean(page.frozen), Boolean(page.tier)]];
  });
}
