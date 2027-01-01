/**
 * AdminConsole 导航冒烟（J P0）：
 * 真实挂载 AdminConsole（mock 掉 API 层），验证
 * 1. boot 流程完成（loadLiveData 对 mock API 容错 → 不整页报错）
 * 2. manifest 全部菜单项（阶段 1 收敛后 14 项）逐一点击 → 路由跳转 /admin/:id + 对应页面组件真正渲染
 * 3. 深链直达 /admin/:page 渲染对应页面；未知 page **先提示「未知管理页」再回退 /admin/overview**
 *    （2026-11-09 走查修正记录：这条曾被误读成「静默落总览」，其实有 toast 与 URL 归一）
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createRouter, createMemoryHistory, RouterView } from 'vue-router';
import { defineComponent, h, nextTick } from 'vue';
import AdminShell from '../AdminShell.vue';
import { SCENE_COMPONENTS, LIST_SCROLL_MEMORY, listScrollKeyOf } from '../admin-shell/scenes';
import { adminRoutes } from '@/router/adminRoutes';
import { ADMIN_SCENES } from '../manifest';
import Overview from '../Overview.vue';
import { intent, subPage, openSubPage, closeSubPage } from '../store';

/** API 层整体 mock：任意方法返回 { data: {} }（空数据成功响应），函数型导出为 noop/成功 */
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
  adminAuthApi: apiObject(),
  adminSkillsApi: apiObject(),
  adminMcpApi: apiObject(),
  adminGlossaryApi: apiObject(),
  adminAnnouncementsApi: apiObject(),
  adminPlatformSettingsApi: apiObject(),
  adminAuditApi: apiObject(),
  adminFieldRoutingsApi: apiObject(),
  adminPromptWorkbenchApi: apiObject(),
  adminFeedbackApi: apiObject(),
  adminGoalConversationsApi: apiObject(),
  adminRuntimeDefinitionsApi: apiObject(),
  adminPromptOpsApi: apiObject(),
  adminHealthCenterApi: apiObject(),
  adminVirtualLearnersApi: apiObject(),
  adminSessionAuditsApi: apiObject(),
  adminSessionsApi: apiObject(),
  adminSkillWorkbenchApi: apiObject(),
  adminAgentPromptsApi: apiObject(),
  adminTeachingSessionsApi: apiObject(),
  adminUsersApi: apiObject(),
  adminDashboardApi: apiObject(),
  adminLearnerModelsApi: apiObject(),
  adminApiConfigApi: apiObject(),
  adminAgentsApi: apiObject(),
  adminAgentTopologyApi: apiObject(),
  adminAchievementsApi: apiObject(),
  adminLearningContentApi: apiObject(),
  adminDevtoolsApi: apiObject(),
  // 2026-12-16（D-02）：运维工具面板（2026-12-17 起为系统设置 tools 页签）消费后台任务队列与结算失败重试 API
  adminBackgroundJobsApi: apiObject(),
  adminSessionRecoveryApi: apiObject(),
  // C7 答案暴露日志页（只读）：场景冒烟逐项点击时会挂载并拉取
  adminAnswerExposureLogsApi: apiObject(),
  adminApi: apiObject(),
  adminAxios: apiObject(),
  clearAdminSession: vi.fn(),
  markAdminSession: vi.fn(),
  hasAdminSession: vi.fn(() => true),
  getUserIncludingDeleted: vi.fn(async () => ({ data: {} })),
  getDeletedUsers: vi.fn(async () => ({ data: {} })),
  restoreUser: vi.fn(async () => ({ data: {} }))
}));

vi.mock('@/api/userCustom', () => ({
  getProjectionGrantStatus: vi.fn(async () => ({ data: {} })),
  normalizeProjectionGrant: vi.fn(() => null)
}));

/* 未知 page 的告知走 toast：mock 掉以便断言「不是静默改写 URL」（2026-11-09 走查修正记录） */
const { toastWarning } = vi.hoisted(() => ({ toastWarning: vi.fn() }));
vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: toastWarning }
}));

