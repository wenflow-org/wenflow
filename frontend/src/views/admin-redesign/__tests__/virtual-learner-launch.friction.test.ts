/**
 * 启动弹层（VirtualLearnerLaunch）与用人设模拟试跑（skill-design/persona-trial）的对抗度口径（2026-10-26；
 * - 同一个后端枚举 frictionBudget 此前两处两套词（「无摩擦 / 压力测试」vs「配合 / 极端」），
 *   运营读成两个参数；词表收到 vlab.ts 的 FRICTION_OPTIONS，两处共用。
 * - 启动弹层收成「故事 + 启动」一行，运行模式与对抗预算折进「更多设置」并保留默认值。
 *
 * 2026-11-10 试跑入口从虚拟学习者行菜单迁到 Skill 详情 → 试跑，组件换成 persona-trial）：
 * 启动弹层 Teleport 到 body，查询走 document.body（cleanup / batch 测试同判例）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const { storiesMock } = vi.hoisted(() => ({
  storiesMock: vi.fn(async () => ({
    data: {
      data: {
        stories: [
          { storyId: 's1', storyTitle: '函数补差', stats: { totalRuns: 0, pathCount: 0 } },
          { storyId: 's2', storyTitle: '立体几何', stats: { totalRuns: 2, pathCount: 1 } }
        ]
      }
    }
  }))
}));

vi.mock('@/api/adminApi', () => ({
  adminVirtualLearnersApi: {
    getVirtualLearnerStories: storiesMock,
    startVirtualSession: vi.fn(async () => ({ data: { data: { id: 'sess-1', autopilot: 'started' } } })),
    startBlackboxVirtualSession: vi.fn(async () => ({ data: { data: { id: 'sess-1', autopilot: 'started' } } }))
  },
  adminPromptOpsApi: { runEval: vi.fn(async () => ({ data: { data: { results: [] } } })) },
  /* 试跑弹窗会读所选能力的生效提示词（R7：面板里要能看见跑的是哪条） */
  adminSkillsApi: {
    getEffectiveSkillPrompt: vi.fn(async () => ({
      data: { data: { prompt: { version: 3, systemPrompt: '你是目标对话助手' } } }
    }))
  }
}));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn(), close: vi.fn() } }));
vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    errMsg: (e: unknown) => String(e),
    refreshLiveVirtuals: vi.fn(),
    // 人设试跑的面板从这份全量清单取「虚拟学习者」选项
    liveVirtuals: ref([{ id: 'p1', name: '小陈' }]),
  };
});
vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return { isLive: ref(true), openSubPage: vi.fn() };
});

import VirtualLearnerLaunch from '../VirtualLearnerLaunch.vue';
import PersonaTrial from '../skill-design/persona-trial.vue';
import { FRICTION_OPTIONS } from '../vlab';
import { adminVirtualLearnersApi } from '@/api/adminApi';
import { toast } from '@/utils/toast';
import { refreshLiveVirtuals } from '../live';
import { chooseMkSelect, mkSelectLabels } from '@/components/mk/__tests__/mkSelect';

const EXPECTED_LABELS = FRICTION_OPTIONS.map((o) => o.label);
/* Teleport 打平到组件内（attachTo body）：MkSelect 助手按 aria-label 在 wrapper 里定位 */
const mountOpts = { attachTo: document.body, global: { stubs: { teleport: true } } };

beforeEach(() => {
  document.body.innerHTML = '';
  vi.clearAllMocks();
});

async function openLaunch() {
  const w = mount(VirtualLearnerLaunch, mountOpts);
  await (w.vm as unknown as { open: (s: unknown) => Promise<void> }).open({ id: 'p1', name: '小陈', storyCount: 2 });
  await flushPromises();
  return w;
}


/** 故事 ≤5 时是平铺单选卡：按标题点选，替代旧的「选择故事」下拉 */
async function pickStory(w: ReturnType<typeof mount>, title: string) {
  const el = w.findAll('.vl-story-option').find((b) => b.text().includes(title));
  if (!el) throw new Error(`故事卡不存在：${title}`);
  await el.trigger('click');
}
/** 页脚两个出口：顺序为 后台自动运行 / 发起并进入座舱
 *  （2026-12-09 抽屉审计：关闭只留页头 ✕，「取消」从页脚撤掉） */
