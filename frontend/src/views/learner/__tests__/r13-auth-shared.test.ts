/**
 * R13：登录 / 注册 / 找回密码三页共用回归。
 *  - V2AuthLayout 提供三页一致的主题切换（useIsDark + theme SSOT）、顶 Logo 与底部 Logo 同落点；
 *  - V2Footer compact 携带条款/隐私说明（无对应路由，纯说明不造死链）；
 *    演示数据定期清理提示由 VITE_DEMO_NOTICE 控制，默认关闭；
 *  - 三个 switch 入口均为 router-link 真链接；各页 h1 唯一；
 *  - 注册页「立即登录」保留 redirect 与 replace。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const h = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  routerResolve: vi.fn(() => ({ meta: { title: '学习台' } })),
  route: { query: {} as Record<string, unknown>, hash: '' },
  getRegistrationStatus: vi.fn(async () => ({ registrationEnabled: true })),
  register: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: h.routerPush, replace: h.routerReplace, resolve: h.routerResolve }),
  useRoute: () => h.route,
}));
vi.mock('@/stores/user', () => ({
  useUserStore: () => ({
    get user() {
      return { onboardingCompleted: false };
    },
    register: h.register,
  }),
}));
vi.mock('@/api/auth', () => ({
  authAPI: {
    getRegistrationStatus: h.getRegistrationStatus,
    resetPassword: vi.fn(),
    forgotPassword: vi.fn(),
  },
}));
vi.mock('@/utils/toast', () => ({
  toast: { success: h.toastSuccess, warning: h.toastWarning, error: h.toastError },
}));

import V2AuthLayout from '../V2AuthLayout.vue';
import V2Register from '../V2Register.vue';
import V2Footer from '../V2Footer.vue';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const RouterLinkStub = {
  props: {
    to: { type: [String, Object], required: true },
    replace: { type: Boolean, default: false },
  },
  template: '<a :href="typeof to === \'string\' ? to : to.path"><slot /></a>',
};

const authLayoutSrc = read('../V2AuthLayout.vue');
const footerSrc = read('../V2Footer.vue');
const loginSrc = read('../V2Login.vue');
const registerSrc = read('../V2Register.vue');
const resetSrc = read('../V2ResetPassword.vue');

const FOOTER_STUB = {
  name: 'V2Footer',
  props: { compact: Boolean, brandTo: String },
  template: '<div class="footer-stub" />',
};

function mountLayout() {
  return mount(V2AuthLayout, {
    slots: { default: '<p class="slot-probe">页面表单</p>' },
    global: {
      stubs: {
        AuthGoalDemo: { template: '<div class="demo-stub" />' },
        V2Footer: FOOTER_STUB,
        RouterLink: RouterLinkStub,
        'router-link': RouterLinkStub,
      },
    },
  });
}

describe('V2AuthLayout 主题切换（三页共用）', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.dataset.theme = 'light';
    document.documentElement.classList.remove('dark');
  });
  afterEach(() => {
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    document.documentElement.classList.remove('dark');
  });

  it('有可见可用的主题按钮：aria-label / title 同步、复用 Sun/Moon 图标与 useIsDark', () => {
    const w = mountLayout();
    const btn = w.find('.auth__theme');
    expect(btn.exists()).toBe(true);
    expect(btn.element.tagName).toBe('BUTTON');
    expect(btn.attributes('type')).toBe('button');
    expect(btn.attributes('aria-label')).toBe('切换为暗色模式');
    expect(btn.attributes('title')).toBe('切换为暗色模式');
    expect(btn.find('svg').exists()).toBe(true);
    expect(authLayoutSrc).toContain('useIsDark');
    expect(authLayoutSrc).toContain('applyDocumentTheme');
    expect(authLayoutSrc).toContain('writeTheme');
    expect(authLayoutSrc).toMatch(/import \{ Moon, Sun \} from 'lucide-vue-next'/);
  });

  it('点击后真实切换 data-theme（light→dark→light）并写入 v2_theme，按钮语义同步翻转', async () => {
    const w = mountLayout();
    const btn = w.find('.auth__theme');
    await btn.trigger('click');
    await flushPromises();
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('v2_theme')).toBe('dark');
    expect(localStorage.getItem('wenflow-theme')).toBe('dark');
    expect(btn.attributes('aria-label')).toBe('切换为亮色模式');
    expect(btn.attributes('title')).toBe('切换为亮色模式');

    await btn.trigger('click');
    await flushPromises();
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('v2_theme')).toBe('light');
    expect(btn.attributes('aria-label')).toBe('切换为暗色模式');
  });

  it('顶 Logo 与底部 Logo 同一落点 /，底标通过 brand-to="/" 传给 V2Footer', () => {
    const w = mountLayout();
    const topLogo = w.find('a.auth__logo');
    expect(topLogo.exists()).toBe(true);
    expect(topLogo.attributes('href')).toBe('/');
    expect(w.find('a.auth__back').attributes('href')).toBe('/');
    const footer = w.findComponent(FOOTER_STUB);
    expect(footer.props('compact')).toBe(true);
    expect(footer.props('brandTo')).toBe('/');
    expect(authLayoutSrc).toContain('<V2Footer compact brand-to="/" />');
    expect(footerSrc).toContain(':to="brandTarget"');
  });
});

describe('V2Footer compact：条款/隐私说明（不造死链）+ 演示提示由环境变量开关控制', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function mountFooter(props: { compact?: boolean; brandTo?: string }) {
    return mount(V2Footer, {
      props,
      global: { stubs: { RouterLink: RouterLinkStub, 'router-link': RouterLinkStub } },
    });
  }

  it('默认不显示演示环境/数据清理提示，仍保留使用条款/隐私说明且无 href 死链', () => {
    const w = mountFooter({ compact: true, brandTo: '/' });
    const legal = w.find('.v2footer__legal');
    expect(legal.exists()).toBe(true);
    expect(legal.attributes('aria-label')).toBe('使用条款与隐私说明');
    expect(legal.text()).toContain('使用条款与隐私说明');
    expect(legal.text()).toContain('账号信息仅用于登录与学习记录');
    expect(legal.text()).toContain('继续使用即表示你了解并同意上述说明');
    expect(legal.text()).not.toContain('演示环境');
    expect(legal.text()).not.toContain('数据会定期清理');
    expect(legal.text()).not.toContain('请勿填写真实');
    expect(legal.findAll('a')).toHaveLength(0);
    // 不编造 /terms /privacy 等不存在的路由（router/index.ts 未定义）
    expect(footerSrc).not.toMatch(/to="\/(terms|privacy|agreement)"/);
    expect(footerSrc).toContain("import.meta.env.VITE_DEMO_NOTICE === 'true'");
    expect(legal.attributes('href')).toBeUndefined();
  });

  it('VITE_DEMO_NOTICE=true 时显示演示环境与数据清理提示', () => {
    vi.stubEnv('VITE_DEMO_NOTICE', 'true');
    const w = mountFooter({ compact: true, brandTo: '/' });
    const legal = w.find('.v2footer__legal');
    expect(legal.exists()).toBe(true);
    expect(legal.text()).toContain('演示环境');
    expect(legal.text()).toContain('数据会定期清理');
    expect(legal.text()).toContain('请勿填写真实姓名、证件号等敏感信息');
    expect(legal.text()).toContain('继续使用即表示你了解并同意上述说明');
    expect(legal.findAll('a')).toHaveLength(0);
  });

  it('compact 品牌标指向 /（未显式传 brand-to 亦兜底），普通页脚仍指 /dashboard 且不带说明', () => {
    const compact = mountFooter({ compact: true });
    const compactBrand = compact.findAllComponents(RouterLinkStub).find((l) => l.text().includes('问流 WenFlow'));
    expect(compactBrand?.props('to')).toBe('/');

    const normal = mountFooter({});
    const normalBrand = normal.findAllComponents(RouterLinkStub).find((l) => l.text().includes('问流 WenFlow'));
    expect(normalBrand?.props('to')).toBe('/dashboard');
    expect(normal.find('.v2footer__legal').exists()).toBe(false);
  });
});

describe('三页共用入口 / 标题 / 链接静态契约', () => {
  const pages: Array<[string, string]> = [
    ['V2Login', loginSrc],
    ['V2Register', registerSrc],
    ['V2ResetPassword', resetSrc],
  ];

  it('三页都使用共用 V2AuthLayout（主题/Logo/页脚只维护一处）', () => {
    for (const [name, src] of pages) {
      expect(src, name).toContain('<V2AuthLayout>');
      expect(src, name).not.toContain('<h2');
    }
  });

  it('三页 switch 入口都是 router-link.switch__link，不再是 button 假链接', () => {
    for (const [name, src] of pages) {
      const sw = src.match(/<div class="switch">([\s\S]*?)<\/div>/)?.[1] ?? '';
      expect(sw, name).toContain('<router-link');
      expect(sw, name).toContain('class="switch__link"');
      expect(sw, name).not.toContain('<button');
      expect(src, name).toContain('.switch__link {');
      expect(src, name).not.toContain('.switch button');
    }
  });

  it('三页各只有一个 h1（登录「欢迎回来」/注册「加入问流」/找回「找回密码」）', () => {
    for (const [name, src] of pages) {
      expect(src.match(/<h1[\s>]/g) ?? [], name).toHaveLength(1);
    }
    expect(loginSrc).toContain('<h1>欢迎回来</h1>');
    expect(registerSrc).toContain('<h1>加入问流</h1>');
    /* 2027-01-01 PUB-08 二次优化：服务端判令牌失效后标题切「重置链接已失效」并给重新找回入口。 */
    expect(resetSrc).toContain("<h1>{{ tokenInvalid ? '重置链接已失效' : hasToken ? '设置新密码' : '找回密码' }}</h1>");
  });
});

describe('V2Register「立即登录」真链接', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.route.query = {};
    h.getRegistrationStatus.mockResolvedValue({ registrationEnabled: true });
  });

  it('渲染为 <a href="/login">，保留 redirect，并沿用 replace 语义', async () => {
    h.route.query = { redirect: '/learning-paths?tab=active' };
    const w = mount(V2Register, {
      global: {
        stubs: {
          V2AuthLayout: { template: '<div><slot /></div>' },
          RouterLink: RouterLinkStub,
          'router-link': RouterLinkStub,
        },
      },
    });
    await flushPromises();
    expect(w.findAll('h1')).toHaveLength(1);
    expect(w.find('h1').text()).toBe('加入问流');
    const link = w.find('.switch__link');
    expect(link.element.tagName).toBe('A');
    expect(link.attributes('href')).toBe('/login');
    expect(link.text()).toBe('立即登录');
    expect(w.find('.switch button').exists()).toBe(false);
    const stub = w.findAllComponents(RouterLinkStub).find((l) => l.text() === '立即登录');
    expect(stub?.props('to')).toEqual({ path: '/login', query: { redirect: '/learning-paths?tab=active' } });
    expect(stub?.props('replace')).toBe(true);
  });
});
