/**
 * #64 P-39：路径详情页的任务微调入口（插 / 延 / 缩 / 删）。
 *
 * 只允许进行中的路径与未完成、已解锁的任务；已完成任务必须保持冻结（结算口径）。
 * 每次操作走 `learningAPI.applyStructuralEdit`，成功后静默刷新路径详情。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const getPathDetail = vi.hoisted(() => vi.fn());
const applyStructuralEdit = vi.hoisted(() => vi.fn());
const askConfirm = vi.hoisted(() => vi.fn(async () => true));

vi.mock('@/api/learning', () => ({
  learningAPI: {
    getPathDetail,
    getPathGenerationStatus: vi.fn(),
    listPathReplanSnapshots: vi.fn(async () => []),
    applyStructuralEdit,
  },
}));
vi.mock('@/api/aiTeaching', () => ({ aiTeachingAPI: {} }));
vi.mock('@/api/metrics', () => ({ metricsAPI: { getCurrentState: vi.fn(async () => null) } }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/views/admin/useConfirm', () => ({ askConfirm }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: 'lp_test' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock('../V2Nav.vue', () => ({ default: { template: '<nav />' } }));
vi.mock('../V2Footer.vue', () => ({ default: { template: '<footer />' } }));

import V2LearningPathDetail from '../V2LearningPathDetail.vue';

function payload(status = 'active') {
  return {
    id: 'lp_test',
    title: '测试路径',
    name: '测试路径',
    description: '描述',
    status,
    milestones: [
      {
        id: 'm1',
        stageNumber: 1,
        title: '阶段一',
        status: 'active',
        subtasks: [
          { id: 't1', title: '已完成的任务', status: 'completed', estimatedMinutes: 30, order: 0 },
          { id: 't2', title: '待开始的任务', status: 'todo', estimatedMinutes: 40, order: 1 },
        ],
      },
    ],
  };
}

let mounted: ReturnType<typeof mount> | null = null;

async function mountDetail(status = 'active') {
  getPathDetail.mockResolvedValue(payload(status));
  mounted = mount(V2LearningPathDetail, {
    // router 被 mock 掉后 <router-link> 会变成未解析组件并持续打 warning，
    // CI 上会以 EnvironmentTeardownError（console rpc 悬空）把 job 判红。
    // teleport: true（2026-12-03）：调整路径 / 阅读弹层挂到 body（手机端 dock 压遮罩的修复），
    // stub 掉后弹层内容仍留在 wrapper 里，findAll 能照常点到。
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' }, teleport: true } },
  });
  await flushPromises();
  return mounted;
}

/** 2026-11-30：单条任务的删除/插入收进「调整路径 → 逐条微调任务」模式。 */
async function enterStructuralEdit(w: ReturnType<typeof mount>) {
  const adjust = w.findAll('button').find((b) => b.text().includes('调整路径'));
  expect(adjust, '缺「调整路径」入口').toBeTruthy();
  await adjust!.trigger('click');
  const manual = w.findAll('.adjust-mode').find((b) => b.text().includes('逐条微调任务'));
  expect(manual, '调整路径弹窗缺「逐条微调任务」').toBeTruthy();
  await manual!.trigger('click');
  await flushPromises();
}

