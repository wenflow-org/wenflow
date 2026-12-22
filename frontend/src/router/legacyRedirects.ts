import type { RouteRecordRaw } from 'vue-router';
import { detailPathOf } from '@/views/admin/admin-shell/detailPaths';
import {
  SYSTEM_SETTINGS_PATH,
  canonicalSystemSettingsTab,
  isSystemSettingsPath,
} from '@/views/admin/systemSettingsTabs';

/** 去掉指定 query 键；保留 refresh / focus 等无关定位参数 */
function withoutLegacyKeys(query: Record<string, unknown>, keys: string[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(query)) {
    if (keys.includes(key) || value == null) continue;
    out[key] = Array.isArray(value) ? value.map(String) : String(value);
  }
  return out;
}

/**
 * 健康中心 2026-12-18 收成单页（不再有页签）、技能核查并入 Skill 目录：
 * - /admin/health-center?tab=recon|completion → /admin/skills（清掉旧对账定位键）
 * - /admin/health-center?tab=health|drift → 停留在健康中心单页，只抹掉 tab 键
 * - /admin/skills?tab=recon|completion → 留在 Skill 目录，清掉旧对账键（不再改投健康中心）
 */
export function legacyHealthTabRedirect(to: {
  path: string;
  query: Record<string, unknown>;
}): { path: string; query: Record<string, string | string[]>; replace: true } | null {
  const tab = typeof to.query.tab === 'string' ? to.query.tab : '';
  if (!tab) return null;
  const isRecon = tab === 'recon' || tab === 'completion';
  const reconKeys = ['tab', 'recon', 'diff', 'check'];
  if (to.path === '/admin/skills' && isRecon) {
    return { path: '/admin/skills', query: withoutLegacyKeys(to.query, reconKeys), replace: true };
  }
  if (to.path !== '/admin/health-center') return null;
  if (isRecon) {
    return { path: '/admin/skills', query: withoutLegacyKeys(to.query, reconKeys), replace: true };
  }
  return { path: '/admin/health-center', query: withoutLegacyKeys(to.query, ['tab']), replace: true };
}

/**
 * 系统设置 ?tab= 规范化（2026-12-18 B-F2；配合 B-END-BROWSER §3.2 / B-END-FRICTION F2）：
 * - 已下线的插件页签 ?tab=addons 与任何未知/缺失的 ?tab= → 规范首页签 ?tab=api；
 * - 合法页签 api | export | security | access | tools 原样保留；
 * - 其它 query（focus / user / sessionId 等）与 hash 原样带走，路径归一为无尾斜杠；
 * - 只在「当前值不是规范值」时返回 replace 目标：规范后 raw === canonical 直接放行，
 *   重入本函数不会再次改写（无重定向回环）。
 * 与 SystemSettings.vue 的页内 watcher 共用 canonicalSystemSettingsTab 这一份判定。
 */
export function legacySystemSettingsTabRedirect(to: {
  path: string
  query: Record<string, unknown>
  hash?: string
}): { path: string; query: Record<string, string | string[]>; hash?: string; replace: true } | null {
  if (!isSystemSettingsPath(to.path)) return null
  const raw = to.query.tab
  const canonical = canonicalSystemSettingsTab(raw)
  if (raw === canonical && to.path === SYSTEM_SETTINGS_PATH) return null
  // 原地替换 tab（保持其它 query 的先后顺序）；缺失 tab 时补在末尾。
  const query: Record<string, string | string[]> = {}
  for (const [key, value] of Object.entries(to.query)) {
    if (value == null) continue
    if (key === 'tab') {
      query.tab = canonical
      continue
    }
    query[key] = Array.isArray(value) ? value.map(String) : String(value)
  }
  if (!('tab' in query)) query.tab = canonical
  return {
    path: SYSTEM_SETTINGS_PATH,
    query,
    ...(to.hash ? { hash: to.hash } : {}),
    replace: true,
  }
}

/** 拆页重定向用：去掉 query 里的 tab 键（tab 已映射为目标页面路径） */
function stripTab(to: { query: Record<string, unknown> }): Record<string, unknown> {
  const q: Record<string, unknown> = { ...to.query };
  delete q.tab;
  return q;
}

