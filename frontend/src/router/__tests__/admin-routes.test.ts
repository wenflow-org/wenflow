/**
 * Admin 路由冒烟（真实 router 实例 + 内存历史）：
 * - 新旧 URL 重定向完整性（/admin、/admin/console/:page、已下线页面）
 * - /admin/:page 主路由与 /admin/skills/:agentId 设计页路由解析
 * - requiresAdminAuth 守卫：无会话 → /admin/login 重定向，有会话 → 放行
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import router from '../index';
import { ADMIN_SESSION_KEY, adminAuthApi, hasAdminSession } from '@/api/adminApi';

function setAdminSession(on: boolean) {
  if (on) {
    localStorage.setItem(ADMIN_SESSION_KEY, '1');
    sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
  } else {
    localStorage.removeItem(ADMIN_SESSION_KEY);
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
  }
}

beforeEach(() => {
  /* 路由守卫 router.beforeEach 内会调用 useUserStore().restoreFromCookie()(ISSUE-12
     会话自举),测试裸驱动 router 时需先挂 active pinia(restoreFromCookie 自带
     try/catch,接口失败优雅返回 false,不产生网络副作用) */
  setActivePinia(createPinia());
  setAdminSession(true);
});

afterEach(() => {
  setAdminSession(false);
});

describe('Admin 路由重定向', () => {
  it('/admin 归一为 /admin/overview（嵌套路由空子路径 redirect）', async () => {
    await router.push('/admin');
    expect(router.currentRoute.value.path).toBe('/admin/overview');
    expect(router.currentRoute.value.meta.sceneId).toBe('overview');
  });

  it('旧 URL 重定向矩阵（控制台别名 / 已下线页 / 改名深链）', async () => {
    const cases: Array<{
      from: string;
      path: string;
      query?: Record<string, string>;
      absentQuery?: string[];
    }> = [
      { from: '/admin/console/skills', path: '/admin/skills' },
      { from: '/admin/console', path: '/admin/overview' },
      { from: '/admin/event-center', path: '/admin/execution-logs' },
      { from: '/admin/prompt-call-logs', path: '/admin/execution-logs' },
      { from: '/admin/prompt-workbench', path: '/admin/skill-workbench' },
      // 答案暴露日志并入执行日志页第二页签（2026-12-22）
      { from: '/admin/answer-exposure-logs', path: '/admin/execution-logs', query: { tab: 'answer-exposure' } },
      // 旧拓扑页改投总览，不再带 ?tab=topology 掉进某阶段旅程
      { from: '/admin/topology', path: '/admin/orchestrator', absentQuery: ['tab'] },
      // 旧注册表路由兼容，不带页签
      { from: '/admin/agent-registry/goal-agent', path: '/admin/orchestrator', absentQuery: ['tab'] },
      // 旧工作台详情深链兼容；设计页已平铺（详情现在直接落路径）
      {
        from: '/admin/skill-workbench/goal-agent',
        path: '/admin/skills/goal-agent',
        absentQuery: ['view', 'id'],
      },
      { from: '/admin/prompt-eval', path: '/admin/skills' },
    ];
    for (const { from, path, query = {}, absentQuery = [] } of cases) {
      await router.push(from);
      const route = router.currentRoute.value;
      expect(route.path, `${from} 未重定向到 ${path}`).toBe(path);
      for (const [key, value] of Object.entries(query)) {
        expect(route.query[key], `${from} query.${key}`).toBe(value);
      }
      for (const key of absentQuery) {
        expect(route.query[key], `${from} 不应残留 query.${key}`).toBeUndefined();
      }
    }
  });

  it('导航收敛旧 URL 重定向（2026-09-04 合并 + 2026-09-29 学习会话拆回独立页 + 2026-10-04 学习状态拆出独立页）', async () => {
    await router.push('/admin/users');
    expect(router.currentRoute.value.path).toBe('/admin/people');
    // 2026-10-04 学习状态拆页后 People 回归单视图，tab=account / tab=state 一律就地归零（People.vue 同口径）
    expect(router.currentRoute.value.query.tab).toBeUndefined();
    await router.push('/admin/learner-center');
    expect(router.currentRoute.value.path).toBe('/admin/learner-state');
    await router.push('/admin/profile-learner-models/u1');
    expect(router.currentRoute.value.path).toBe('/admin/learner-state');
    // 2026-09-29 拆页：教学会话/目标对话/学习路径各自成场景，旧合并 URL /admin/sessions 反向重定向
    await router.push('/admin/sessions');
    expect(router.currentRoute.value.path).toBe('/admin/teaching-sessions');
    await router.push('/admin/sessions?tab=conversations');
    expect(router.currentRoute.value.path).toBe('/admin/goal-conversations');
    await router.push('/admin/sessions?tab=paths');
    expect(router.currentRoute.value.path).toBe('/admin/learning-paths');
    await router.push('/admin/content');
    expect(router.currentRoute.value.path).toBe('/admin/learning-paths');
    await router.push('/admin/ops-content');
    expect(router.currentRoute.value.path).toBe('/admin/learning-paths');
    await router.push('/admin/announcements');
    expect(router.currentRoute.value.path).toBe('/admin/ops-hub');
    expect(router.currentRoute.value.query.tab).toBe('announce');
    await router.push('/admin/notifications');
    expect(router.currentRoute.value.path).toBe('/admin/ops-hub');
    expect(router.currentRoute.value.query.tab).toBe('inapp');
    // 2026-09-29 拆页：token-cost 旧重定向退役，成本分析独立成场景
    await router.push('/admin/token-cost');
    expect(router.currentRoute.value.path).toBe('/admin/token-cost');
  });

  it('导航一级收敛（阶段 1）：退役场景 URL 重定向到对应宿主 + tab', async () => {
    const cases: Array<[string, string, string | undefined]> = [
      ['/admin/feedback', '/admin/ops-hub', 'feedback'],
      ['/admin/ops-achievements', '/admin/ops-hub', 'achievements'],
      ['/admin/achievements', '/admin/ops-hub', 'achievements'],
      ['/admin/messages', '/admin/ops-hub', 'announce'],
      ['/admin/announcements', '/admin/ops-hub', 'announce'],
      ['/admin/notifications', '/admin/ops-hub', 'inapp'],
      // 2026-12-06：插件页签下线，联网搜索并入「模型与外部接入」（下面单独断言旧路径改投 tab=api）。
      // 2026-11-01：运维工具/数据导出/会话安全/访问与注册 从运营中心迁入「系统设置」
      ['/admin/session-security', '/admin/system-settings', 'security'],
      // 2026-12-17：运维工具放回系统设置 tools 页签；ops-center 默认无 tab 仍落健康中心
      ['/admin/ops-center', '/admin/health-center', undefined],
      ['/admin/devtools', '/admin/system-settings', 'tools'],
      ['/admin/ops-tools', '/admin/system-settings', 'tools'],
      ['/admin/export-data', '/admin/system-settings', 'export'],
    ];
    for (const [from, toPath, tab] of cases) {
      await router.push(from);
      expect(router.currentRoute.value.path, `${from} 未重定向到 ${toPath}`).toBe(toPath);
      expect(router.currentRoute.value.query.tab, `${from} tab 应为 ${tab}`).toBe(tab);
    }
  });

  it('插件下线（2026-12-06）：旧独立页 / 旧别名 / 旧 ?tab= 全部改投模型与外部接入', async () => {
    for (const from of ['/admin/addons', '/admin/external-capabilities', '/admin/api-config?tab=addons']) {
      await router.push(from);
      expect(router.currentRoute.value.path, `${from} 未改投系统设置`).toBe('/admin/system-settings');
      expect(router.currentRoute.value.query.tab, `${from} 应落到模型与外部接入`).toBe('api');
    }
    // 旧独立页上的非 tab 定位参数原样带走
    await router.push('/admin/addons?focus=web');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('api');
    expect(router.currentRoute.value.query.focus).toBe('web');
  });

  it('系统设置 ?tab= 规范化（2026-12-18 B-F2）：addons/未知/缺失 → ?tab=api，合法五键原样保留', async () => {
    // 旧插件页签：URL 与内容一致地收敛为 api，其它定位参数原样带走
    await router.push('/admin/system-settings?tab=addons&focus=web');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query).toMatchObject({ tab: 'api', focus: 'web' });

    // 未知 tab 同样清脏；带尾斜杠的旧地址也归一到无尾斜杠的规范路径
    await router.push('/admin/system-settings?tab=nonsense');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('api');
    await router.push('/admin/system-settings/?tab=addons');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('api');

    // 裸地址补默认 api
    await router.push('/admin/overview');
    await router.push('/admin/system-settings');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('api');

    // 五个合法页签（含 2026-12-17 放回的 tools）原样保留，不被写脏
    for (const tab of ['export', 'security', 'access', 'tools', 'api']) {
      await router.push(`/admin/system-settings?tab=${tab}&user=admin`);
      expect(router.currentRoute.value.path, `tab=${tab}`).toBe('/admin/system-settings');
      expect(router.currentRoute.value.query.tab, `tab=${tab}`).toBe(tab);
      expect(router.currentRoute.value.query.user, `tab=${tab}`).toBe('admin');
    }

    // 规范化结果稳定：再推同一条旧深链（再次点旧书签）仍落 api，不回环
    await router.push('/admin/system-settings?tab=addons');
    expect(router.currentRoute.value.query.tab).toBe('api');
  });

  it('退役场景深链保留业务 query（会话安全 ?user= 透传）', async () => {
    await router.push('/admin/session-security?user=admin');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('security');
    expect(router.currentRoute.value.query.user).toBe('admin');
  });

  it('改名/拆页后的旧深链仍在路由层改投：api-config?tab=security / skills?tab=prompt-eval', async () => {
    await router.push('/admin/api-config?tab=security');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('access');

    /* Prompt 评估 2026-11-01 下线：?tab=prompt-eval 落回 Skill 目录（tab 键与页内键 peTab 都清掉，
       否则会在已下线的页签上留一个空壳或把无效内层键带给宿主页） */
    await router.push('/admin/skills?tab=prompt-eval&peTab=runs');
    expect(router.currentRoute.value.path).toBe('/admin/skills');
    expect(router.currentRoute.value.query.tab).toBeUndefined();
    expect(router.currentRoute.value.query.peTab).toBeUndefined();
  });

  it('模型与接入并入系统设置（2026-11-01）：/admin/api-config 与 /admin/models 落到首页签', async () => {
    await router.push('/admin/models');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('api');

    // 旧页签键（model / registry / runtime / access…）都只是「打开这一页」，一律回到首页签
    for (const legacy of ['model', 'registry', 'connection', 'overview', 'runtime', 'model-routing']) {
      await router.push(`/admin/api-config?tab=${legacy}`);
      expect(router.currentRoute.value.path, `tab=${legacy}`).toBe('/admin/system-settings');
      expect(router.currentRoute.value.query.tab, `tab=${legacy}`).toBe('api');
    }

    // virtual 是迁出去的页签：直接到虚拟学习者，不在本页停一下
    await router.push('/admin/api-config?tab=virtual');
    expect(router.currentRoute.value.path).toBe('/admin/virtual-learners');
    expect(router.currentRoute.value.query.tab).toBeUndefined();

    // 无 tab 参数同样落首页签
    await router.push('/admin/api-config');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('api');
  });

  it('运营中心系统页签的老深链改投（2026-11-01 拆页；2026-12-17 运维工具暂放系统设置 tools 页签）', async () => {
    for (const t of ['export', 'security', 'access']) {
      await router.push(`/admin/ops-hub?tab=${t}`);
      expect(router.currentRoute.value.path, `tab=${t}`).toBe('/admin/system-settings');
      expect(router.currentRoute.value.query.tab, `tab=${t}`).toBe(t);
    }
    await router.push('/admin/ops-hub?tab=tools');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('tools');
    // 旧书签 /admin/system-settings?tab=tools 现在就是运维工具页签本体（不再改投健康中心）
    await router.push('/admin/system-settings?tab=tools');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('tools');
    // 旧独立页 /admin/ops-tools 改投 tools 页签，并保留 sessionId 等定位参数
    await router.push('/admin/ops-tools?sessionId=sess_1&foo=bar');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query).toMatchObject({ tab: 'tools', sessionId: 'sess_1', foo: 'bar' });
    // 内容运营四页签仍留在运营中心（2026-11-09 空壳「运营待办」下线后为四个）
    for (const t of ['feedback', 'achievements', 'announce', 'inapp']) {
      await router.push(`/admin/ops-hub?tab=${t}`);
      expect(router.currentRoute.value.path, `tab=${t}`).toBe('/admin/ops-hub');
      expect(router.currentRoute.value.query.tab, `tab=${t}`).toBe(t);
    }
    // 老深链 ?tab=todo 改投默认「反馈」页签（页签已删，书签不留空壳）
    await router.push('/admin/ops-hub?tab=todo');
    expect(router.currentRoute.value.path).toBe('/admin/ops-hub');
    expect(router.currentRoute.value.query.tab).toBe('feedback');
  });

  it('访问与注册独立页深链改投系统设置 access 页签', async () => {
    await router.push('/admin/access-control?foo=bar');
    expect(router.currentRoute.value.path).toBe('/admin/system-settings');
    expect(router.currentRoute.value.query.tab).toBe('access');
    expect(router.currentRoute.value.query.foo).toBe('bar');
  });

  it('/admin/memory-review?userId= → 学习者详情「记忆与复习」页签（路由级改投，页面不必先挂载转发）', async () => {
    await router.push('/admin/memory-review?userId=user_abc');
    expect(router.currentRoute.value.path).toBe('/admin/learner-state/user_abc');
    // 账号级复习积压深链必须带全部路径口径；缺 pathScope 会落默认当前单路径（可能 0 条）
    expect(router.currentRoute.value.query).toMatchObject({ tab: 'memory', pathScope: 'all' });
    expect(router.currentRoute.value.query.view).toBeUndefined();
    expect(router.currentRoute.value.query.id).toBeUndefined();
    expect(router.currentRoute.value.query.userId).toBeUndefined();
  });

  it('旧详情 query 重定向到路径并保留伴随参数（stage/tab/from*/includeTest/列表筛选）', async () => {
    await router.push(
      '/admin/people?view=session-real&id=ts_1&stage=path&tab=sessions&includeTest=true'
      + '&fromView=user&fromId=u1&fromLabel=cs&q=a'
    );
    const route = router.currentRoute.value;
    expect(route.path).toBe('/admin/people/real-sessions/ts_1');
    expect(route.query).toMatchObject({
      stage: 'path', tab: 'sessions', includeTest: 'true',
      fromView: 'user', fromId: 'u1', fromLabel: 'cs', q: 'a',
    });
    // 已路径化的身份键不得残留
    expect(route.query.view).toBeUndefined();
    expect(route.query.id).toBeUndefined();
  });

  it('/admin/ops-hub?status= 只认当前页签枚举，非法值丢弃（反馈的 new 落到公告会筛成空表）', async () => {
    await router.push('/admin/ops-hub?tab=announce&status=new');
    expect(router.currentRoute.value.path).toBe('/admin/ops-hub');
    expect(router.currentRoute.value.query.tab).toBe('announce');
    expect(router.currentRoute.value.query.status).toBeUndefined();

    await router.push('/admin/ops-hub?tab=announce&status=published');
    expect(router.currentRoute.value.query.status).toBe('published');

    await router.push('/admin/ops-hub?tab=feedback&status=new');
    expect(router.currentRoute.value.query.status).toBe('new');
  });
});