async function settle() {
  await flushPromises();
  await nextTick();
  await flushPromises();
}

/**
 * jsdom 的 scrollTop 是 Element.prototype 访问器；直接 defineProperty 用数据属性会遮蔽它。
 * 这里装一个保留当前值的自有访问器：若恢复逻辑已先写入 420，就保留 420；若还没写入，
 * 后续的 setter 也能接住。避免 CI 下 rAF 先于测试断言执行时被 0 覆盖。
 */
function mockScrollTop(el: HTMLElement) {
  let value = el.scrollTop;
  Object.defineProperty(el, 'scrollTop', {
    configurable: true,
    get: () => value,
    set: (next: number) => { value = next; }
  });
  return el;
}

function makeRouter() {
  // Phase 3.1.2：直接装真实管理端路由表（父 AdminShell + 每场景子路由），
  // 冒烟覆盖的 URL/深链/未知页行为与线上逐字一致。
  return createRouter({
    history: createMemoryHistory(),
    routes: adminRoutes
  });
}

/* 用一层 <router-view/> 作为挂载宿主：AdminShell 是父路由组件，其内部
   <router-view/> 需要拿到 depth=1（直接 mount AdminShell 会渲染父记录自身）。 */
const AdminShellHost = defineComponent({
  name: 'AdminShellHost',
  render: () => h(RouterView)
});

async function mountConsole(initialPath: string) {
  const router = makeRouter();
  await router.push(initialPath);
  await router.isReady();
  const wrapper = mount(AdminShellHost, {
    global: { plugins: [router] },
    attachTo: document.body
  });
  mountedWrappers.push(wrapper);
  await settle();
  return { wrapper, router };
}

/** 泄漏的 AdminConsole 实例会持有共享 store（subPage/intent）的存活 watcher，
    断言失败跳过 unmount 时会把残留状态写进后续用例——统一在 afterEach 兜底卸载 */
const mountedWrappers: { unmount: () => void }[] = [];
afterEach(() => {
  mountedWrappers.splice(0).forEach((w) => w.unmount());
});

/* 全量跑批时本文件与其它 344 个文件并行，asyncPage 的动态 chunk 挂载实测被拖到 13.7s
   （隔离运行约 7s），已经贴到旧 15s waitFor 上限——这是「全量红、单跑绿」的根因，不是功能回归。
   2026-12-16 T-01：重负载首轮曾在 30s waitFor 仍超时；仅本文件显式放宽：describe 90s，重点 waitFor 60s
   （不改全局 testTimeout，也不无限放大）。 */
