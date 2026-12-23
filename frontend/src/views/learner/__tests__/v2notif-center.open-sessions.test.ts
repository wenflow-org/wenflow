/**
 * 通知面板的「可继续的课堂」状态口径（2026-12-21 R11 统一）。
 *
 * 旧实现把服务端 activity（活跃度）当状态分「课堂进行中 / 课堂空闲中」两档：
 * paused 近 48h 内被说成进行中、timeout 被说成空闲中，与学习历史、后台教学会话三套词。
 * 现在：状态词只认服务端 status（teachingSessionStatusLabel 同源）；activity/lastActiveAt
 * 只用于副文「最近活跃多久前」；可继续的课堂不再进 busy 计数。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const learning = vi.hoisted(() => ({ getPathsOverview: vi.fn() }));
const aiTeaching = vi.hoisted(() => ({ getActiveSessions: vi.fn() }));
const logs = vi.hoisted(() => ({ getAgentLogs: vi.fn() }));
const push = vi.hoisted(() => vi.fn());

vi.mock('@/utils/api', () => ({ default: api, API_BASE_URL: '/api' }));
vi.mock('@/api/learning', () => ({ learningAPI: learning }));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: aiTeaching }));
vi.mock('@/api/userCustom', () => ({ getAgentLogs: logs.getAgentLogs }));
vi.mock('@/views/admin/live', () => ({ timeAgo: () => '刚刚' }));
vi.mock('./../agent-labels', () => ({ agentLabelOf: () => '智能体' }));
vi.mock('vue-router', () => ({ useRouter: () => ({ push }), useRoute: () => ({ path: '/library' }) }));

import V2NotifCenter from '../V2NotifCenter.vue';

async function mountCenter() {
  const w = mount(V2NotifCenter, { global: { stubs: { 'router-link': true } } });
  await flushPromises();
  await flushPromises();
  return w;
}
/** 铃铛首次打开固定落「通知」；看课堂/任务需用户手动切到「AI 任务」 */
async function openTasks(w: Awaited<ReturnType<typeof mountCenter>>) {
  await w.find('.nc__bell').trigger('click');
  await flushPromises();
  await w.findAll('.nc__tab')[1].trigger('click');
  await flushPromises();
}

const ACTIVE = {
  sessionId: 's_1', subject: '英语', topic: '时态与语态', status: 'active',
  startTime: '2026-11-03T09:05:00.000Z', messageCount: 7,
  lastActiveAt: '2026-11-03T09:40:00.000Z', activity: 'active',
};
const PAUSED = {
  sessionId: 's_paused', subject: '心理学', topic: '五大流派', status: 'paused',
  startTime: '2026-11-03T08:00:00.000Z', messageCount: 3,
  lastActiveAt: '2026-11-03T09:00:00.000Z', activity: 'active',
};
const TIMEOUT = {
  sessionId: 's_timeout', subject: '物理', topic: '受力分析', status: 'timeout',
  startTime: '2026-11-02T08:00:00.000Z', messageCount: 8,
  lastActiveAt: '2026-11-03T01:00:00.000Z', endTime: '2026-11-03T02:00:00.000Z', activity: 'idle',
};

