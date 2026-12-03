/**
 * 审计日志展开行：两处 2026-10-19 用户走查缺陷的护栏
 *
 * 1) 「旋转后大小不对了」——展开时 rotate(90deg) 原先挂在 <td class="log-arrow"> 上：格子是
 *    36×41.4 的非正方盒，旋转后外接盒实测变 42.1×36（横向撑出列 6px、纵向缩 5px），字形还因为
 *    绕格心而非自身中心旋转右移约 10px。现改转内层 1em 正方盒（.log-arrow__i）。
 *    2026-11-09 审计（图 6）：那枚缩小深灰 ▸ 连表头都没有，已整列换成带「详情」表头的
 *    操作列 + 行内真按钮（aria-expanded），箭头相关的白盒锁随实现一并退役。
 * 2) 「文案位置不对」——展开区口径行原为 justify-content: space-between，把客户端 UA 甩到
 *    块右缘（实测请求行止于 x=1211、UA 起于 x=1748），与它描述的请求行脱开 536px。
 *
 * 前者靠 CSS 白盒锁（同 token-cost-layout.test.ts 的 read/block 手法），后者两种都锁。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createRouter, createMemoryHistory } from 'vue-router';
import { nextTick } from 'vue';
import AuditLogs from '../AuditLogs.vue';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(resolve(here, '..', 'AuditLogs.vue'), 'utf8');

/** 取某条规则块的声明体；选择器按「行首」锚定，避免 `.log-arrow__i` 误命中
    `.log-tr--open .log-arrow__i` 这类组合选择器；找不到返回空串 */
function block(css: string, selector: string): string {
  const pattern = new RegExp('^' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'm');
  return css.match(pattern)?.[1] ?? '';
}

const h = vi.hoisted(() => ({ getLogs: vi.fn(), getStats: vi.fn() }));

