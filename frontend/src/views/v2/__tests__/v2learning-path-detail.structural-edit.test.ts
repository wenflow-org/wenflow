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
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock('@/views/admin-redesign/useConfirm', () => ({ askConfirm }));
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
    expect(applyStructuralEdit).toHaveBeenCalledWith('lp_test', { op: 'delete_task', taskId: 't2' });
  });
});
