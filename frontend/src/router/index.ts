import { createRouter, createWebHistory, RouteRecordRaw, type LocationQueryRaw } from 'vue-router';
import { nextTick } from 'vue';
import { useUserStore } from '../stores/user';
import { adminAuthApi, clearAdminSession, hasAdminSession, markAdminSession } from '../api/adminApi';
import { getProjectionToken } from '../utils/projection';
import { applyDocumentTheme, readTheme } from '../utils/theme';
import { sessionStorageSafe } from '../utils/storage';
import { legacyHealthTabRedirect, legacySystemSettingsTabRedirect, legacyRedirects } from './legacyRedirects';
import { adminLegacyDetailRedirect, adminRoutes } from './adminRoutes';
import { detailPathOf } from '@/views/admin/admin-shell/detailPaths';
import { agentLogsBeforeEnter } from './agentLogsGuard';

function syncThemeForRoute(_path: string) {
  applyDocumentTheme(readTheme());
}

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'Home',
    component: () => import('@/views/HomeNext.vue'),
    meta: { title: '首页' }
  },
  {
    path: '/vision',
    name: 'Vision',
    component: () => import('@/views/VisionNext.vue'),
    meta: { title: '愿景' }
  },
  {
    path: '/login',
    name: 'Login',
    component: () => import('@/views/learner/V2Login.vue'),
    meta: { title: '登录' }
  },
  {
    path: '/register',
    name: 'Register',
    component: () => import('@/views/learner/V2Register.vue'),
    meta: { title: '注册' }
  },
  {
    path: '/reset-password',
    name: 'ResetPassword',
    component: () => import('@/views/learner/V2ResetPassword.vue'),
    meta: { title: '找回密码' }
  },
  {
    path: '/onboarding',
    name: 'V2Onboarding',
    component: () => import('@/views/learner/V2Onboarding.vue'),
    meta: { title: '开始使用', requiresAuth: true }
  },
  {
    path: '/dashboard',
    name: 'V2Dashboard',
    component: () => import('@/views/learner/V2Dashboard.vue'),
    meta: { title: '学习台', requiresAuth: true }
  },
  {
    path: '/learning-paths',
    name: 'V2LearningPaths',
    component: () => import('@/views/learner/V2LearningPaths.vue'),
    meta: { title: '学习路径', requiresAuth: true }
  },
  {
    path: '/learning-state',
    name: 'V2LearningState',
    component: () => import('@/views/learner/V2LearningState.vue'),
    meta: { title: '学习状态', requiresAuth: true }
  },
  {
    // 用户侧知识图谱**聚合页**（全部路径；学习页里的图谱只看当前路径）
    path: '/knowledge-map',
    name: 'V2KnowledgeMap',
    component: () => import('@/views/learner/V2KnowledgeMap.vue'),
    meta: { title: '知识图谱', requiresAuth: true }
  },
  {
    path: '/learning-path/:id',
    name: 'V2LearningPathDetail',
    component: () => import('@/views/learner/V2LearningPathDetail.vue'),
    meta: { title: '学习路径详情', requiresAuth: true }
  },
  {
    path: '/learn/:taskId',
    name: 'V2LearningPage',
    component: () => import('@/views/learner/V2LearningPage.vue'),
    meta: { title: '学习中', requiresAuth: true }
  },
  {
    path: '/learn/:taskId/evaluation/:sessionId',
    name: 'LearningEvaluationPage',
    component: () => import('@/views/LearningEvaluationPage.vue'),
    meta: { title: '课程评估', requiresAuth: true }
  },
  {
    path: '/user',
    redirect: '/user/account',
    meta: { title: '个人中心', requiresAuth: true }
  },
  {
    path: '/user/account',
    name: 'UserAccount',
    component: () => import('@/views/Profile.vue'),
    meta: { title: '账户', requiresAuth: true }
  },
  {
    path: '/user/agent-logs',
    name: 'UserAgentLogs',
    component: () => import('@/views/user/AgentLogs.vue'),
    meta: { title: '调用日志', requiresAuth: true },
    beforeEnter: agentLogsBeforeEnter
  },
  {
    path: '/user/settings',
    name: 'UserSettings',
    component: () => import('@/views/user/Settings.vue'),
    /* P2-32（设计评审 4.2）：页内容已含密码/注销/MCP，页名「设置」名实相符；
       「API 接入」降为页内第一个分区的 H3 名 */
    meta: { title: '设置', requiresAuth: true }
  },
  {
    // 成就 / 学习历史收在个人中心（走 CapabilityShell 分段导航）
    path: '/user/achievements',
    name: 'UserAchievements',
    component: () => import('@/views/learner/V2Achievements.vue'),
    meta: { title: '成就', requiresAuth: true }
  },
  {
    path: '/user/learning-history',
    name: 'UserLearningHistory',
    component: () => import('@/views/learner/V2LearningHistory.vue'),
    meta: { title: '学习历史', requiresAuth: true }
  },
  {
    path: '/goal-conversation/:conversationId?',
    name: 'V2GoalConversation',
    component: () => import('@/views/learner/V2GoalConversation.vue'),
    meta: { title: '目标规划', requiresAuth: true }
  },
  {
    path: '/library',
    name: 'V2Library',
    component: () => import('@/views/learner/V2Library.vue'),
    meta: { title: '资料库', requiresAuth: true }
  },
  // ===== 旧 /v2/* 预览地址已于 2026-11-01 移除（用户拍板）=====
  // 新 UI 上线后这些地址只是重定向，长期无人引用；连带清理见：巡检脚本
  // scripts/ui-audit.mjs --mode=v4-ui 的 v2-* 条目、README 的 /v2 说明。
  // 另注意：组件名与目录仍沿用 views/learner/ + V2* 前缀（只改了 URL，没改命名）。
  {
    path: '/admin/login',
    name: 'AdminLogin',
    component: () => import('@/views/admin/Login.vue'),
    meta: { title: '管理员登录' }
  },
  ...legacyRedirects,
  /* 管理控制台（Phase 3.1.2）：/admin/<scene> 是嵌套路由，scene 由匹配到的子路由决定；
     对外 URL / 旧别名 / ?view=&id= 详情形态全部保持不变。路由表见 router/adminRoutes.ts。 */
  ...adminRoutes,
  {
    path: '/:pathMatch(.*)*',
    name: 'NotFound',
    component: () => import('@/views/NotFound.vue'),
    meta: { title: '页面不存在' }
  }
];
/* #20（跟踪单 #45）：≤1023px 挂着底部 dock 的页面，滚动发生在 .v2-page 容器内部
   （v2.css 把滚动视口收窄到底栏上沿）。window 的 scrollY 恒为 0，Vue Router 的
   savedPosition 因此对这类页面无效——不补这一段，浏览器「后退」会丢失原来的滚动位置。
   键用 history.state 的 position+current（Vue Router/浏览器为每个历史条目提供，单调且稳定）。 */
