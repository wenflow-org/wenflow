/**
 * R14（2026-12-22）首次引导语气回归（V2Onboarding.vue）：
 *
 * 站在第一次进来的非技术用户视角，四步都要说清「大概多久 / 会得到什么 /
 * 下一步发生什么 / 不想看怎么办」，去掉内部术语与催促词；同时锁住 R13 的
 * 第 4 步出口修复不因文案改动回退：第 1–3 步仍有「跳过引导」，第 4/4 步只有
 * 「开始规划」+「先看看学习台」两个出口。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import V2Onboarding from '../V2Onboarding.vue';

const postMock = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const routeState = vi.hoisted(() => ({ query: {} as Record<string, string> }));
const userMock = vi.hoisted(() => ({
  user: { name: '小林' } as { name?: string },
  isLoggedIn: true,
  ensureProfile: vi.fn(async () => ({ onboardingCompleted: false })),
  markOnboardingCompleted: vi.fn()
}));

vi.mock('@/utils/api', () => ({ default: { get: vi.fn(), post: postMock } }));
vi.mock('@/stores/user', () => ({ useUserStore: () => userMock }));
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  return {
    ...actual,
    useRoute: () => routeState,
    useRouter: () => ({ push: vi.fn(), replace: replaceMock })
  };
});

/** 引导页里的 <router-link> 在测试环境没有路由插件：用最小 stub 渲染成可点的 <a>（不真跳转）。 */
const RouterLinkStub = defineComponent({
  name: 'RouterLink',
  props: { to: { type: String, default: '' } },
  setup(props, { slots }) {
    return () => h('a', {
      href: props.to,
      onClick: (e: MouseEvent) => e.preventDefault()
    }, slots.default ? slots.default() : []);
  }
});

function mountOnboarding() {
  return mount(V2Onboarding, {
    global: { components: { RouterLink: RouterLinkStub } }
  });
}

async function goToStep(w: VueWrapper, target: number) {
  for (let i = 0; i < 6; i += 1) {
    const label = w.find('.ob__progress-label').text();
    const cur = Number(label.match(/第\s*(\d+)/)?.[1] || 0);
    if (cur >= target) return;
    await w.find('.ob__cta').trigger('click');
    await flushPromises();
  }
  throw new Error('未走到第 ' + target + ' 步');
}

beforeEach(() => {
  postMock.mockReset();
  postMock.mockResolvedValue({ success: true, data: {} });
  replaceMock.mockReset();
  routeState.query = {};
  userMock.user = { name: '小林' };
  userMock.isLoggedIn = true;
  userMock.ensureProfile.mockReset();
  userMock.ensureProfile.mockResolvedValue({ onboardingCompleted: false });
  userMock.markOnboardingCompleted.mockReset();
});

describe('R14 首次引导语气：说人话、可预期、低压力', () => {
  it('四步都不出现内部术语、催促词或感叹号，且仍是 4 步', async () => {
    const w = mountOnboarding();
    await flushPromises();
    const banned = [
      '目标澄清', '澄清', '学习状态', '复盘', '知识图谱', '能执行', '边界',
      '生成失败信息不丢', '健康度', '学习疲劳', '最优训练区', '只盯', '必须', '！', '!'
    ];
    for (const step of [1, 2, 3, 4]) {
      expect(w.find('.ob__progress-label').text()).toContain(`第 ${step} / 4 步`);
      const text = w.find('.ob__card').text();
      for (const word of banned) {
        expect(text, `第 ${step} 步出现了内部术语/催促词「${word}」`).not.toContain(word);
      }
      if (step < 4) {
        expect(w.find('.ob__later').text()).toBe('跳过引导');
        await w.find('.ob__cta').trigger('click');
        await flushPromises();
      }
    }
    w.unmount();
  });

  it('第 1 步：先给时长与「随时可以跳过」，并说清会得到一条学习路径', async () => {
    const w = mountOnboarding();
    await flushPromises();
    const card = w.find('.ob__card').text();
    expect(card).toContain('第一次来');
    expect(card).toContain('学习路径');
    expect(card).toContain('1 分钟');
    expect(card).toContain('随时可以跳过');
    expect(w.find('.ob__flow').text()).toContain('分成小步骤');
    expect(w.find('.ob__flow').text()).not.toContain('阶段 + 任务');
    expect(w.find('.ob__cta').text()).toContain('看看怎么用');
    expect(w.find('.ob__later').text()).toBe('跳过引导');
    w.unmount();
  });

  it('第 2 步：把术语换成像聊天一样的说法，并交代会问什么、要多久', async () => {
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 2);
    const card = w.find('.ob__card').text();
    expect(card).toContain('说说最近想解决的一件事');
    expect(card).toContain('不用想得很完整');
    expect(card).toContain('像聊天一样');
    expect(card).toContain('每天能拿出多少时间');
    expect(card).toContain('几分钟');
    expect(w.find('.ob__chip').text()).toBe('先聊几句');
    expect(w.find('.ob__hint').text()).toContain('方向方案');
    expect(w.find('.ob__hint').text()).toContain('确认后才开始生成路径');
    expect(w.find('.ob__later').text()).toBe('跳过引导');
    w.unmount();
  });

  it('第 3 步：说清会拿到学习路径、生成要等多久、失败怎么办', async () => {
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 3);
    const card = w.find('.ob__card').text();
    expect(card).toContain('你会拿到一条学习路径');
    expect(card).toContain('今天先做哪一件');
    expect(card).toContain('大目标拆成小步骤');
    expect(card).toContain('进度自动保存');
    expect(card).toContain('不合适随时能调');
    const hint = w.find('.ob__hint').text();
    expect(hint).toContain('1–2 分钟');
    expect(hint).toContain('重试');
    expect(hint).toContain('不用重说');
    expect(w.find('.ob__later').text()).toBe('跳过引导');
    w.unmount();
  });

  it('第 4 步：说清现在没有路径、主 CTA 会做什么；只保留 R13 的两枚出口', async () => {
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 4);
    const card = w.find('.ob__card').text();
    expect(card).toContain('每天打开学习台，今天做什么已经排好');
    expect(card).toContain('不用自己排计划');
    const hint = w.find('.ob__hint').text();
    expect(hint).toContain('现在还没有学习路径');
    expect(hint).toContain('开始规划');
    expect(hint).toContain('聊几句');
    expect(hint).toContain('先逛逛学习台');
    expect(w.find('.ob__demo-metrics').text()).toContain('精力');
    expect(w.find('.ob__cta').text()).toContain('开始规划');
    expect(w.find('.ob__goal').text()).toBe('先看看学习台 ›');
    expect(w.find('.ob__goal').attributes('href')).toBe('/dashboard');
    // R13：第 4/4 步不再并排「跳过引导」——次级出口只有一个
    expect(w.find('.ob__later').exists()).toBe(false);
    expect(w.findAll('.ob__goal, .ob__later').length).toBe(1);
    expect(card).not.toContain('跳过引导');
    w.unmount();
  });

  it('带 redirect 时第 4 步说明改成回原目标（主 CTA「继续」），仍只有一枚次级出口', async () => {
    routeState.query = { redirect: '/library?tab=all' };
    const w = mountOnboarding();
    await flushPromises();
    await goToStep(w, 4);
    expect(w.find('.ob__cta').text()).toContain('继续');
    const hint = w.find('.ob__hint').text();
    expect(hint).toContain('回到刚才的页面');
    expect(hint).toContain('目标规划');
    expect(w.find('.ob__later').exists()).toBe(false);
    expect(w.findAll('.ob__goal, .ob__later').length).toBe(1);
    w.unmount();
  });
});