const { apiObject } = vi.hoisted(() => ({
  apiObject: (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

vi.mock('@/api/adminApi', () => ({
  adminAuditApi: { getAuditLogs: h.getLogs, getAuditStats: h.getStats },
  adminAgentsApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject()
}));

/** 一条带 UA 的运维审计（展开后才有 payload 行） */
const row = {
  id: 'a1',
  adminName: 'admin@wenflow.local',
  action: 'virtual-session-step',
  targetType: 'virtual-session',
  targetId: '9ec1696e-38b8-4d7a-8799-5d3829de4a13',
  method: 'POST',
  path: '/api/admin/virtual-learners/sessions/9ec1696e-38b8-4d7a-8799-5d3829de4a13/teaching-step',
  statusCode: 200,
  durationMs: 140300,
  userAgent: 'Python-urllib/3.10',
  requestJson: '{"sessionId":"s1"}',
  traceId: 'trace-abc-123',
  success: true,
  createdAt: '2026-10-18T23:23:55'
};

async function mountAudit() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/admin/:page?', component: { template: '<div />' } }]
  });
  await router.push('/admin/audit-logs');
  await router.isReady();
  const w = mount(AuditLogs, { global: { plugins: [router] } });
  await flushPromises();
  await flushPromises();
  return w;
}

describe('审计日志展开行：箭头旋转与展开区口径行位置', () => {
  beforeEach(() => {
    h.getLogs.mockReset();
    h.getStats.mockReset();
    h.getLogs.mockImplementation(async () => ({
      data: { data: { logs: [row], attempts: [row], pagination: { total: 1, page: 1, limit: 30 } } }
    }));
    h.getStats.mockResolvedValue({ data: { data: { stats: { total: 1, failed: 0 } } } });
    window.scrollTo = vi.fn();
  });

  it('箭头列已退役：不再有 .log-arrow / .log-arrow__i 的死样式（2026-11-09 图 6）', () => {
    // 整列换成带「详情」表头的操作列后，箭头相关的样式必须一并删除（否则是死 CSS）
    expect(block(SRC, '.log-arrow')).toBe('');
    expect(block(SRC, '.log-arrow__i')).toBe('');
    expect(SRC).not.toContain('.log-arrow');
    // 末列不再用 36px 的 aria-hidden 空表头
    expect(SRC).not.toContain('th:last-child { width: 36px');
  });

  it('行内展开已退役：原始 JSON 只进右侧抽屉，表格里不再有 payload 行', () => {
    expect(SRC).not.toContain('log-payload-row')
    expect(SRC).not.toContain(':colspan="visibleAlCols"')
    expect(SRC).toContain('AdminDetailDrawer')
    expect(SRC).toContain('<pre class="code-block">')
  });

  it('点击行/详情按钮：右侧抽屉打开，请求元数据与目标 ID 都在抽屉内', async () => {
    const w = await mountAudit();
    const tr = w.find('tr.log-tr');
    await tr.trigger('click');
    await nextTick();

    // 末列表头恢复全站统一的「操作」（2026-12-03），按钮 aria-expanded 指向全局详情抽屉。
    const header = w.findAll('th').find((th) => th.text().trim() === '操作');
    expect(header?.exists()).toBe(true);
    const btn = w.find('.al-table .mk-actions button.mk-link');
    expect(btn.exists()).toBe(true);
    expect(btn.text()).toBe('详情');
    expect(btn.attributes('aria-expanded')).toBe('true');
    expect(btn.attributes('aria-controls')).toBe('audit-detail-drawer');

    // 抽屉：事实网格 + 可折叠请求元数据（UA 收在这里）+ 原始请求代码块
    const drawer = w.find('#audit-detail-drawer');
    expect(drawer.exists()).toBe(true);
    expect(drawer.text()).toContain('admin@wenflow.local');
    expect(drawer.text()).toContain('复制目标 ID');
    // 2026-12-02：审计详情挂执行日志入口（trace 优先；无 trace 时落到会话 id）
    expect(drawer.text()).toContain('查看关联执行日志 →');
    expect(drawer.text()).toContain('trace-abc-123');
    const ua = drawer.find('.al-drawer__meta');
    expect(ua.exists()).toBe(true);
    expect(ua.text()).toContain('Python-urllib/3.10');
    expect(drawer.find('pre.code-block').exists()).toBe(true);

    // 表格主干不再出现 <pre>
    expect(w.find('.al-table pre').exists()).toBe(false);

    w.unmount();
  });

  it('登录审计：成功行原因留 —，操作列不加箭头', async () => {
    h.getLogs.mockImplementation(async () => ({
      data: {
        data: {
          logs: [],
          attempts: [{
            id: 'l1', scope: 'admin', username: 'admin@wenflow.local', ip: '127.0.0.1',
            success: true, reason: '登录成功', createdAt: '2026-12-02T10:00:00'
          }],
          pagination: { total: 1, page: 1, limit: 30 }
        }
      }
    }));
    const w = await mountAudit();
    const loginTab = w.findAll('.tab').find((t) => t.text() === '登录审计')!;
    await loginTab.trigger('click');
    await flushPromises();
    await nextTick();

    const tr = w.find('.al-login-table tr.log-tr');
    expect(tr.exists()).toBe(true);
    expect(tr.text()).not.toContain('登录成功');
    expect(tr.findAll('td')[4].text().trim()).toBe('—');
    expect(tr.find('.mk-actions, .al-act').text()).toContain('查看会话');
    expect(tr.find('.al-act').text()).not.toContain('→');

    w.unmount();
  });

  it('动作类别快筛：系统与安全 / 仿真操控（source 锁）', () => {
    expect(SRC).toContain('categoryOptions')
    expect(SRC).toContain("{ value: 'system', label: '系统与安全' }")
    expect(SRC).toContain("{ value: 'simulation', label: '仿真操控' }")
    expect(SRC).toContain('category: categoryFilter.value || undefined')
  });
});