function dockScroller(): HTMLElement | null {
  const el = document.querySelector<HTMLElement>('.v2-page:has(> .v2nav__dock)');
  if (!el) return null;
  // 桌面档 dock 仍在 DOM（display:none），但 .v2-page 不是滚动容器（overflow:visible）——
  // 只有窄屏 v2.css 把 overflow-y 设成 auto 时才算「容器滚动」。
  return getComputedStyle(el).overflowY === 'auto' ? el : null;
}

function dockScrollKey(): string | null {
  const state = window.history.state as { position?: number; current?: string } | null;
  if (!state || !Number.isFinite(state.position)) return null;
  return `wf:dockScroll:${state.position}:${state.current || ''}`;
}

function saveDockScrollPosition() {
  const el = dockScroller();
  const key = dockScrollKey();
  if (!el || !key) return;
  try {
    sessionStorageSafe.setItem(key, String(el.scrollTop));
  } catch {
    /* 隐私模式/配额满：恢复失败最多回到顶部，不影响导航 */
  }
}

/* 滚动时按「当时的历史条目」记账。不能放在 beforeEach：popstate 已经把 history.state
   切到目标条目，而 DOM 还是旧页面，会把旧页面的位置写到目标条目的键上。 */
let dockScrollSaveTimer: ReturnType<typeof setTimeout> | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('scroll', () => {
    if (dockScrollSaveTimer) return;
    dockScrollSaveTimer = setTimeout(() => {
      dockScrollSaveTimer = null;
      saveDockScrollPosition();
    }, 60);
  }, { passive: true, capture: true });
}