describe('Admin 主路由解析', () => {
  it('/admin/users → /admin/people（2026-10-04 学习状态拆页后单视图，tab 归零）', async () => {
    await router.push('/admin/users');
    expect(router.currentRoute.value.path).toBe('/admin/people');
    expect(router.currentRoute.value.meta.sceneId).toBe('people');
    expect(router.currentRoute.value.query.tab).toBeUndefined();
  });

  it('/admin/skills/:agentId → Skill 详情路径（2026-10-15：设计页平铺后收敛；?tab= 映射进 ?skdTab=）', async () => {
    await router.push('/admin/skills/goal-agent');
    expect(router.currentRoute.value.path).toBe('/admin/skills/goal-agent');
    expect(router.currentRoute.value.meta.sceneId).toBe('skills');
    expect(router.currentRoute.value.meta.subPageView).toBe('skill');
    expect(router.currentRoute.value.query.view).toBeUndefined();
    // 旧页签参数映射进详情页独立键（不与列表 ?tab= 串键）
    await router.push('/admin/skills/goal-agent?tab=versions');
    expect(router.currentRoute.value.path).toBe('/admin/skills/goal-agent');
    expect(router.currentRoute.value.query.skdTab).toBe('versions');
    expect(router.currentRoute.value.query.tab).toBeUndefined();
  });

  it('/admin/skill-workbench → 隐藏场景路由（Skill 工作台，旧 :agentId? 路由不再吞单段路径）', async () => {
    await router.push('/admin/skill-workbench');
    expect(router.currentRoute.value.path).toBe('/admin/skill-workbench');
    expect(router.currentRoute.value.meta.sceneId).toBe('skill-workbench');
  });

  /* 详情路径化后最容易踩的回归：旧 `/admin/virtual-learners/:pathMatch(.*)+` 兜底重定向
     会吞掉详情子路径；静态段（card-import）也可能被 `:id` 抢走。这里锁住解析结果。 */
  it('详情路径在各场景下正确解析（含 virtual-learners 旧兜底与 card-import 静态段）', async () => {
    const cases: Array<{ path: string; scene: string; view: string }> = [
      { path: '/admin/people/user_abc', scene: 'people', view: 'learner' },
      { path: '/admin/virtual-learners/vl_1', scene: 'virtual-learners', view: 'virtual' },
      { path: '/admin/virtual-learners/sessions/s_1', scene: 'virtual-learners', view: 'session' },
      { path: '/admin/teaching-sessions/ts_1', scene: 'teaching-sessions', view: 'session-real' },
      { path: '/admin/virtual-learner-cards/card-import', scene: 'virtual-learner-cards', view: 'card-import' },
      { path: '/admin/learning-paths/p_1', scene: 'learning-paths', view: 'path' },
    ];
    for (const { path, scene, view } of cases) {
      await router.push(path);
      const route = router.currentRoute.value;
      expect(route.path, `${path} 被重定向`).toBe(path);
      expect(route.meta.sceneId, `${path} scene`).toBe(scene);
      expect(route.meta.subPageView, `${path} view`).toBe(view);
    }
  });

  it('/admin/health-center → 健康中心独立场景（2026-09-29 从 Skill 宿主 tab 释放）', async () => {
    await router.push('/admin/health-center?refresh=1');
    expect(router.currentRoute.value.path).toBe('/admin/health-center');
    expect(router.currentRoute.value.meta.sceneId).toBe('health-center');
    expect(router.currentRoute.value.query.refresh).toBe('1');
  });

  it('/admin/health → /admin/health-center（直觉 URL 兼容，query 透传）', async () => {
    await router.push('/admin/health?refresh=1');
    expect(router.currentRoute.value.path).toBe('/admin/health-center');
    expect(router.currentRoute.value.meta.sceneId).toBe('health-center');
    expect(router.currentRoute.value.query.refresh).toBe('1');
  });

  /* 2026-12-18：技能核查页签并入 Skill 目录，健康中心收成单页。*/
  it('/admin/health-center?tab=recon|completion → /admin/skills（清掉旧对账键，保留 refresh）', async () => {
    for (const tab of ['recon', 'completion']) {
      await router.push(`/admin/health-center?tab=${tab}&diff=abnormal&recon=1&check=w1-active&refresh=1`);
      const route = router.currentRoute.value;
      expect(route.path, `tab=${tab} 应改投技能目录`).toBe('/admin/skills');
      expect(route.meta.sceneId).toBe('skills');
      expect(route.query.tab).toBeUndefined();
      expect(route.query.diff).toBeUndefined();
      expect(route.query.recon).toBeUndefined();
      expect(route.query.check).toBeUndefined();
      expect(route.query.refresh).toBe('1');
    }
  });

  it('/admin/health-center?tab=health|drift → 单页（抹掉 tab，保留 check / refresh）', async () => {
    await router.push('/admin/health-center?tab=health&check=w4-corehash&refresh=1');
    expect(router.currentRoute.value.path).toBe('/admin/health-center');
    expect(router.currentRoute.value.query.tab).toBeUndefined();
    expect(router.currentRoute.value.query.check).toBe('w4-corehash');
    expect(router.currentRoute.value.query.refresh).toBe('1');
    await router.push('/admin/health-center?tab=drift');
    expect(router.currentRoute.value.path).toBe('/admin/health-center');
    expect(router.currentRoute.value.query.tab).toBeUndefined();
  });

  it('/admin/skills?tab=recon|completion 留在技能目录（不再改投健康中心）', async () => {
    for (const tab of ['recon', 'completion']) {
      await router.push(`/admin/skills?tab=${tab}&diff=unmet&recon=1&refresh=1`);
      const route = router.currentRoute.value;
      expect(route.path, `tab=${tab} 应留在 /admin/skills`).toBe('/admin/skills');
      expect(route.meta.sceneId).toBe('skills');
      expect(route.query.tab).toBeUndefined();
      expect(route.query.diff).toBeUndefined();
      expect(route.query.recon).toBeUndefined();
      expect(route.query.refresh).toBe('1');
    }
    // 健康检查 / 漂移仍照旧改投健康中心
    await router.push('/admin/skills?tab=health&refresh=1');
    expect(router.currentRoute.value.path).toBe('/admin/health-center');
    expect(router.currentRoute.value.query.tab).toBeUndefined();
    expect(router.currentRoute.value.query.refresh).toBe('1');
  });

  it('/admin/batch-experiments → /admin/virtual-learners（批量实验 2026-10-04 下线，旧深链兼容）', async () => {
    await router.push('/admin/batch-experiments?includeTest=true');
    expect(router.currentRoute.value.path).toBe('/admin/virtual-learners');
    expect(router.currentRoute.value.meta.sceneId).toBe('virtual-learners');
    expect(router.currentRoute.value.query.includeTest).toBe('true');
  });

  it('未知 page 由 catch-all 子路由提示并归一 /admin/overview', async () => {
    await router.push('/admin/bogus-page');
    expect(router.currentRoute.value.path).toBe('/admin/overview');
    expect(router.currentRoute.value.meta.sceneId).toBe('overview');
  });
});

