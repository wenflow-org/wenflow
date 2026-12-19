/**
 * 学习路径详情 · 2026-12-17 展开 / 折叠态重设计：
 * - 课程安排工具条「全部展开 / 全部收起」与单张阶段头共用 openStages；
 * - 阶段头 aria-expanded / aria-controls、箭头 open 态与 hover/focus 钩子；
 * - 本课目标 toggle 的 open 类与箭头旋转、收起后文案复位。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { pathDetailBundle } from '../../../test-utils/pathDetailBundle';

const getPathDetail = vi.hoisted(() => vi.fn());

vi.mock('@/api/learning', () => ({
  learningAPI: {
    getPathDetail,
    getPathGenerationStatus: vi.fn(),
    listPathReplanSnapshots: vi.fn(async () => []),
  },
}));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: {} }));
vi.mock('@/api/metrics', () => ({ metricsAPI: { getCurrentState: vi.fn(async () => null) } }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'lp_test' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav class="stub-nav" />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer class="stub-footer" />' } }));

import V2LearningPathDetail from '../V2LearningPathDetail.vue';

function payload() {
  return {
    id: 'lp_test', title: '阶段展开测试', name: '阶段展开测试',
    summary: '一份用来测试阶段展开 / 折叠的路径。', description: '测试描述',
    firstDeliverable: '能独立排出一份不炸班的班表',
    sceneSummary: { title: '为什么排班总前松后紧', problemBackground: '周末高峰靠拍脑袋。', timeBudget: '每天 1 小时' },
    milestones: [
      { id: 'm1', stageNumber: 1, title: '阶段一 · 既有做法', description: '阶段一说明', status: 'completed', subtasks: [{ id: 't1', title: '任务一', description: '任务一说明', status: 'completed' }] },
      { id: 'm2', stageNumber: 2, title: '阶段二 · 识别峰值', description: '阶段二说明', status: 'in_progress', subtasks: [{ id: 't2', title: '任务二', description: '任务二说明', status: 'in_progress' }, { id: 't3', title: '任务三', description: '任务三说明', status: 'pending' }] },
      { id: 'm3', stageNumber: 3, title: '阶段三 · 排出班表', description: '阶段三说明', status: 'locked', subtasks: [{ id: 't4', title: '任务四', description: '任务四说明', status: 'pending' }] },
    ],
  };
}

let mounted: ReturnType<typeof mount> | null = null;

/** C-04 回归夹具：复刻旧路径的锁定分布——阶段 2 有 3 节锁定课，阶段 3/4 只有空课表。 */
function lockedPayload() {
  return {
    ...payload(),
    id: 'lp_locked', title: '锁定态文案测试', name: '锁定态文案测试',
    milestones: [
      { id: 'm1', stageNumber: 1, title: '阶段一 · 已开始', description: '阶段一说明', status: 'active', subtasks: [
        { id: 't1', title: '任务一', description: '任务一说明', status: 'completed' },
        { id: 't2', title: '任务二', description: '任务二说明', status: 'in_progress' },
        { id: 't3', title: '任务三', description: '任务三说明', status: 'todo' },
      ] },
      { id: 'm2', stageNumber: 2, title: '阶段二 · 待解锁', description: '阶段二说明', status: 'locked', subtasks: [
        { id: 't4', title: '任务四', description: '任务四说明', status: 'todo' },
        { id: 't5', title: '任务五', description: '任务五说明', status: 'todo' },
      ] },
      { id: 'm3', stageNumber: 3, title: '阶段三 · 待生成', description: '阶段三说明', status: 'locked', subtasks: [] },
      { id: 'm4', stageNumber: 4, title: '阶段四 · 待生成', description: '阶段四说明', status: 'locked', subtasks: [] },
    ],
  };
}

async function mountDetail() {
  getPathDetail.mockResolvedValue(payload());
  mounted = mount(V2LearningPathDetail, { global: { stubs: { 'router-link': true, teleport: true } } });
  await flushPromises();
  return mounted;
}

