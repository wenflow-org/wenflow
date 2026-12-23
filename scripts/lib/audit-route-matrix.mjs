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
 * - 管理端：`{{learnerId}}` 用于 /admin/people/:id，`{{pathId}}` 用于 /admin/learning-paths/:id
 *   （路径深链适配层，解析后会换成对应会话座舱），`{{sessionId}}` 用于
 *   /admin/learning-paths/real-sessions/:id?stage=path —— 这里的 id 是真实会话
 *   （goal conversation，`gc_…`），不是教学会话 UUID；用户端 `{{sessionId}}` 仍是
 *   评估页的课堂会话 UUID。两侧上下文可由调用方分别传入，互不污染。
 * - 2026-12-18（B-F2）：矩阵只登记现行 canonical 路由；旧深链别名（orchestrator ?tab=routing|
 *   governance、execution-logs ?tab=logs|trace、?tab=cost、skills?tab=run、system-settings?tab=addons、
 *   `?view=&id=` 详情）不再入场——它们由 router 规范化到 canonical 地址，另有单测守住。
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