/**
 * 历史 URL 兼容重定向清单（旧 → 新）
 *
 * 集中存放所有已下线/迁移/收敛页面的路由别名，保持主路由表 index.ts 聚焦现行页面架构；
 * 页面新增、下线、改名的历史统一记在 CHANGELOG.md。
 */
export const legacyRedirects: RouteRecordRaw[] = [
  // 新稿预览地址 → 正式路径
  { path: '/next', redirect: '/' },
  { path: '/next/vision', redirect: '/vision' },

  // 旧个人中心与顶层路径 → 正式 /user/* 路径（书签/外链兼容）
  { path: '/profile', redirect: '/user/account' },
  { path: '/settings', redirect: '/user/settings' },
  { path: '/agent-logs', redirect: '/user/agent-logs' },
  { path: '/achievements', redirect: '/user/achievements' },
  { path: '/learning-history', redirect: '/user/learning-history' },

  // 旧版 /admin/console/:page → 新平级 URL（书签/外链兼容）
  {
    path: '/admin/console/:page?',
    redirect: (to) => ({ path: `/admin/${(to.params.page as string) || 'overview'}` }),
  },
  {
    // Skill 详情深链兼容（设计页平铺后收敛）：单段 /admin/skills/:id 现在是真实详情路由，
    // 这里只兜多段旧路径；旧 ?tab= 映射进详情页独立键 ?skdTab=
    path: '/admin/skills/:agentId+',
    redirect: (to) => {
      const rawId = to.params.agentId;
      const id = Array.isArray(rawId) ? String(rawId[0] ?? '') : String(rawId ?? '');
      const q: Record<string, string> = {};
      const tab = typeof to.query.tab === 'string' ? to.query.tab : '';
      if (tab) q.skdTab = tab;
      return { path: detailPathOf('skills', 'skill', id), query: q };
    },
  },
  { path: '/admin/profile-learner-models/:userId?', redirect: '/admin/learner-state' },
  { path: '/admin/users', redirect: '/admin/people' },
  {
    path: '/admin/prompt-eval',
    redirect: (to) => ({ path: '/admin/skills', query: stripTab(to) }),
  },
  { path: '/admin/learner-center', redirect: '/admin/learner-state' },
  {
    // 旧合并宿主：/admin/sessions（tab 映射到对应独立页）
    path: '/admin/sessions',
    redirect: (to) => {
      const tab = typeof to.query.tab === 'string' ? to.query.tab : '';
      if (tab === 'conversations') return { path: '/admin/goal-conversations', query: stripTab(to) };
      if (tab === 'paths') return { path: '/admin/learning-paths', query: stripTab(to) };
      return { path: '/admin/teaching-sessions', query: stripTab(to) };
    },
  },
  {
    path: '/admin/agent-registry/:agentId?',
    redirect: () => ({ path: '/admin/orchestrator' }),
  },
  {
    path: '/admin/skill-workbench/:agentId',
    redirect: (to) => ({
      path: detailPathOf('skills', 'skill', String(to.params.agentId)),
    }),
  },
  {
    path: '/admin/topology',
    redirect: () => ({ path: '/admin/orchestrator' }),
  },
  { path: '/admin/prompt-workbench', redirect: '/admin/skill-workbench' },
  {
    // 会话座舱是详情子路径：旧深链落到虚拟学习者场景的 sessions/:id
    path: '/admin/virtual-session/:sessionId',
    redirect: (to) => ({
      path: detailPathOf('virtual-learners', 'session', String(to.params.sessionId)),
    }),
  },
  { path: '/admin/virtual-learners/:pathMatch(.*)+', redirect: '/admin/virtual-learners' },
  { path: '/admin/prompt-call-logs', redirect: '/admin/execution-logs' },
  { path: '/admin/event-center', redirect: '/admin/execution-logs' },
  {
    // 答案暴露日志并入执行日志页签（2026-12-22）：旧独立页 URL 改投并带上页签
    path: '/admin/answer-exposure-logs',
    redirect: (to) => ({ path: '/admin/execution-logs', query: { ...to.query, tab: 'answer-exposure' } }),
  },
  {
    path: '/admin/health',
    redirect: (to) => ({ path: '/admin/health-center', query: to.query }),
  },
  { path: '/admin/traces', redirect: '/admin/execution-logs' },
  { path: '/admin/trace-waterfall', redirect: '/admin/execution-logs' },
  {
    path: '/admin/batch-experiments',
    redirect: (to) => ({ path: '/admin/virtual-learners', query: to.query }),
  },
  {
    path: '/admin/models',
    redirect: (to) => ({ path: '/admin/system-settings', query: { ...to.query, tab: 'api' } }),
  },
  {
    // 旧模型与接入独立页 → 系统设置对应页签
    path: '/admin/api-config',
    redirect: (to) => {
      const tab = typeof to.query.tab === 'string' ? to.query.tab : '';
      const rest = { ...to.query };
      delete rest.tab;
      if (tab === 'addons') return { path: '/admin/system-settings', query: { ...rest, tab: 'api' } };
      if (tab === 'virtual') return { path: '/admin/virtual-learners', query: rest };
      if (tab === 'security') return { path: '/admin/system-settings', query: { ...rest, tab: 'access' } };
      return { path: '/admin/system-settings', query: { ...rest, tab: 'api' } };
    },
  },
  {
    path: '/admin/addons',
    redirect: (to) => ({ path: '/admin/system-settings', query: { ...to.query, tab: 'api' } }),
  },
  {
    path: '/admin/external-capabilities',
    redirect: (to) => ({ path: '/admin/system-settings', query: { ...to.query, tab: 'api' } }),
  },
  { path: '/admin/orchestration', redirect: '/admin/orchestrator' },
  {
    path: '/admin/ops-center',
    redirect: (to) => {
      const tab = typeof to.query.tab === 'string' ? to.query.tab : '';
      const rest = { ...to.query };
      delete rest.tab;
      if (tab === 'export' || tab === 'security' || tab === 'access' || tab === 'tools') {
        return { path: '/admin/system-settings', query: { ...rest, tab } };
      }
      return { path: '/admin/health-center', query: rest };
    },
  },
  {
    // 运维工具 2026-12-17 放回系统设置 tools 页签：旧独立页 / 旧 devtools 统一改投该页签
    path: '/admin/ops-tools',
    redirect: (to) => ({ path: '/admin/system-settings', query: { ...to.query, tab: 'tools' } }),
  },
  {
    path: '/admin/devtools',
    redirect: (to) => ({ path: '/admin/system-settings', query: { ...to.query, tab: 'tools' } }),
  },
  {
    path: '/admin/export-data',
    redirect: () => ({ path: '/admin/system-settings', query: { tab: 'export' } }),
  },
  { path: '/admin/content', redirect: '/admin/learning-paths' },
  { path: '/admin/ops-content', redirect: '/admin/learning-paths' },
  {
    path: '/admin/announcements',
    redirect: (to) => ({ path: '/admin/ops-hub', query: { ...to.query, tab: 'announce' } }),
  },
  {
    path: '/admin/notifications',
    redirect: (to) => ({ path: '/admin/ops-hub', query: { ...to.query, tab: 'inapp' } }),
  },
  {
    path: '/admin/messages',
    redirect: (to) => ({ path: '/admin/ops-hub', query: { ...to.query, tab: 'announce' } }),
  },
  {
    path: '/admin/feedback',
    redirect: (to) => ({ path: '/admin/ops-hub', query: { ...to.query, tab: 'feedback' } }),
  },
  {
    path: '/admin/ops-achievements',
    redirect: (to) => ({ path: '/admin/ops-hub', query: { ...to.query, tab: 'achievements' } }),
  },
  {
    path: '/admin/achievements',
    redirect: (to) => ({ path: '/admin/ops-hub', query: { ...to.query, tab: 'achievements' } }),
  },
  {
    path: '/admin/session-security',
    redirect: (to) => ({ path: '/admin/system-settings', query: { ...to.query, tab: 'security' } }),
  },
  {
    path: '/admin/access-control',
    redirect: (to) => ({ path: '/admin/system-settings', query: { ...to.query, tab: 'access' } }),
  },
];