function footBtn(w: ReturnType<typeof mount>, which: 'background' | 'cockpit') {
  const btns = w.findAll('.mk-drawer__foot button');
  return btns[which === 'background' ? 0 : 1];
}

describe('发起实验弹窗：故事单选 + 双出口，低频调参折进更多设置', () => {
  it('弹窗形态：标题/页脚双出口，故事 ≤5 时平铺单选', async () => {
    const w = await openLaunch();
    // 2026-12-05 用户走查：故事单选卡 + 运行档说明要竖着读，480px 居中弹窗把
    // 「更多设置」两列挤成错位；改用与「维护」同档的右侧抽屉。
    const panel = document.body.querySelector('.mk-drawer__panel')!;
    expect(panel, '发起实验应为右侧抽屉').toBeTruthy();
    expect(document.body.querySelector('.mk-modal')).toBeNull();
    expect(panel.querySelector('.mk-drawer__title')!.textContent).toContain('发起实验');
    expect(panel.querySelectorAll('.vl-story-option')).toHaveLength(2);
    expect(panel.querySelector('.vl-story-option.is-selected')).toBeNull();

    const foot = document.body.querySelector('.mk-drawer__foot')!;
    expect(foot.textContent).toContain('后台自动运行');
    expect(foot.textContent).toContain('发起并进入座舱');
    // 2026-12-09 抽屉审计：关闭只留页头 ✕，页脚不再有「取消」
    expect(foot.textContent).not.toContain('取消');

    const more = document.body.querySelector('.vl-launch-more')!;
    expect(more.querySelector('summary')!.textContent).toBe('更多设置');
    expect(more.querySelectorAll('.mk-select')).toHaveLength(2);
    w.unmount();
  });

  it('对抗度用与提示词试跑同一套中文词（vlab.FRICTION_OPTIONS）', async () => {
    const w = await openLaunch();
    expect(mkSelectLabels(w as never, '对抗度')).toEqual(EXPECTED_LABELS);
    w.unmount();
  });

  it('故事行「运行此故事」可预填：open(target, storyId) 直接选中该故事', async () => {
    const w = mount(VirtualLearnerLaunch, mountOpts);
    await (w.vm as unknown as { open: (s: unknown, preset?: string) => Promise<void> })
      .open({ id: 'p1', name: '小陈', storyCount: 2 }, 's2');
    await flushPromises();
    const selected = document.body.querySelector('.vl-story-option.is-selected')!;
    expect(selected.textContent).toContain('立体几何');
    w.unmount();
  });
});

