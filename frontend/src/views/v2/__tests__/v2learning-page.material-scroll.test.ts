/**
 * P1-1 旧资料长文本墙（2026-12-01）：
 * 开场材料可能是整章教材正文。此前两处都直接铺 <pre>：
 * - 气泡里展开后无限拉长；
 * - 左栏「本课材料」同样没有高度上限。
 * 现统一为限高滚动容器（可聚焦、可键盘滚动），并保留全文与阅读提示。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  requestGet: vi.fn(),
  startSession: vi.fn(),
  getSessionDetail: vi.fn(),
  getLatestTaskEvaluation: vi.fn(),
  streamSendMessage: vi.fn(),
}));

vi.mock('@/utils/api', () => ({
  default: { get: api.requestGet, post: vi.fn() },
  API_BASE_URL: '/api',
}));
vi.mock('@/api/aiTeaching', () => ({
  createTeachingIdempotencyKey: (scope: string) => `${scope}:test-key`,
  aiTeachingAPI: {
    startSession: api.startSession,
    startReviewSession: vi.fn(),
    getSessionDetail: api.getSessionDetail,
    getLatestTaskEvaluation: api.getLatestTaskEvaluation,
    streamSendMessage: api.streamSendMessage,
    sendMessage: vi.fn(),
    streamContinueSession: vi.fn(),
    streamSubmitCheckpoint: vi.fn(),
    submitCheckpoint: vi.fn(),
    finalizeSessionReliably: vi.fn(),
    pauseSession: vi.fn().mockResolvedValue(1),
    resumeSession: vi.fn(),
    resetSession: vi.fn(),
    streamSendPeerMessage: vi.fn(),
    sendPeerMessage: vi.fn(),
  },
}));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 'task_2' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import V2LearningPage from '../V2LearningPage.vue';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../V2LearningPage.vue'), 'utf8');

const LONG_MATERIAL = Array.from({ length: 12 }, (_, i) =>
  `第 ${i + 1} 条 这一条是用于验证长材料阅读形态的正文，包含足够多的文字以超过三百二十字的折叠阈值。`
).join('\n\n');

describe('课堂旧资料正文：限高滚动而非文字墙', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.requestGet.mockResolvedValue({
      title: '读懂长材料',
      pathTitle: '长材料阅读',
      learningPathId: 'lp_1',
      milestones: { subtasks: [{ id: 'task_2', order: 1 }] },
    });
    api.getLatestTaskEvaluation.mockResolvedValue({});
    api.startSession.mockResolvedValue({
      sessionId: 's_material',
      revision: 1,
      mode: 'new',
      opening: {
        message: '先看这份材料。',
        material: { title: '第一章 长材料', text: LONG_MATERIAL },
        quickReplies: [{ text: '先讲这一条' }],
      },
      knowledgePoints: [],
    });
  });

  it('左栏材料用可聚焦的限高滚动容器，全文仍保留', async () => {
    const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } } });
    await flushPromises();
    await flushPromises();

    const scroll = w.find('.boardrail__material-scroll');
    expect(scroll.exists()).toBe(true);
    expect(scroll.attributes('role')).toBe('region');
    expect(scroll.attributes('tabindex')).toBe('0');
    expect(scroll.attributes('aria-label')).toContain('可滚动阅读');
    expect(scroll.find('.boardrail__material-body').text()).toBe(LONG_MATERIAL);
    // 可见提示位已由 develop 的 boardPhaseHint 承担（仅阶段协议生效时出现）；
    // 长材料本身的「可滚动」语义由 region + aria-label 表达。
    w.unmount();
  });

  it('气泡内长材料默认折叠；展开后进入限高滚动容器并给提示', async () => {
    const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } } });
    await flushPromises();
    await flushPromises();

    expect(w.find('.msg__material').exists()).toBe(false);
    await w.find('.msg__material-toggle').trigger('click');

    const scroll = w.find('.msg__material-scroll');
    expect(scroll.exists()).toBe(true);
    expect(scroll.attributes('role')).toBe('region');
    expect(scroll.attributes('tabindex')).toBe('0');
    expect(scroll.find('.msg__material-body').text()).toBe(LONG_MATERIAL);
    expect(w.find('.msg__material-scrollhint').text()).toContain('可在框内滚动阅读');
    w.unmount();
  });

  it('两处正文容器都内部滚动，不再无限铺开', () => {
    const chatRule = source.match(/\.msg__material-scroll \{[^}]+\}/)?.[0] ?? '';
    expect(chatRule, '聊天气泡里的材料卡仍会无限铺开').toContain('max-height: min(42vh, 360px)');
    expect(chatRule).toContain('overflow-y: auto');

    /* 左栏材料区（2026-12-05 课堂走查）：不再写死 max-height —— 它会和板书区的硬上限
       在矮视口上互相打架，把板书标题横着切掉半截（外层先截一刀、内层再截一刀）。
       改由左栏 flex 统一分配高度，滚动仍发生在这块内部。 */
    const railRule = source.match(/\.boardrail__material-scroll \{[^}]+\}/)?.[0] ?? '';
    expect(railRule, '左栏材料区又写回了硬上限').not.toContain('max-height');
    expect(railRule, '左栏材料区不再内部滚动，会撑爆左栏').toContain('overflow-y: auto');
    expect(railRule, '缺 flex 分配，会和板书区抢高度').toContain('flex: 1 1 auto');
  });
});