/* 回退页的数据是异步拉的：nextTick 时页面可能还没有内容高度，直接写 scrollTop 会被钳回 0。
   在 1.5s 内逐帧重试，直到写入生效（或用户自己滚出非 0 位置）即停。 */
function applyDockScrollTop(el: HTMLElement, top: number) {
  if (!(top > 0)) return;
  const deadline = Date.now() + 1500;
  const attempt = () => {
    if (!el.isConnected || Date.now() > deadline) return;
    el.scrollTop = top;
    if (el.scrollTop === 0) requestAnimationFrame(attempt);
  };
  attempt();
}

/* 等新页面挂载后再判断：目标若是窄屏 dock 页，就把位置写回容器（.v2-page）；
   否则交回 Vue Router 原来的 window 位置（savedPosition / 回顶），非 dock 页行为不变。 */
async function restoreDockScrollPosition(
  fallback: { left: number; top: number }
): Promise<{ left: number; top: number } | void> {
  await nextTick();
  const el = dockScroller();
  if (!el) return fallback;
  const key = dockScrollKey();
  let top = 0;
  if (key) {
    try {
      const raw = sessionStorageSafe.getItem(key);
      if (raw !== null) top = Number(raw) || 0;
    } catch {
      /* 读不到就回顶 */
    }
  }
  applyDockScrollTop(el, top);
}

const router = createRouter({
  history: createWebHistory(),
  routes,
  scrollBehavior(to, from, savedPosition) {
    if (to.path === from.path && to.hash === from.hash) return false;
    if (to.hash) return { el: to.hash };
    return restoreDockScrollPosition(savedPosition ?? { left: 0, top: 0 });
  }
});