describe('发起实验弹窗：两个出口与模式说明', () => {
  it.each(['assisted', 'blackbox'] as const)('%s「后台自动运行」显式请求 final；仅 started 回执报告已开始', async (mode) => {
    const w = await openLaunch();
    await pickStory(w, '函数补差');
    await chooseMkSelect(w, '运行模式', mode);
    await footBtn(w, 'background').trigger('click');
    await flushPromises();
    const api = mode === 'blackbox' ? adminVirtualLearnersApi.startBlackboxVirtualSession : adminVirtualLearnersApi.startVirtualSession;
    expect(api).toHaveBeenCalledWith('p1', { storyId: 's1', frictionBudget: 'normal', autopilot: 'final' });
    expect(toast.success).toHaveBeenCalledWith('已开始运行「函数补差」');
    expect(w.emitted('started')?.[0]?.[0]).toMatchObject({ id: 'sess-1', autopilot: 'started' });
    expect(refreshLiveVirtuals).toHaveBeenCalledTimes(1);
    expect(w.find('.mk-drawer').exists()).toBe(false);
    w.unmount();
  });

  /* 2026-12-04 座舱盲盒修复：此前进座舱档传 autopilot=off，会话建出来没有任何驱动，
     日志空白、主区全黑（吴之遥实证）。进舱即跑，暂停/继续交给座舱操作栏。 */
  it('「发起并进入座舱」也直接开跑（autopilot=final），不再是只建会话', async () => {
    const w = await openLaunch();
    await pickStory(w, '函数补差');
    await footBtn(w, 'cockpit').trigger('click');
    await flushPromises();
    expect(adminVirtualLearnersApi.startBlackboxVirtualSession).toHaveBeenCalledWith('p1', { storyId: 's1', frictionBudget: 'normal', autopilot: 'final' });
    expect(toast.success).toHaveBeenCalledWith('已发起「函数补差」，已开始运行，正在进入座舱');
    expect(w.emitted('started')?.[0]?.[1]).toBe('cockpit');
    w.unmount();
  });

  it.each([
    { autopilot: 'queued', channel: 'success', message: '并发已满，「函数补差」已排队，轮到即自动开跑' },
    { autopilot: 'failed', channel: 'warning', message: '已创建「函数补差」的会话，自动驾驶启动失败' },
    { autopilot: 'off', channel: 'info', message: '已创建「函数补差」的会话，尚未启动' },
    { autopilot: undefined, channel: 'info', message: '已创建「函数补差」的会话，未确认自动驾驶启动' },
    { autopilot: 'unexpected', channel: 'info', message: '已创建「函数补差」的会话，未确认自动驾驶启动' },
  ] as const)('$autopilot 不假报已开始，保留已创建会话供继续/查看', async ({ autopilot, channel, message }) => {
    vi.mocked(adminVirtualLearnersApi.startBlackboxVirtualSession).mockResolvedValueOnce({
      data: { data: { id: 'sess-1', status: 'created', ...(autopilot ? { autopilot } : {}) } },
    } as never);
    const w = await openLaunch();
    await pickStory(w, '函数补差');
    await chooseMkSelect(w, '运行模式', 'blackbox');
    await footBtn(w, 'background').trigger('click');
    await flushPromises();
    expect(toast[channel]).toHaveBeenCalledWith(message);
    expect(toast.success).not.toHaveBeenCalledWith(expect.stringContaining('已开始运行'));
    expect(w.emitted('started')?.[0]?.[0]).toMatchObject({ id: 'sess-1', status: 'created' });
    expect(refreshLiveVirtuals).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('创建请求失败保留启动入口，不发出已创建事件', async () => {
    vi.mocked(adminVirtualLearnersApi.startBlackboxVirtualSession).mockRejectedValueOnce(new Error('请求失败'));
    const w = await openLaunch();
    await pickStory(w, '函数补差');
    await footBtn(w, 'cockpit').trigger('click');
    await flushPromises();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('启动失败'));
    expect(w.emitted('started')).toBeUndefined();
    expect(refreshLiveVirtuals).not.toHaveBeenCalled();
    expect(footBtn(w, 'cockpit').attributes('disabled')).toBeUndefined();
    w.unmount();
  });

  it('默认全流程模式并解释两条运行范围，不暗示启动即评审', async () => {
    const w = await openLaunch();
    // 2026-12-05：说明压成一句，只在展开「更多设置」后可见
    await w.get('.vl-launch-more summary').trigger('click');
    expect(w.get('.vl-launch-mode-hint').text()).toContain('含学习状态与复习');
    // 2026-12-10 起跑走查：评审报告只对全流程（blackbox-api）生成，选档处先说明可用性
    expect(w.get('.vl-launch-mode-hint').text()).toContain('跑完可生成评审报告');
    await chooseMkSelect(w, '运行模式', 'assisted');
    expect(w.get('.vl-launch-mode-hint').text()).toContain('只跑目标 → 路径 → 课堂');
    expect(w.get('.vl-launch-mode-hint').text()).toContain('不生成评审报告');
    w.unmount();
  });
});

describe('用人设模拟试跑：对抗度同一套中文词', () => {
  it('下拉选项 = FRICTION_OPTIONS（不再出现「无摩擦 / 压力测试」）', async () => {
    const w = mount(PersonaTrial, { props: { skillId: 'goal-conversation' } });
    await flushPromises();
    expect(mkSelectLabels(w as never, '学习者对抗度')).toEqual(EXPECTED_LABELS);
    w.unmount();
  });
});