describe('AdminConsole 导航冒烟', { timeout: 90_000 }, () => {
  beforeEach(async () => {
    // store 为模块级单例：清掉上一用例残留的跨页动线，避免污染本次挂载
    intent.scene = 'overview';
    intent.agentFilter = '';
    intent.statusFilter = '';
    intent.traceId = '';
    intent.sessionId = '';
    intent.quickAction = '';
    subPage.value = null;
    LIST_SCROLL_MEMORY.clear();
    // 冲掉上一用例卸载后仍排队的 subPage watcher（否则它会把旧实体的来源写进下一用例）
    await nextTick();
  });

  it('boot 完成并默认渲染 Overview（无整页错误）', async () => {
    const { wrapper } = await mountConsole('/admin/overview');
    expect(wrapper.findComponent(AdminShell).exists()).toBe(true);
    expect(wrapper.find('.ac-error').exists()).toBe(false);
    expect(wrapper.find('.ac-boot').exists()).toBe(false);
    expect(wrapper.findComponent(Overview).exists()).toBe(true);
  });

  it('manifest 每个菜单项点击后：路由跳转 + 对应组件渲染', async () => {
    const { wrapper, router } = await mountConsole('/admin/overview');
    const items = wrapper.findAll('.mshell__item');
    // 隐藏场景（hidden: true，如运营术语表）不进侧栏，由顶栏帮助按钮跳转——不计入菜单遍历
    const sidebarScenes = ADMIN_SCENES.filter((s) => !s.hidden);
    expect(items).toHaveLength(sidebarScenes.length);

    for (const scene of sidebarScenes) {
      const item = wrapper.findAll('.mshell__item').find((n) => n.text().includes(scene.label));
      expect(item, `菜单项缺失：${scene.label}`).toBeDefined();
      await item!.trigger('click');
      await settle();
      expect(router.currentRoute.value.meta.sceneId, `点击「${scene.label}」路由未跳转`).toBe(scene.id);
      expect(
        wrapper.findComponent(SCENE_COMPONENTS[scene.id] as never),
        `点击「${scene.label}」对应组件未渲染`
      ).toBeTruthy();
      expect(wrapper.find('.ac-error').exists(), `「${scene.label}」页面出现整页错误`).toBe(false);
    }
  });

  it('深链直达 /admin/skills 渲染 Skill 目录', async () => {
    const { wrapper, router } = await mountConsole('/admin/skills');
    expect(router.currentRoute.value.path).toBe('/admin/skills');
    expect(wrapper.findComponent(SCENE_COMPONENTS.skills as never)).toBeTruthy();
  });

  /* 2026-11-09 走查修正记录：这一条曾被读成「未知 /admin/* 静默落总览、无提示」而误判为缺陷。
     实际这里已经有出口——toast 命名了错的那一段，再把 URL 归一成 /admin/overview
     （见 AdminConsole 的 URL → scene watch）。测试把两件事都锁住，避免再被读成静默回退。 */
  it('未知 page：提示「未知管理页」并回退 overview（不是静默改写 URL）', async () => {
    const { wrapper, router } = await mountConsole('/admin/not-a-page');
    await settle();
    expect(toastWarning).toHaveBeenCalledWith('未知管理页「not-a-page」，已回到总览');
    expect(router.currentRoute.value.path).toBe('/admin/overview');
    expect(wrapper.findComponent(Overview).exists()).toBe(true);
  });

  it('多段未知管理路径同样在管理壳层内提示并回退 overview（SH-06）', async () => {
    const { wrapper, router } = await mountConsole('/admin/foo/bar');
    await settle();
    expect(toastWarning).toHaveBeenCalledWith('未知管理页「foo/bar」，已回到总览');
    expect(router.currentRoute.value.path).toBe('/admin/overview');
    expect(wrapper.findComponent(Overview).exists()).toBe(true);
  });

  it('每个场景/详情路由的 meta.title 可按页区分（SH-08：不再统一「管理控制台」）', () => {
    const router = makeRouter();
    const sceneTitles: Record<string, string> = {
      '/admin/overview': '平台总览',
      '/admin/people': '用户账号',
      '/admin/system-settings': '系统设置',
      '/admin/execution-logs': '执行日志',
      '/admin/glossary': '运营术语表'
    };
    for (const [path, title] of Object.entries(sceneTitles)) {
      expect(router.resolve(path).meta.title, path).toBe(title);
    }
    expect(router.resolve('/admin/people/users/u_1').meta.title).toBe('用户详情 · 用户账号');
    expect(router.resolve('/admin/skills/teaching-turn').meta.title).toBe('Skill 详情 · Skill 目录');
  });

  it('深链 /admin/overview 不被残留 intent 改写（URL 权威，QA ISSUE-001）', async () => {
    // 模拟模块级单例残留：上一次跨页意图仍是 execution-logs
    intent.scene = 'execution-logs';
    const { wrapper, router } = await mountConsole('/admin/overview');
    await settle();
    // URL 为准：scene/intent 均归一为 overview，未被历史意图改写
    expect(router.currentRoute.value.path).toBe('/admin/overview');
    expect(intent.scene).toBe('overview');
    expect(wrapper.findComponent(Overview).exists()).toBe(true);
  });

  it('刷新旧详情深链 ?view=user&id= 已重定向到路径详情（subPage 存活）', async () => {
    // 旧 query 深链由场景子路由的 legacyDetailGuard 改投新路径，刷新直达详情不丢
    const { wrapper, router } = await mountConsole('/admin/people?view=user&id=user_abc');
    await settle();
    expect(router.currentRoute.value.path).toBe('/admin/people/users/user_abc');
    expect(router.currentRoute.value.query.view).toBeUndefined();
    expect(router.currentRoute.value.query.id).toBeUndefined();
    expect(subPage.value).toMatchObject({ view: 'user', id: 'user_abc' });
    // 详情组件走 asyncPage（delay:200），等待异步 chunk 挂载；全量跑批时机器慢，放宽超时
    await vi.waitFor(() => expect(wrapper.find('.mk-page.ld').exists()).toBe(true), { timeout: 60000 });
  });

  it('旧深链 ?view=skill&id= 重定向到 /admin/skills/:id 并打开 Skill 详情（设计页已平铺进本页，2026-10-15）', async () => {
    const { wrapper, router } = await mountConsole('/admin/skills?view=skill&id=teaching-turn');
    await settle();
    expect(router.currentRoute.value.path).toBe('/admin/skills/teaching-turn');
    expect(router.currentRoute.value.query.view).toBeUndefined();
    expect(router.currentRoute.value.query.id).toBeUndefined();
    expect(subPage.value).toMatchObject({ view: 'skill', id: 'teaching-turn' });
    // 详情组件走 asyncPage（delay:200），等异步 chunk 挂载；渲染的是 Skill 详情页本体（根 .mk-page.skd）
    await vi.waitFor(() => expect(wrapper.find('.mk-page.skd').exists()).toBe(true), { timeout: 60000 });
    // 外壳保留：侧栏导航在
    expect(wrapper.find('nav[aria-label="管理导航"]').exists()).toBe(true);
  });

  /* 详情页不是模态：Esc 的第一下应该只把焦点从输入框里退出来。
     否则在详情页的自筛框里按 Esc 会直接退回列表，看起来像「搜索把内容弄丢了」。 */
  it('详情页内焦点在输入框时 Esc 只退出输入，第二次才退出详情', async () => {
    const { wrapper } = await mountConsole('/admin/people?view=user&id=user_abc');
    await settle();
    await vi.waitFor(() => expect(wrapper.find('.mk-page.ld').exists()).toBe(true), { timeout: 60000 });
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();
    expect(document.activeElement).toBe(input);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(subPage.value, '焦点在输入框时 Esc 不得退出详情').not.toBeNull();
    // 输入框已失焦：第二下 Esc 才走「返回上级」
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await settle();
    expect(subPage.value).toBeNull();
    input.remove();
  });

  /* 2026-11-11 二轮可用性：列表滚到第 30 行 → 进详情 → 返回，列表应回到原位置。
     jsdom 没有布局，「可滚动」用自有 scrollTop 属性模拟；回填由 nextTick + rAF 重试完成。 */
  it('列表滚动位置在详情往返后恢复（同 scene、同 query）', async () => {
    const { wrapper } = await mountConsole('/admin/people');
    await settle();
    await vi.waitFor(
      () => expect(wrapper.find('.mshell__content > .mk-page').exists()).toBe(true),
      { timeout: 20000 }
    );
    const listPage = wrapper.find('.mshell__content > .mk-page.pp-host').element as HTMLElement;
    mockScrollTop(listPage);
    listPage.scrollTop = 420;

    openSubPage('user', 'user_abc');
    await settle();
    expect(subPage.value).toMatchObject({ view: 'user', id: 'user_abc' });
    expect([...LIST_SCROLL_MEMORY.values()], '打开详情时应记下列表位置').toContainEqual({ page: 420, table: 0 });

    closeSubPage();
    await settle();
    await vi.waitFor(() => {
      // 只认 People 列表宿主，避免返回瞬间误把详情根节点当成列表
      const back = wrapper.find('.mshell__content > .mk-page.pp-host').element as HTMLElement | undefined;
      expect(back, '返回后列表页应重新挂载').toBeTruthy();
      // 已恢复 420 就保留 420；未恢复则装可写访问器接住后续回填（不再用 0 覆盖）
      if (back && !Object.prototype.hasOwnProperty.call(back, 'scrollTop')) {
        mockScrollTop(back);
      }
      expect(back!.scrollTop).toBe(420);
    }, { timeout: 10000 });
  });

  it('详情打开期间列表 query 变了 → 返回不回填旧滚动位置', async () => {
    const { wrapper, router } = await mountConsole('/admin/people');
    await settle();
    await vi.waitFor(
      () => expect(wrapper.find('.mshell__content > .mk-page').exists()).toBe(true),
      { timeout: 20000 }
    );
    const listPage = wrapper.find('.mshell__content > .mk-page').element as HTMLElement;
    Object.defineProperty(listPage, 'scrollTop', { configurable: true, writable: true, value: 420 });

    openSubPage('user', 'user_abc');
    await settle();
    // 同一 scene 下筛选项变了：返回的是另一份列表，不该回到旧位置
    await router.push({ path: '/admin/people', query: { view: 'user', id: 'user_abc', q: 'abc' } });
    await settle();

    const scrollSetter = vi.spyOn(Element.prototype, 'scrollTop', 'set');
    closeSubPage();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(
      scrollSetter.mock.calls.some(([v]) => v === 420),
      'query 变化后不得把旧位置写回新列表'
    ).toBe(false);
    scrollSetter.mockRestore();
  });

  it('记忆 key：只剔除二级页参数，列表自己的筛选/页签保留', () => {
    // 打开时记的是列表 URL；关闭后等路由收干净再比对同一个 key（详情落点页签随关闭被 URL 同步收走）
    expect(listScrollKeyOf('people', { view: 'learner', id: 'u1', tab: 'evidence', q: 'a' })).toBe(
      listScrollKeyOf('people', { q: 'a', tab: 'evidence' })
    );
    expect(listScrollKeyOf('people', { fromView: 'skill', fromId: 's', q: 'a' })).toBe(
      listScrollKeyOf('people', { q: 'a' })
    );
    // 列表自己的页签属于筛选状态：换 tab 不能复用滚动位置
    expect(listScrollKeyOf('ops-hub', { tab: 'feedback' })).not.toBe(
      listScrollKeyOf('ops-hub', { tab: 'achievements' })
    );
    // 筛选参数参与 key（顺序无关）
    expect(listScrollKeyOf('people', { q: 'a', pill: 'online' })).toBe(
      listScrollKeyOf('people', { pill: 'online', q: 'a' })
    );
  });

  /* 2026-10-18 用户走查：列表条目一律落「概览」不匹配列表主题 → 详情带落点页签。
     落点必须与详情路径同一次 push 并进 URL（刷新/深链保持），关闭详情时随路径一起收，
     否则列表 URL 上留一个无主的 ?tab=。 */  it('详情落点页签：openSubPage 带 tab 并进 URL，closeSubPage 时随详情路径一起收（learner 专有）', async () => {
    const { router } = await mountConsole('/admin/learner-state');
    await settle();
    openSubPage('learner', 'user_abc', { tab: 'evidence' });
    await settle();
    expect(subPage.value).toMatchObject({ view: 'learner', id: 'user_abc', tab: 'evidence' });
    expect(router.currentRoute.value.path).toBe('/admin/learner-state/user_abc');
    expect(router.currentRoute.value.query).toMatchObject({ tab: 'evidence' });
    closeSubPage();
    await settle();
    expect(subPage.value).toBeNull();
    expect(router.currentRoute.value.path).toBe('/admin/learner-state');
    expect(router.currentRoute.value.query.tab).toBeUndefined();
  });

  /* 2026-11-11：课堂刷新后 from 丢失 → 面包屑只剩「用户账号 / 路径名」，返回落用户列表。
     来源页持久化进 URL（fromView/fromId/fromLabel），刷新/深链/前进后退都能恢复；
     关闭详情时随详情路径一起收，不留在列表 URL 上。 */
  it('openSubPage 带 from：来源写进 URL，关闭后随详情一起收（不污染列表 URL）', async () => {
    const { router } = await mountConsole('/admin/people?view=user&id=user_abc');
    await settle();
    openSubPage('session-real', 'ts_1', { from: { view: 'user', id: 'user_abc', label: 'cs' } });
    await settle();
    expect(router.currentRoute.value.path).toBe('/admin/people/real-sessions/ts_1');
    expect(router.currentRoute.value.query).toMatchObject({
      fromView: 'user', fromId: 'user_abc', fromLabel: 'cs'
    });
    closeSubPage();
    await settle();
    expect(subPage.value).toMatchObject({ view: 'user', id: 'user_abc', label: 'cs' });
    expect(router.currentRoute.value.path).toBe('/admin/people/users/user_abc');
    expect(router.currentRoute.value.query.fromView).toBeUndefined();
    expect(router.currentRoute.value.query.fromId).toBeUndefined();
    expect(router.currentRoute.value.query.fromLabel).toBeUndefined();
  });

  it('刷新/深链带 from*：subPage.from 恢复，返回回到学习者详情而不是用户列表', async () => {
    const { router } = await mountConsole(
      '/admin/people?view=session-real&id=ts_1&fromView=user&fromId=user_abc&fromLabel=cs'
    );
    await settle();
    expect(router.currentRoute.value.path).toBe('/admin/people/real-sessions/ts_1');
    expect(subPage.value).toMatchObject({
      view: 'session-real', id: 'ts_1',
      from: { view: 'user', id: 'user_abc', label: 'cs' }
    });
    closeSubPage();
    await settle();
    expect(subPage.value).toMatchObject({ view: 'user', id: 'user_abc', label: 'cs' });
    expect(router.currentRoute.value.path).toBe('/admin/people/users/user_abc');
  });

  it('跨场景旧深链 push（overview → people?view=user&id=）重定向到路径详情并存活', async () => {
    const { wrapper, router } = await mountConsole('/admin/overview');
    await router.push('/admin/people?view=user&id=user_abc');
    await settle();
    expect(router.currentRoute.value.path).toBe('/admin/people/users/user_abc');
    expect(router.currentRoute.value.query.view).toBeUndefined();
    expect(subPage.value).toMatchObject({ view: 'user', id: 'user_abc' });
    await vi.waitFor(() => expect(wrapper.find('.mk-page.ld').exists()).toBe(true), { timeout: 60000 });
  });

  it('旧深链 ?view=card-import（无 id）重定向到 card-import 路径并打开导入卡', async () => {
    // 导入卡是纯表单页、本身没有实体 id，旧深链 ?view=card-import 仍要能落到
    // /admin/virtual-learner-cards/card-import；守卫不能因「无 id」把它判成关闭详情。
    const { wrapper, router } = await mountConsole('/admin/virtual-learner-cards?view=card-import');
    await settle();
    expect(router.currentRoute.value.path).toBe('/admin/virtual-learner-cards/card-import');
    expect(subPage.value).toMatchObject({ view: 'card-import', id: 'new' });
    // 断言渲染的是导入表单本身，而不是回退后的卡墙：
    // 卡墙页只有「卡墙 共 20 张」，不会有导入页的 hero 标题与拖放区
    await vi.waitFor(() => expect(wrapper.text()).toContain('导入卡文档'), { timeout: 60000 });
    expect(wrapper.text()).toContain('拖入或点击选择');
  });

  it('侧栏切换场景仍关闭详情（手动切换不受深链守卫影响）', async () => {
    const { wrapper } = await mountConsole('/admin/people?view=user&id=user_abc');
    await settle();
    expect(subPage.value).not.toBeNull();
    const overviewLabel = ADMIN_SCENES.find((s) => s.id === 'overview')!.label;
    const item = wrapper.findAll('.mshell__item').find((n) => n.text().includes(overviewLabel));
    expect(item).toBeDefined();
    await item!.trigger('click');
    await settle();
    expect(subPage.value).toBeNull();
  });

  it('详情页点同一场景侧栏：URL 回到场景根，不停留在 :id 详情', async () => {
    const { wrapper, router } = await mountConsole('/admin/people/users/user_abc');
    await settle();
    expect(router.currentRoute.value.meta.subPageView).toBeTruthy();

    const peopleLabel = ADMIN_SCENES.find((s) => s.id === 'people')!.label;
    const item = wrapper.findAll('.mshell__item').find((n) => n.text().includes(peopleLabel));
    expect(item).toBeDefined();
    await item!.trigger('click');
    await settle();

    expect(router.currentRoute.value.path).toBe('/admin/people');
    expect(subPage.value).toBeNull();
  });

  /* 详情带来源链（二级 → 三级）时切到别的场景：必须直接清空详情，
     不能走 closeSubPage 的 from 回退——否则会在新场景 URL 下重新打开来源详情。 */
  it('详情链开着时切场景：直接清空详情，不回退到 from 页', async () => {
    const { router } = await mountConsole('/admin/people');
    await settle();
    openSubPage('session-real', 'ts_1', { from: { view: 'user', id: 'user_abc', label: 'cs' } });
    await settle();
    expect(subPage.value).toMatchObject({ view: 'session-real', id: 'ts_1' });
    await router.push('/admin/skills');
    await settle();
    expect(subPage.value).toBeNull();
    expect(router.currentRoute.value.query.view).toBeUndefined();
    expect(router.currentRoute.value.query.id).toBeUndefined();
  });

  /* 跨页跳转可带目标页预筛（2026-10-26 导航收口）：侧栏角标把「近 7 天失败」的口径带进
     执行日志，落地即筛、可刷新可分享。2026-10-31 起页面默认档 = 近 7 天，range=week
     属默认值不再写 URL（filterSnapshot 只存非默认值）；status=err 非默认仍落 URL。 */
  it('侧栏导航携带的落地筛选进 URL（执行日志 ?status=err；range=week 为默认档不写）', async () => {
    const { wrapper, router } = await mountConsole('/admin/overview');
    await settle();
    await nextTick();
    wrapper.findComponent({ name: 'Shell' }).vm.$emit('navigate', 'execution-logs', { range: 'week', status: 'err' });
    await settle();
    expect(router.currentRoute.value.meta.sceneId).toBe('execution-logs');
    expect(router.currentRoute.value.query).toMatchObject({ status: 'err' });
    expect(router.currentRoute.value.query.range).toBeUndefined();
  });

  /* 2026-09-29 功能走查：健康检查行「查看 →」跳 /admin/skill-workbench?skill=<id>，此前抽屉是
     唯一落点，scene watcher 无条件关抽屉等于点了没反应。
     2026-10-01 抽屉退役（原型 open-skill=go("skill") 跳页）：旧 ?skill= 深链翻译成
     /admin/<scene>/skills/<id> 详情路径；普通跳转（无 query）按 URL 权威清掉详情。 */
  it('跨场景旧深链 ?skill= 重定向为技能详情路径；不带 ?skill= 的场景切换清掉详情', async () => {
    const { router } = await mountConsole('/admin/health-center');

    await router.push('/admin/skill-workbench?skill=goal-conversation');
    await settle();
    expect(router.currentRoute.value.meta.sceneId).toBe('skill-workbench');
    expect(router.currentRoute.value.path).toBe('/admin/skill-workbench/skills/goal-conversation');
    expect(router.currentRoute.value.query.skill).toBeUndefined();
    expect(router.currentRoute.value.query.view).toBeUndefined();
    expect(subPage.value, '旧 ?skill= 深链要落到 SkillDetail 二级页').not.toBeNull();
    expect(subPage.value?.view).toBe('skill');
    expect(subPage.value?.id).toBe('goal-conversation');

    // 反向：目标 URL 不带 query（侧栏/普通跳转）按 URL 权威清掉二级页
    await router.push('/admin/execution-logs');
    await settle();
    expect(subPage.value).toBeNull();
  });
});