router.beforeEach(async (to, from, next) => {
  /* 2026-12-18：健康中心单页化 / 技能核查并入 Skill 目录的旧 ?tab= 改投（含 query 清理）走
     legacyHealthTabRedirect；系统设置 ?tab= 规范化（B-F2）走 legacySystemSettingsTabRedirect——
     已下线的 addons、未知/缺失 tab 一律 replace 成 ?tab=api；合法五键原样保留，其它 query/hash 不动；
     规范化后 raw === canonical 不再改写，无回环。 */
  const tabRedirect = legacyHealthTabRedirect(to) || legacySystemSettingsTabRedirect(to);
  if (tabRedirect) {
    next(tabRedirect);
    return;
  }
  /* 退役 tab 老深链（健康检查/漂移）→ 健康中心独立页。
     此前改投写在 Skills.vue 的 query watch 里，要等控制台首屏启动完、Skills 场景挂载后才发生，
     实测 3-5s 内用户先看到的是目标错误的页面；路由级在导航瞬间完成改投（2026-09-29 功能走查）。 */
  if (to.path === '/admin/skills') {
    const tab = typeof to.query.tab === 'string' ? to.query.tab : '';
    if (tab === 'health' || tab === 'drift') {
      const query = { ...to.query };
      delete query.tab;
      next({ path: '/admin/health-center', query });
      return;
    }
    /* Prompt 评估 2026-11-01 下线（用户「先下线吧，不需要了」）：?tab=prompt-eval 与
       /admin/prompt-eval 一并落回 Skill 目录——它 2026-10-25 就是从这里的页签拆出去的，
       老书签/外链不留 404，也不留一个已经摘掉的空页签（tab 键删掉，Skills 落默认页签）。 */
    if (tab === 'prompt-eval') {
      const query = { ...to.query };
      delete query.tab;
      delete query.peTab;
      next({ path: '/admin/skills', query });
      return;
    }
  }
  /* 运营中心的系统页签 2026-11-01 迁入「系统设置」：老深链（含站外书签、健康中心与
     审计日志里写死的地址）一律路由级改投，别等 OpsHub 挂载后用 watch 兜——那样用户会先
     看到一个已经不存在这些页签的运营中心。?user= 等定位参数原样带走。
     2026-11-11：运维工具页签一度下线；2026-12-17 起放回系统设置 tools 页签（旧 /admin/ops-tools 改投）。
     2026-12-06：插件页签下线；/admin/addons、/admin/external-capabilities 与
     /admin/api-config?tab=addons 在别名区直接改投 /admin/system-settings?tab=api。
     注意 /admin/api-config?tab=addons|virtual|security 的改投**不在这里**：
     它们走别名区的函数式 redirect，进 beforeEach 时 path 早已不是 api-config。 */
  if (to.path === '/admin/ops-hub' && typeof to.query.tab === 'string') {
    if (to.query.tab === 'tools') {
      // 2026-12-17：运维工具放回「系统设置」页签（原 11-11 曾并回健康中心）
      next({ path: '/admin/system-settings', query: to.query });
      return;
    }
    const moved: Record<string, string> = { export: 'export', security: 'security', access: 'access' };
    const target = moved[to.query.tab];
    if (target) {
      const query = { ...to.query, tab: target };
      next({ path: '/admin/system-settings', query });
      return;
    }
    /* 2026-11-09「运营待办」空壳页签下线（顶部四张读数卡已承载待办数）：
       老书签/外链 ?tab=todo 路由级改投默认的「反馈」页签，?status= 等定位参数原样带走。 */
    if (to.query.tab === 'todo') {
      const query = { ...to.query, tab: 'feedback' };
      next({ path: '/admin/ops-hub', query, replace: true });
      return;
    }
  }
  /* 复习积压的单用户明细（?userId=）落在学习者详情的「记忆与复习」页签：
     复习积压列表读的是 FSRS 普查（记忆痕迹 / 待复习 / 记忆强度），与同名页签同源；
     改投「记忆调度」会只给出温故计划与归并审计——对一个刚在列表里点进来的用户
     全是 0 与 —，被点的那条记忆根本不在屏上（2026-11-02 评审 R58）。 */
  if (to.path === '/admin/memory-review' && typeof to.query.userId === 'string' && to.query.userId) {
    const query = { ...to.query };
    const userId = String(query.userId);
    delete query.userId;
    // 列表读的是账号级全路径口径；改投详情必须同时带 pathScope=all，否则落默认当前单路径（可能 0 条）。
    next({ path: detailPathOf('learner-state', 'learner', userId), query: { ...query, tab: 'memory', pathScope: 'all' } });
    return;
  }
  /* 运营中心的 ?status= 只认当前页签的枚举：别的页签留下的值（反馈的 new 落到公告）
     会把列表筛成空表。非法值丢弃，页签与其余参数照旧。 */
  if (to.path === '/admin/ops-hub' && typeof to.query.status === 'string' && to.query.status) {
    /* 默认页签 = feedback（2026-11-09 运营待办下线后）：裸 ?status=new 深链仍合法。 */
    const tab = typeof to.query.tab === 'string' ? to.query.tab : 'feedback';
    const allowed: Record<string, readonly string[]> = {
      feedback: ['new', 'triaged', 'resolved', 'dismissed'],
      announce: ['published', 'expired', 'draft', 'archived'],
    };
    if (!(allowed[tab] || []).includes(to.query.status)) {
      const query = { ...to.query };
      delete query.status;
      next({ path: to.path, query, replace: true });
      return;
    }
  }
  /* 详情 URL 路径化（Phase 3.1.2 收尾）：旧 /admin/<scene>?view=<type>&id=<id>（以及 ?skill=）
     在进入导航时改投新路径，保留 includeTest/stage/tab/skdTab/from* 等伴随参数。
     场景子路由的 beforeEnter 也做同一件事；这里兜住「同场景只改 query」的导航
     （beforeEnter 不会对同一条路由记录的 query 变化重跑）。 */
  const legacyDetail = adminLegacyDetailRedirect(to);
  if (legacyDetail) {
    next(legacyDetail);
    return;
  }
  /* Skill 详情新旧路径同形：旧 ?tab= 映射到详情页独立键 ?skdTab=（详情路由的 beforeEnter
     处理首次进入；这里兜住同一详情路由上只改 query 的导航）。 */
  if (to.meta.subPageView === 'skill' && typeof to.query.tab === 'string' && to.query.skdTab == null) {
    const query: LocationQueryRaw = { ...to.query, skdTab: to.query.tab };
    delete query.tab;
    next({ path: to.path, query, replace: true });
    return;
  }
  document.title = `${to.meta.title || '问流 WenFlow'} - 问流 WenFlow`;
  syncThemeForRoute(to.path);
  const usesAdminSurface = to.path.startsWith('/admin/') && to.path !== '/admin/login';
  document.body.classList.toggle('admin-route', usesAdminSurface);

  /* ISSUE-12:标记缺失时用 HttpOnly cookie 自举恢复会话(标记+档案),有效会话不再误弹登录页。
     管理端不用学习者会话(判据是 hasAdminSession),这里若照常自举,每个管理页导航都会
     打一条注定 401 的 /api/users/me——巡检实测 60 条失败请求全是它。
     #34（2026-10-15 走查）：同族的浪费还在公开页——游客打开 `/`、`/login`、`/register`
     每次整页加载都要探一次注定 401 的 /users/me，控制台留下报错观感，且多一次无意义请求。
     故自举只做在「真的需要会话」的路由上：只有受保护路由（缺会话会被拦，必须知道有没有）；
     公开页一律不探。标记被清但 cookie 仍有效的那类用户，落在公开页不再被自动登入（点一下登录
     即可），一旦走到任何受保护路由即刻自举——ISSUE-12 要保证的「有效会话不误弹登录页」
     仍成立，只让出公开页这一次网络往返。 */
  const isAdminRoute = to.path.startsWith('/admin');
  const hasSession = isAdminRoute
    ? false
    : to.meta.requiresAuth === true
      ? await useUserStore().restoreFromCookie()
      : useUserStore().hasSession;
  const projectionToken = getProjectionToken();
  let adminSession = hasAdminSession();

  /* 标记缺失时用 HttpOnly cookie 自举（2026-12-08 外部走查）：
     上面这段注释一直承诺「有效会话不再误弹登录页」，但此前只在**标记存在**访问登录页时
     才验证 cookie；标记丢失（换了标签页形态、清过站点数据、sessionStorage 未勾「记住」时
     被系统回收）而 cookie 仍有效的那类用户，直接被踢回登录页。
     现在反过来补：受保护页缺标记 → 问后端一次；确实有效就补回标记并放行，
     只有后端明确 401/403 才判失效。网络抖动按「放行」——宁可让页面自己报错，
     也不要把有效会话误判成未登录（与下面 AdminLogin 分支的容错口径一致）。 */
  if (to.meta.requiresAdminAuth && !adminSession) {
    try {
      await adminAuthApi.getMe();
      markAdminSession(true);
      adminSession = true;
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status !== 401 && status !== 403) adminSession = true;
    }
  }

  // 管理平台路由检查
  if (to.meta.requiresAdminAuth) {
    if (!adminSession) {
      next({ path: '/admin/login', query: { redirect: to.fullPath } });
      return;
    }
    next();
    return;
  }

  // 普通用户路由检查
  if (to.meta.requiresAuth && !hasSession && !projectionToken) {
    next({ path: '/login', query: { redirect: to.fullPath }, replace: true });
    return;
  }

  // 新用户引导双向门控：未完成 → 强制进引导页；已完成 → 不再允许停留在引导页。
  // 只做单向（未完成才跳）会让已完成用户刷新 /onboarding 仍看到向导，且页面读到
  // 上个账号的本地档案（2026-12-14 E2E 走查）。
  if (to.meta.requiresAuth && hasSession) {
    try {
      // 审计 #10：档案经 user store 缓存（onboardingCompleted 已知即命中），
      // 完成回写/登录拉取/登出清空沿 store 生命周期失效，高频导航不再重复请求
      // /onboarding 必须强制拉一次档案：本地缓存可能是上一个账号的 completed=true
      // （切号/脚本登录不会经过 markLoggedIn 水合），直接信缓存会把新用户赶出引导页。
      const profile = await useUserStore().ensureProfile(to.path === '/onboarding');
      if (to.path === '/onboarding') {
        if (profile?.onboardingCompleted === true) {
          const rawRedirect = Array.isArray(to.query.redirect) ? to.query.redirect[0] : to.query.redirect;
          const redirect = typeof rawRedirect === 'string'
            && rawRedirect.startsWith('/')
            && !rawRedirect.startsWith('//')
            ? rawRedirect
            : '/dashboard';
          /* 2026-12-16 合并后深链走查：对象形式的 `{ path }` 不会被 vue-router 解析 query/hash，
             `/goal-conversation?topic=…&code=…` 整段查询被丢（专题与口令一起没了）。
             用字符串形式交给 next()，由路由按完整 location 解析；并挡住 redirect 指向
             /onboarding 自身的自循环（已完成用户会原地打转）。 */
          const resolved = router.resolve(redirect);
          next(resolved.path === '/onboarding' ? '/dashboard' : redirect);
          return;
        }
      } else if (profile?.onboardingCompleted === false) {
        next({ path: '/onboarding', query: { redirect: to.fullPath } });
        return;
      }
    } catch {
      /* 获取 profile 失败不阻塞正常导航 */
    }
  }

  // 已登录用户访问登录/注册页
  if ((to.name === 'Login' || to.name === 'Register') && (hasSession || projectionToken)) {
    next('/dashboard');
    return;
  }

  // 已登录管理员访问管理登录页：先向后端确认会话真的有效再弹回总览。
  // 本地标记（localStorage）无从感知服务端吊销——会话被吊销/过期后（403 错误门场景）
  // 用户主动来登录页时，若照旧直接弹回 overview 就死锁（唯一出口只剩错误门上不显眼的
  // 「退出登录」）。确认失效（401/403）则清掉标记放行登录页；非认证失败（网络抖动等）
  // 维持原弹回行为，避免瞬时故障把有效管理员误送到登录页。
  if (to.name === 'AdminLogin' && adminSession) {
    try {
      await adminAuthApi.getMe();
      next('/admin/overview');
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status === 401 || status === 403) {
        clearAdminSession();
        next();
      } else {
        next('/admin/overview');
      }
    }
    return;
  }
  /* 2026-12-17 切换路径防闪：站内进入/切换路径详情前，先等详情预取（≤1.2s，失败放行），
     新页挂载即有数据，不再先闪一帧整页 loading；首次直达仍由详情页自己的 loading 承接。 */
  if (to.name === 'V2LearningPathDetail' && typeof to.params.id === 'string' && to.params.id && from.matched.length > 0) {
    try {
      const { waitForPathDetailPrefetch } = await import('@/views/learner/path-detail/pathDetailCache');
      await waitForPathDetailPrefetch(to.params.id);
    } catch { /* 预取失败不拦导航 */ }
  }
  next();
});
/* 路由切换后把焦点交给主内容容器（WCAG 2.4.3 / 4.1.3）：
   键盘与读屏用户导航后焦点不再滞留在旧页链接上，新页标题可被立即播报。
   app-main 带 tabindex="-1"（App.vue 预留的 skip-link 落点），
   程序化 focus 不匹配 :focus-visible，不会画出焦点环。 */
router.afterEach((to, from) => {
  if (to.path === from.path) return; // 仅路径变化（hash/query 变更不打断当前阅读）
  nextTick(() => {
    document.getElementById('app-main')?.focus({ preventScroll: true });
  });
});
export default router;