describe('V2LearningPathDetail 任务微调', () => {
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
  });

  beforeEach(() => {
    getPathDetail.mockReset();
    applyStructuralEdit.mockReset();
    applyStructuralEdit.mockResolvedValue({ op: 'extend_task', pathId: 'lp_test', milestoneId: 'm1', tasks: [] });
    askConfirm.mockClear();
  });

  it('常规学习态没有内联编辑；进入「逐条微调任务」后才给未完成任务出「微调」', async () => {
    const w = await mountDetail();
    const rows = w.findAll('.task');
    expect(rows.length).toBe(2);
    expect(w.findAll('.task__edit').length, '常规态任务行不该长出编辑按钮').toBe(0);

    await enterStructuralEdit(w);
    expect(w.find('.structural-edit-bar').exists()).toBe(true);
    const editRows = w.findAll('.task');
    expect(editRows[0].find('.task__edit').exists()).toBe(false);
    expect(editRows[1].find('.task__edit').exists()).toBe(true);
  });

  it('非进行中的路径不出微调入口（已完成路径冻结）', async () => {
    const w = await mountDetail('completed');
    expect(w.findAll('.task__edit').length).toBe(0);
  });

  it('去时间化：不再提供延长/缩短任务分钟的入口', async () => {
    /* 2026-11-25：单课分钟不再参与用户决策，结构微调只保留插入/删除 */
    const w = await mountDetail();
    await enterStructuralEdit(w);
    await w.findAll('.task__edit')[0].trigger('click');
    expect(w.findAll('.task-edit__step').length).toBe(0);
    expect(w.text()).not.toContain('预计时长');
  });

  it('「完成」退出编辑态：按钮收回、阶段展开状态恢复', async () => {
    const w = await mountDetail();
    const openBefore = w.findAll('.stage--open').length;
    await enterStructuralEdit(w);
    await w.find('.structural-edit-bar__done').trigger('click');
    await flushPromises();
    expect(w.find('.structural-edit-bar').exists()).toBe(false);
    expect(w.findAll('.task__edit').length).toBe(0);
    expect(w.findAll('.stage--open').length).toBe(openBefore);
  });

  it('插入任务带上阶段与插入位置；删除需确认', async () => {
    const w = await mountDetail();
    await enterStructuralEdit(w);
    await w.findAll('.task__edit')[0].trigger('click');
    const input = w.find('.task-edit__input');
    await input.setValue('补一个练习');
    await w.find('.task-edit__submit').trigger('click'); // 插入
    await flushPromises();
    expect(applyStructuralEdit).toHaveBeenCalledWith('lp_test', {
      op: 'insert_task',
      milestoneId: 'm1',
      afterTaskId: 't2',
      title: '补一个练习',
    });

    applyStructuralEdit.mockClear();
    await w.findAll('.task__edit')[0].trigger('click');
    const dangerButton = w.find('.task-edit__danger');
    await dangerButton.trigger('click');
    await flushPromises();
    expect(askConfirm).toHaveBeenCalledTimes(1);
    expect(askConfirm).toHaveBeenCalledWith(expect.objectContaining({
      title: '删除任务',
      message: '删除后，「待开始的任务」会从本阶段永久移除，无法恢复；后面的任务顺序会前移。',
      confirmText: '永久删除',
      danger: true,
    }));
    expect(applyStructuralEdit).toHaveBeenCalledWith('lp_test', { op: 'delete_task', taskId: 't2' });
  });

  /* 2026-12-05 走查：逐条微调横幅承诺「可删除或插入单条任务」，但插入入口只藏在
     「微调」面板里（那条只挂在未锁的 todo 任务上），整页找不到加号；末几节待解锁
     课次又全被锁死，于是「有横幅无入口」。另外编辑态里「开始学习」还亮着，一点就跳出编辑。 */
  it('逐条微调：每个可编辑阶段底部都有常驻「插入」入口', async () => {
    const w = await mountDetail();
    expect(w.find('.stage-insert').exists(), '常规态不该冒出插入行').toBe(false);
    await enterStructuralEdit(w);
    expect(w.findAll('.stage-insert').length, '可编辑阶段底部要各给一条插入行').toBe(1);
    const input = w.find('.stage-insert__input');
    expect(input.attributes('placeholder')).toContain('插入一个新任务');
    await input.setValue('阶段末尾补一条');
    await w.find('.stage-insert__submit').trigger('click');
    await flushPromises();
    expect(applyStructuralEdit).toHaveBeenCalledWith('lp_test', {
      op: 'insert_task',
      milestoneId: 'm1',
      // 插到本阶段末尾 = 插在最后一条任务之后
      afterTaskId: 't2',
      title: '阶段末尾补一条',
    });
  });

  it('逐条微调：锁住阶段不给插入行，改为一句可读说明', async () => {
    getPathDetail.mockResolvedValue({
      ...payload(),
      milestones: [
        payload().milestones[0],
        { id: 'm2', stageNumber: 2, title: '阶段二', status: 'locked', subtasks: [] },
      ],
    });
    mounted = mount(V2LearningPathDetail, {
      global: { stubs: { RouterLink: { template: '<a><slot /></a>' }, teleport: true } },
    });
    await flushPromises();
    await enterStructuralEdit(mounted);
    expect(mounted.findAll('.stage-insert').length, '只该给可编辑的那个阶段').toBe(1);
    expect(mounted.find('.stage-insert__locked').text()).toContain('还没解锁');
  });

  it('逐条微调：编辑态下不给「开始学习」（误触会带着未保存的编辑跳出本页）', async () => {
    const w = await mountDetail();
    expect(w.findAll('.task__cta').length, '常规态当前任务该有入口').toBeGreaterThan(0);
    await enterStructuralEdit(w);
    expect(w.findAll('.task__cta').length, '编辑态仍留着「开始学习」').toBe(0);
    expect(w.find('.task__edit-lock').text()).toBe('微调中');
  });
});