describe('路径详情 · 展开 / 折叠态（2026-12-17）', () => {
  beforeEach(() => { getPathDetail.mockReset(); });
  afterEach(() => { mounted?.unmount(); mounted = null; });

  it('工具条「全部展开 / 全部收起」通过同一份 openStages 控制所有阶段', async () => {
    const w = await mountDetail();
    // 默认：已完成上一阶段 + 当前阶段展开（0、1），待解锁阶段折叠
    expect(w.findAll('.stage__head').map((h) => h.attributes('aria-expanded'))).toEqual(['true', 'true', 'false']);
    const toggle = w.find('.stages__toggle-all');
    expect(toggle.exists()).toBe(true);
    expect(toggle.text()).toContain('全部展开');
    await toggle.trigger('click');
    expect(w.findAll('.stage__head').map((h) => h.attributes('aria-expanded'))).toEqual(['true', 'true', 'true']);
    expect(w.find('.stages__toggle-all').text()).toContain('全部收起');
    expect(w.findAll('.stage--open').length).toBe(3);
    await w.find('.stages__toggle-all').trigger('click');
    expect(w.findAll('.stage__head').map((h) => h.attributes('aria-expanded'))).toEqual(['false', 'false', 'false']);
    expect(w.find('.stages__toggle-all').text()).toContain('全部展开');
    // 单张阶段头仍可独立展开，且不会把全部展开文案误判成已全开
    await w.findAll('.stage__head')[0].trigger('click');
    expect(w.findAll('.stage__head').map((h) => h.attributes('aria-expanded'))).toEqual(['true', 'false', 'false']);
    expect(w.find('.stages__toggle-all').text()).toContain('全部展开');
  });

  it('阶段头可访问性：aria-controls 指向对应 body，箭头盒随 open 态切换', async () => {
    const w = await mountDetail();
    const heads = w.findAll('.stage__head');
    expect(heads[0].attributes('aria-controls')).toBe('stage-body-0');
    expect(w.find('#stage-body-0').exists()).toBe(true);
    expect(w.find('#stage-body-2').exists()).toBe(true);
    expect(w.findAll('.stage__chev svg').length).toBe(3);
    expect(w.findAll('.stage__chev--open').length).toBe(2);
    await w.find('.stages__toggle-all').trigger('click');
    expect(w.findAll('.stage__chev--open').length).toBe(3);
  });

  /* 2026-12-18 C-04：锁定态原先三层复读（阶段体「课表待解锁/学完上一阶段后自动生成」、
     逐任务「完成上一阶段后开放」、进度「待解锁」）。现在每个锁定阶段只留一层阶段级提示，
     锁定任务行只留锁图标，原因文字以 visually-hidden 保留给读屏器。 */
  it('C-04 锁定态：阶段级只留一层提示，锁定任务行只留锁图标 + 读屏原因', async () => {
    getPathDetail.mockResolvedValue(lockedPayload());
    mounted = mount(V2LearningPathDetail, { global: { stubs: { 'router-link': true, teleport: true } } });
    await flushPromises();
    const w = mounted;
    await w.find('.stages__toggle-all').trigger('click');

    // 有课表但整阶段锁定的阶段 2：解锁条件只出现一次，且位于阶段级提示
    expect(w.findAll('.stage__lock-hint')).toHaveLength(1);
    expect(w.find('#stage-1 .stage__lock-hint').text()).toBe('完成上一阶段后开放');
    expect(w.find('#stage-0 .stage__lock-hint').exists()).toBe(false);

    // 无课表的未来阶段：进度不再写可见「待解锁」，只用锁图标 + 读屏文字
    for (const si of [2, 3]) {
      const prog = w.find(`#stage-${si} .stage__prog`);
      expect(prog.find('.stage__prog-lock').exists()).toBe(true);
      expect(prog.find('.visually-hidden').text()).toBe('待解锁');
      expect(prog.text().replace('待解锁', '').trim()).toBe('');
    }
    // 有课表的阶段仍显示进度数字
    expect(w.find('#stage-0 .stage__prog').text()).toBe('1 / 3');
    expect(w.find('#stage-1 .stage__prog').text()).toBe('0 / 2');

    // 未来阶段 pending 只剩一行解锁条件；「课表待解锁」不再出现
    expect(w.findAll('.stage__pending-copy').map((e) => e.text())).toEqual([
      '学完上一阶段后自动生成',
      '学完上一阶段后自动生成',
    ]);
    expect(w.text()).not.toContain('课表待解锁');

    // 逐任务原因不再可见，但文字仍以 visually-hidden 保留，读屏器照样能读到
    const lockLabels = w.findAll('.task__lock-label');
    expect(lockLabels).toHaveLength(3);
    expect(lockLabels.every((e) => e.classes().includes('visually-hidden'))).toBe(true);
    expect(w.findAll('.task__lock-label:not(.visually-hidden)')).toHaveLength(0);
    expect(lockLabels.map((e) => e.text())).toEqual([
      '完成当前课次后开放',
      '完成上一阶段后开放',
      '完成上一阶段后开放',
    ]);
    // 锁图标仍在：阶段 2 的 2 节锁定课仍以锁图标表达不可点
    expect(w.findAll('#stage-1 .task--locked .task__icon svg')).toHaveLength(2);
  });

  it('「查看本课目标」展开态带 --open 类与箭头，收起后复位', async () => {
    const w = await mountDetail();
    const firstToggle = w.find('.task__goal-toggle');
    expect(firstToggle.exists()).toBe(true);
    expect(firstToggle.text()).toContain('查看本课目标');
    expect(firstToggle.classes()).not.toContain('task__goal-toggle--open');
    expect(firstToggle.find('.task__goal-chev').exists()).toBe(true);
    await firstToggle.trigger('click');
    const opened = w.find('.task__goal-toggle');
    expect(opened.classes()).toContain('task__goal-toggle--open');
    expect(opened.text()).toContain('收起本课目标');
    expect(opened.attributes('aria-expanded')).toBe('true');
    await opened.trigger('click');
    const closed = w.find('.task__goal-toggle');
    expect(closed.classes()).not.toContain('task__goal-toggle--open');
    expect(closed.text()).toContain('查看本课目标');
    expect(closed.attributes('aria-expanded')).toBe('false');
  });

  it('路径说明弹层：学习资料可展开目录，调整记录带来源链接；真实内容优先、无空态占位', async () => {
    getPathDetail.mockResolvedValue({
      ...payload(),
      createdAt: '2026-12-01T08:00:00.000Z',
      updatedAt: '2026-12-02T09:30:00.000Z',
      materials: [{
        materialId: 'mat_1', title: '大模型原理讲义', chapterHeadings: ['下一 token 预测目标', '涌现与幻觉的机制'],
      }],
      replanLineage: { sourcePathId: 'lp_prev', replanMode: 'overwrite', triggerSource: 'ai-teaching', reason: '第二阶段太难，先补基础再推进' },
    });
    mounted = mount(V2LearningPathDetail, { global: { stubs: { 'router-link': true, teleport: true } } });
    await flushPromises();
    const w = mounted;
    await w.find('.hero__deliverable-more').trigger('click');
    const modal = w.find('.detail-note');
    expect(modal.text()).not.toContain('设计依据、学习资料与调整历史');
    expect(modal.text()).not.toContain('还没有调整过');
    expect(modal.findAll('.detail-note__label').map((n) => n.text())).toContain('学习资料');
    expect(modal.findAll('.detail-note__label').map((n) => n.text())).toContain('调整记录');
    expect(modal.text()).toContain('大模型原理讲义');
    expect(modal.text()).toContain('2 个章节');
    const chaptersBtn = modal.find('.detail-note__more');
    expect(chaptersBtn.exists()).toBe(true);
    expect(chaptersBtn.attributes('aria-expanded')).toBe('false');
    expect(chaptersBtn.text()).toContain('查看目录');
    expect(modal.text()).not.toContain('涌现与幻觉的机制');
    await chaptersBtn.trigger('click');
    expect(w.find('.detail-note__more').attributes('aria-expanded')).toBe('true');
    expect(w.find('.detail-note__more').text()).toContain('收起目录');
    expect(w.find('.detail-note__chapters').text()).toContain('涌现与幻觉的机制');
    await w.find('.detail-note__more').trigger('click');
    expect(w.find('.detail-note__chapters').exists()).toBe(false);
    const history = w.findAll('.detail-note__section').find((x) => x.text().includes('调整记录'))!;
    expect(history.text()).toContain('整条路径重新生成');
    expect(history.text()).toContain('根据课堂表现调整');
    expect(history.text()).toContain('第二阶段太难');
    expect(history.find('.lineage-link').attributes('to')).toBe('/learning-path/lp_prev');
  });

  it('展开 / 折叠态有 hover、focus、open 视觉规则（非仅箭头翻转）', () => {
    const css = pathDetailBundle.styles;
    for (const sel of ['.detail .stages__toggle-all', '.detail .stage__head:hover', '.detail .stage--open .stage__head', '.detail .stage__head:focus-visible', '.detail .stage--open .stage__chev', '.detail .task__goal-toggle--open']) {
      expect(css, `缺样式 ${sel}`).toContain(sel);
    }
  });
});