describe('V2NotifCenter 可继续的课堂（状态同源）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.get.mockResolvedValue({ data: { items: [], pagination: { total: 0 }, unread: 0 } });
    api.post.mockResolvedValue({ data: {} });
    learning.getPathsOverview.mockResolvedValue([]);
    logs.getAgentLogs.mockResolvedValue({ data: [] });
    aiTeaching.getActiveSessions.mockResolvedValue([ACTIVE, PAUSED, TIMEOUT]);
  });

  it('同一 status 一个词：active=进行中 / paused=已暂停 / timeout=已超时，不再用 activity 两档', async () => {
    const w = await mountCenter();
    await openTasks(w);

    const text = w.text();
    expect(text).toContain('可继续的课堂');
    expect(text, 'activity 分档词不得再当状态').not.toContain('课堂进行中');
    expect(text, 'activity 分档词不得再当状态').not.toContain('课堂空闲中');
    const badges = w.findAll('.nc__session-status').map((e) => e.text());
    expect(badges).toEqual(['进行中', '已暂停', '已超时']);
    const cards = w.findAll('.nc__task');
    expect(cards.find((c) => c.text().includes('五大流派'))!.text()).toContain('已暂停');
    expect(cards.find((c) => c.text().includes('五大流派'))!.text(), 'paused 近 48h 也不得冒充进行中').not.toContain('进行中');
    expect(cards.find((c) => c.text().includes('受力分析'))!.text()).toContain('已超时');
    expect(cards.find((c) => c.text().includes('受力分析'))!.text(), 'timeout 不得被说成空闲中').not.toContain('空闲');
    expect(cards.find((c) => c.text().includes('时态与语态'))!.text()).toContain('进行中');
  });

  it('副文给起始时刻 / 最近活跃 / 已几轮（来自接口读数，不冒充状态）', async () => {
    const w = await mountCenter();
    await openTasks(w);
    const text = w.text();
    expect(text).toContain('始于');
    expect(text).toContain('最近活跃');
    expect(text).toContain('已 7 轮');
  });

  it('缺 status 的旧接口不猜状态（显示状态未知），仍把课列出来', async () => {
    aiTeaching.getActiveSessions.mockResolvedValue([
      { sessionId: 's_legacy', subject: 'C', topic: '旧数据课', startTime: '2026-11-03T09:00:00.000Z', messageCount: 4, activity: 'active' },
    ]);
    const w = await mountCenter();
    await openTasks(w);
    expect(w.text()).toContain('旧数据课');
    expect(w.text()).toContain('状态未知');
    expect(w.text()).not.toContain('进行中');
  });

  it('课堂不计入 busy：铃铛不亮忙态、角标文案不说「AI 任务进行中」', async () => {
    const w = await mountCenter();
    expect(w.find('.nc__bell--busy').exists(), '只有会话时铃铛不该是忙态').toBe(false);
    expect(w.find('.nc__busy-dot').exists()).toBe(false);
    expect(w.find('.nc__bell').attributes('aria-label') || '').not.toContain('AI 任务进行中');
  });

  it('真的后台任务（路径生成）仍然亮忙态，且一条任务只说两层', async () => {
    learning.getPathsOverview.mockResolvedValue([
      { id: 'lp_1', title: '新路径', generationLifecycle: { phase: 'stage_design', status: 'processing', completedStages: 1, totalStages: 4 } },
    ]);
    const w = await mountCenter();
    await openTasks(w);

    expect(w.text(), '标题要是路径方向名').toContain('新路径');
    expect(w.text(), '副文只描述正在做什么').toContain('正在规划阶段与课时…（1/4）');
    expect(w.text(), '「正在生成学习路径」不得复活').not.toContain('正在生成学习路径');
    expect(w.text(), '「路径生成中」与副文重复，不得复活').not.toContain('路径生成中');
    expect(w.findAll('.nc__section-label').map((e) => e.text())).not.toContain('运行中');
    expect(w.find('.nc__busy-dot').exists()).toBe(true);
  });

  it('既无会话也无任务：首次停在通知空态；手动切 AI 任务才是任务空态', async () => {
    aiTeaching.getActiveSessions.mockResolvedValue([]);
    const w = await mountCenter();
    await w.find('.nc__bell').trigger('click');
    await flushPromises();
    expect(w.findAll('.nc__tab')[0].classes()).toContain('nc__tab--on');
    expect(w.text()).toContain('暂无通知');
    expect(w.text()).not.toContain('暂无 AI 任务');
    await w.findAll('.nc__tab')[1].trigger('click');
    await flushPromises();
    expect(w.text()).toContain('暂无 AI 任务');
  });
});