describe('Admin 鉴权守卫', () => {
  it('无会话访问受保护页 → 重定向 /admin/login 并携带 redirect', async () => {
    // 先离开 /admin 落点：上一用例的未知 page 已在路由层归一为 /admin/overview，
    // 同一地址重复 push 不会触发导航守卫。
    await router.push('/login');
    setAdminSession(false);
    // 2026-12-08：标记缺失时守卫会用 HttpOnly cookie 自举一次，这里显式给出「后端没有会话」
    const getMeSpy = vi.spyOn(adminAuthApi, 'getMe').mockRejectedValue({ message: '会话已失效，请重新登录', status: 401 });
    try {
      await router.push('/admin/overview');
      expect(router.currentRoute.value.path).toBe('/admin/login');
      expect(router.currentRoute.value.query.redirect).toBe('/admin/overview');
    } finally {
      getMeSpy.mockRestore();
      setAdminSession(true);
    }
  });

  /* 2026-12-08 外部走查：本地标记丢失（换标签页 / 清站点数据 / sessionStorage 被回收）
     但 HttpOnly cookie 仍有效时，此前直接被踢回登录页——注释承诺过的 cookie 自举只做在
     相反的方向（有标记访问登录页）。现在补上这一侧。 */
  it('标记丢失但 cookie 会话有效 → 自举恢复标记并放行，不弹登录页', async () => {
    await router.push('/login');
    setAdminSession(false);
    const getMeSpy = vi.spyOn(adminAuthApi, 'getMe').mockResolvedValue({ status: 200 } as never);
    try {
      await router.push('/admin/overview');
      expect(router.currentRoute.value.path).toBe('/admin/overview');
      expect(hasAdminSession()).toBe(true);
    } finally {
      getMeSpy.mockRestore();
      setAdminSession(true);
    }
  });

  it('有会话访问受保护页 → 放行', async () => {
    await router.push('/admin/overview');
    expect(router.currentRoute.value.path).toBe('/admin/overview');
  });

  it('有会话标记访问登录页且后端确认会话有效 → 弹回 /admin/overview（原行为保留）', async () => {
    // 先落一个非登录路由：同路由重复 push 不触发守卫，测试间需真实导航
    await router.push('/admin/overview');
    const getMeSpy = vi.spyOn(adminAuthApi, 'getMe').mockResolvedValue({ status: 200 } as never);
    try {
      await router.push('/admin/login');
      expect(router.currentRoute.value.path).toBe('/admin/overview');
      expect(hasAdminSession()).toBe(true);
    } finally {
      getMeSpy.mockRestore();
    }
  });

  it('有会话标记访问登录页但后端返回 403（会话已吊销）→ 清标记放行登录页（错误门死锁出口）', async () => {
    await router.push('/admin/overview');
    // http.ts 错误归一化形态：{ message, status, response }（无 response.data 依赖）
    const getMeSpy = vi.spyOn(adminAuthApi, 'getMe').mockRejectedValue({ message: '会话已吊销或过期', status: 403 });
    try {
      await router.push('/admin/login');
      expect(router.currentRoute.value.path).toBe('/admin/login');
      expect(hasAdminSession()).toBe(false);
    } finally {
      getMeSpy.mockRestore();
      setAdminSession(true);
    }
  });

  it('有会话标记访问登录页但后端 401（Token 过期）→ 清标记放行登录页', async () => {
    await router.push('/admin/overview');
    const getMeSpy = vi.spyOn(adminAuthApi, 'getMe').mockRejectedValue({ message: 'Token 已过期', status: 401 });
    try {
      await router.push('/admin/login');
      expect(router.currentRoute.value.path).toBe('/admin/login');
      expect(hasAdminSession()).toBe(false);
    } finally {
      getMeSpy.mockRestore();
      setAdminSession(true);
    }
  });

  it('有会话标记访问登录页但网络故障（无 status）→ 维持弹回 overview（不因抖动误送登录页）', async () => {
    await router.push('/admin/overview');
    const getMeSpy = vi.spyOn(adminAuthApi, 'getMe').mockRejectedValue({ message: '暂时无法连接服务，请稍后重试。' });
    try {
      await router.push('/admin/login');
      expect(router.currentRoute.value.path).toBe('/admin/overview');
      expect(hasAdminSession()).toBe(true);
    } finally {
      getMeSpy.mockRestore();
    }
  });
});
