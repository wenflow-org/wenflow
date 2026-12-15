import { fetchPriorLearningRecap } from '../TeachingContextBuilder';
import { readWrapupSummaryFields } from '../teaching-context-recap';

// TeachingContextBuilder 顶层 import 的模块不触发真实 DB（仅实例/函数定义），
// 这里只 mock prisma 用到的模型方法，验证「按路径位置接续前序」的选源优先级。
jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: {
    milestones: { findMany: jest.fn() },
    subtasks: { findMany: jest.fn() },
    teaching_sessions: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    teaching_session_messages: { findMany: jest.fn() },
  },
}));

interface PrismaMock {
  milestones: { findMany: jest.Mock };
  subtasks: { findMany: jest.Mock };
  teaching_sessions: { findMany: jest.Mock; findFirst: jest.Mock };
  teaching_session_messages: { findMany: jest.Mock };
}

const prisma = require('../../../config/database').default as PrismaMock;

function wrapup(summary: string, knowledgeItems: unknown[] = [], actionPlan: string[] = []) {
  return {
    topicSummary: summary,
    knowledgeItems,
    actionPlan,
  };
}

describe('fetchPriorLearningRecap（按路径位置接续前序）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.milestones.findMany.mockReset();
    prisma.subtasks.findMany.mockReset();
    prisma.teaching_sessions.findMany.mockReset();
    prisma.teaching_sessions.findFirst.mockReset();
    prisma.teaching_session_messages.findMany.mockReset();
    prisma.teaching_session_messages.findMany.mockResolvedValue([]);
  });

  const base = {
    userId: 'user-1',
    learningPathId: 'path-1',
    currentMilestoneId: 'ms-2',
    currentTaskId: 'task-b',
    currentStageNumber: 2,
    milestoneTitle: '第二阶段',
  };

  function mockMilestones() {
    prisma.milestones.findMany.mockResolvedValue([
      { id: 'ms-1', stageNumber: 1, title: '第一阶段' },
      { id: 'ms-2', stageNumber: 2, title: '第二阶段' },
      { id: 'ms-3', stageNumber: 3, title: '第三阶段' },
    ]);
  }

  function mockTasksInMilestone(tasks: Array<{ id: string; title: string }>) {
    prisma.subtasks.findMany.mockResolvedValue(tasks);
  }

  it('优先接续同阶段前一任务（same-milestone-prev-task）', async () => {
    mockMilestones();
    mockTasksInMilestone([
      { id: 'task-a', title: '任务A' },
      { id: 'task-b', title: '任务B' },
    ]);
    prisma.teaching_sessions.findMany.mockResolvedValue([]); // 同任务历史为空
    prisma.teaching_sessions.findFirst.mockResolvedValue({
      topic: '任务A',
      wrapup: JSON.stringify(wrapup('任务A总结', [
        { name: '概念X', status: 'learning', progress: 60, evidence: '' },
        { name: '概念Y', status: 'mastered', progress: 100, evidence: '' },
      ], ['继续完成练习'])),
    });

    const { recap } = await fetchPriorLearningRecap(base);
    expect(recap?.relation).toBe('same-milestone-prev-task');
    expect(recap?.sourceTaskTitle).toBe('任务A');
    expect(recap?.unresolvedPoints).toEqual(['概念X']);
    expect(recap?.retrievalCue).toBe('继续完成练习');
    // 同任务历史空 → sameTaskHistory undefined
    expect(recap?.sameTaskHistory).toBeUndefined();
  });

  it('同时回传 recap 源课的 endTime（真实侧时间信号的兜底源）', async () => {
    mockMilestones();
    mockTasksInMilestone([
      { id: 'task-a', title: '任务A' },
      { id: 'task-b', title: '任务B' },
    ]);
    prisma.teaching_sessions.findMany.mockResolvedValue([]); // 同任务历史为空
    const endTime = new Date('2026-09-10T10:00:00Z');
    prisma.teaching_sessions.findFirst.mockResolvedValue({
      topic: '任务A',
      endTime,
      wrapup: JSON.stringify(wrapup('任务A总结')),
    });

    const { recap, lastSourceEndTime } = await fetchPriorLearningRecap(base);
    expect(recap?.relation).toBe('same-milestone-prev-task');
    expect(lastSourceEndTime).toBe(endTime);
  });

  it('同阶段无前一任务时接续上一阶段（prev-milestone）', async () => {
    mockMilestones();
    mockTasksInMilestone([{ id: 'task-b', title: '任务B' }]); // 第一个任务，无前一任务
    prisma.teaching_sessions.findMany.mockResolvedValue([]);
    // 同 milestone 前一任务查询（subtasks findMany 被 tasks mock 消费），
    // 上一阶段的任务列表与最近完成课
    prisma.subtasks.findMany.mockResolvedValue([{ id: 'task-a1', title: '任务A1' }]);
    prisma.teaching_sessions.findFirst.mockResolvedValue({
      topic: '任务A1',
      wrapup: JSON.stringify(wrapup('上一阶段总结', [], [])),
    });

    const { recap } = await fetchPriorLearningRecap(base);
    expect(recap?.relation).toBe('prev-milestone');
    expect(recap?.sourceMilestoneTitle).toBe('第一阶段');
    expect(recap?.sourceStageNumber).toBe(1);
  });

  it('同任务学过多轮时接续同任务历史（same-task），并带 attemptCount', async () => {
    mockMilestones();
    mockTasksInMilestone([{ id: 'task-b', title: '任务B' }]);
    // 同任务历史：2 轮 completed
    prisma.teaching_sessions.findMany.mockResolvedValue([
      {
        topic: '任务B',
        status: 'completed',
        endTime: new Date('2026-09-01T10:00:00Z'),
        wrapup: JSON.stringify(wrapup('上次学到这里', [
          { name: '难点Z', status: 'learning', progress: 40, evidence: '' },
        ], ['下次先复习难点Z'])),
      },
      {
        topic: '任务B',
        status: 'completed',
        endTime: new Date('2026-08-30T10:00:00Z'),
        wrapup: JSON.stringify(wrapup('更早一次')),
      },
    ]);
    // 前一任务查询无结果（同阶段第一个任务 / 无完成课）→ 落到同任务
    prisma.subtasks.findMany.mockResolvedValue([{ id: 'task-b', title: '任务B' }]);
    prisma.teaching_sessions.findFirst.mockResolvedValue(null);

    const { recap, sameTaskSessions } = await fetchPriorLearningRecap(base);
    expect(sameTaskSessions).toBe(2);
    expect(recap?.relation).toBe('same-task');
    expect(recap?.sameTaskHistory?.attemptCount).toBe(2);
    expect(recap?.sameTaskHistory?.lastUnresolvedPoints).toEqual(['难点Z']);
  });

  it('上次没走完（paused，无 wrapup）→ 不再生成 same-task 回顾（半途重开当新课）', async () => {
    mockMilestones();
    mockTasksInMilestone([{ id: 'task-b', title: '任务B' }]);
    // 第一次 findMany（completed+wrapup）：0；第二次（attempts 计数）：1 条 paused
    prisma.teaching_sessions.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        { id: 's-paused', status: 'paused', endTime: null, createdAt: new Date('2026-11-11T15:48:28Z') },
      ]);
    prisma.subtasks.findMany.mockResolvedValue([{ id: 'task-b', title: '任务B' }]);
    prisma.teaching_sessions.findFirst.mockResolvedValue(null);
    // 学生在暂停前确实发过两轮言（侧表权威）——但没学完就不产出回顾
    prisma.teaching_session_messages.findMany.mockResolvedValue([
      { sessionId: 's-paused', payload: JSON.stringify({ role: 'user', content: '第一问' }) },
      { sessionId: 's-paused', payload: JSON.stringify({ role: 'user', content: '第二问' }) },
      { sessionId: 's-paused', payload: JSON.stringify({ role: 'assistant', content: '讲解' }) },
    ]);

    const { recap, sameTaskSessions } = await fetchPriorLearningRecap(base);
    // 计数仍保留（有效学习次数），但不给开场提供「你之前开过、没走完」的回顾
    expect(sameTaskSessions).toBe(1);
    expect(recap).toBeNull();
  });

  it('0–1 轮的空开/浅试探（含点重新开始）不计次，也不产出 same-task 上下文', async () => {
    mockMilestones();
    mockTasksInMilestone([{ id: 'task-b', title: '任务B' }]);
    prisma.teaching_sessions.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        { id: 's-empty', status: 'timeout', endTime: null, createdAt: new Date('2026-11-11T15:00:00Z') },
        { id: 's-shallow', status: 'paused', endTime: null, createdAt: new Date('2026-11-10T15:00:00Z') },
      ]);
    prisma.subtasks.findMany.mockResolvedValue([{ id: 'task-b', title: '任务B' }]);
    prisma.teaching_sessions.findFirst.mockResolvedValue(null);
    // s-empty 一句话没说；s-shallow 只有一轮试探
    prisma.teaching_session_messages.findMany.mockResolvedValue([
      { sessionId: 's-shallow', payload: JSON.stringify({ role: 'user', content: '开始吧' }) },
      { sessionId: 's-shallow', payload: JSON.stringify({ role: 'assistant', content: '开场' }) },
    ]);

    const { recap, sameTaskSessions } = await fetchPriorLearningRecap(base);
    expect(sameTaskSessions).toBe(0);
    expect(recap).toBeNull();
  });

  it('无任何前序时回退最近任意完成课（last-\u0061ny），且仅限当前活跃任务 ID', async () => {
    mockMilestones();
    prisma.teaching_sessions.findMany.mockReset().mockResolvedValue([]);
    prisma.subtasks.findMany.mockReset()
      .mockResolvedValueOnce([{ id: 'task-b', title: '任务B' }]) // 1. tasksInMilestone（当前阶段首位任务）
      .mockResolvedValueOnce([{ id: 'task-a1', title: '上一阶段任务' }]) // 2. prevMsRecentTaskIds
      .mockResolvedValueOnce([{ id: 'task-other', title: '其它阶段任务' }]); // 3. activePathTasks（最近完成课兜底活跃任务）
    prisma.teaching_sessions.findFirst.mockReset()
      .mockResolvedValueOnce(null)  // 上一阶段无完成课
      .mockResolvedValueOnce({      // 最近完成课兜底
        topic: '早前课程',
        wrapup: JSON.stringify(wrapup('很久以前的课')),
      });

    const { recap } = await fetchPriorLearningRecap(base);
    expect(recap?.relation).toBe('last-\u0061ny');
    expect(prisma.teaching_sessions.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        taskId: { in: ['task-other'] },
      }),
    }));
  });

  it('整条重排后当前路径只有当前任务时，last-\u0061ny 不捞旧路径废弃任务的完成记录', async () => {
    mockMilestones();
    prisma.teaching_sessions.findMany.mockReset().mockResolvedValue([]);
    prisma.subtasks.findMany.mockReset()
      .mockResolvedValueOnce([{ id: 'task-b', title: '任务B' }]) // 1. tasksInMilestone
      .mockResolvedValueOnce([{ id: 'task-a1', title: '上一阶段任务' }]) // 2. prevMsRecentTaskIds
      .mockResolvedValueOnce([{ id: 'task-b', title: '任务B' }]); // 3. activePathTasks 仅含当前任务
    prisma.teaching_sessions.findFirst.mockReset().mockResolvedValue(null);

    const { recap } = await fetchPriorLearningRecap(base);
    expect(recap).toBeNull();
    // 只有 prev-milestone 查过一次 findFirst；最近完成课兜底因 activeOtherTaskIds 为空不再查询
    expect(prisma.teaching_sessions.findFirst).toHaveBeenCalledTimes(1);
  });

  it('完全无历史时返回 null', async () => {
    mockMilestones();
    mockTasksInMilestone([{ id: 'task-b', title: '任务B' }]);
    prisma.teaching_sessions.findMany.mockResolvedValue([]);
    prisma.subtasks.findMany.mockResolvedValue([]);
    prisma.teaching_sessions.findFirst.mockResolvedValue(null);

    const { recap, lastSourceEndTime } = await fetchPriorLearningRecap(base);
    expect(recap).toBeNull();
    expect(lastSourceEndTime).toBeNull();
  });
});

// P1-8（2026-10-06 审计）：teaching-wrapup 真实产物把三样嵌在 wrapup.summary.* 下，
// 顶层恒无（129/129 recap 全空）。以下锁定「嵌套优先、顶层兜底」两态都读得到。
describe('fetchPriorLearningRecap（复盘要点双形读取 · P1-8）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    prisma.milestones.findMany.mockReset();
    prisma.subtasks.findMany.mockReset();
    prisma.teaching_sessions.findMany.mockReset();
    prisma.teaching_sessions.findFirst.mockReset();
    prisma.teaching_session_messages.findMany.mockReset();
    prisma.teaching_session_messages.findMany.mockResolvedValue([]);
  });

  const base = {
    userId: 'user-1',
    learningPathId: 'path-1',
    currentMilestoneId: 'ms-2',
    currentTaskId: 'task-b',
    currentStageNumber: 2,
    milestoneTitle: '第二阶段',
  };

  function mockMilestones() {
    prisma.milestones.findMany.mockResolvedValue([
      { id: 'ms-1', stageNumber: 1, title: '第一阶段' },
      { id: 'ms-2', stageNumber: 2, title: '第二阶段' },
    ]);
  }

  /** DB 实存形态：三样都在 wrapup.summary.* 下，顶层没有 */
  function nestedWrapup(summary: string, knowledgeItems: unknown[] = [], actionPlan: string[] = []) {
    return {
      status: 'complete',
      sources: {},
      summary: { topicSummary: summary, knowledgeItems, actionPlan },
      evaluation: {},
    };
  }

  it('嵌套形态（DB 实存）：summary.* 的 topicSummary/unresolvedPoints/retrievalCue 被读出', async () => {
    mockMilestones();
    prisma.subtasks.findMany.mockResolvedValue([
      { id: 'task-a', title: '任务A' },
      { id: 'task-b', title: '任务B' },
    ]);
    prisma.teaching_sessions.findMany.mockResolvedValue([]); // 同任务历史为空
    prisma.teaching_sessions.findFirst.mockResolvedValue({
      topic: '任务A',
      wrapup: JSON.stringify(nestedWrapup('任务A总结', [
        { name: '概念X', status: 'learning', progress: 60, evidence: '' },
        { name: '概念Y', status: 'mastered', progress: 100, evidence: '' },
      ], ['继续完成练习'])),
    });

    const { recap } = await fetchPriorLearningRecap(base);
    expect(recap?.topicSummary).toBe('任务A总结');
    expect(recap?.unresolvedPoints).toEqual(['概念X']);
    expect(recap?.retrievalCue).toBe('继续完成练习');
  });

  it('顶层形态（历史产物）：行为与改造前一致', async () => {
    mockMilestones();
    prisma.subtasks.findMany.mockResolvedValue([
      { id: 'task-a', title: '任务A' },
      { id: 'task-b', title: '任务B' },
    ]);
    prisma.teaching_sessions.findMany.mockResolvedValue([]);
    prisma.teaching_sessions.findFirst.mockResolvedValue({
      topic: '任务A',
      wrapup: JSON.stringify({ topicSummary: '顶层总结', knowledgeItems: [{ name: '概念Z', status: 'learning' }], actionPlan: ['顶层动作'] }),
    });

    const { recap } = await fetchPriorLearningRecap(base);
    expect(recap?.topicSummary).toBe('顶层总结');
    expect(recap?.unresolvedPoints).toEqual(['概念Z']);
    expect(recap?.retrievalCue).toBe('顶层动作');
  });

  it('同任务重学（same-task）：嵌套形态下 sameTaskHistory.lastSummary/lastActionPlan 也被读出', async () => {
    mockMilestones();
    prisma.subtasks.findMany.mockResolvedValue([{ id: 'task-b', title: '任务B' }]);
    prisma.teaching_sessions.findMany.mockResolvedValue([
      {
        topic: '任务B',
        status: 'completed',
        endTime: new Date('2026-09-01T10:00:00Z'),
        wrapup: JSON.stringify(nestedWrapup('上次学到这里', [
          { name: '难点Z', status: 'learning', progress: 40, evidence: '' },
        ], ['下次先复习难点Z'])),
      },
    ]);
    prisma.teaching_sessions.findFirst.mockResolvedValue(null);

    const { recap } = await fetchPriorLearningRecap(base);
    expect(recap?.relation).toBe('same-task');
    expect(recap?.sameTaskHistory?.lastSummary).toBe('上次学到这里');
    expect(recap?.sameTaskHistory?.lastUnresolvedPoints).toEqual(['难点Z']);
    expect(recap?.sameTaskHistory?.lastActionPlan).toEqual(['下次先复习难点Z']);
  });

  it('模型失败留下的兜底摘要不当作上一课复盘（恢复卡不再开屏报警）', () => {
    // buildEndWrapupFallback 的固定文案：它是故障说明，不是「上次学了什么」
    const fields = readWrapupSummaryFields({
      topicSummary: '本次学习记录生成遇到问题，为你保留了基础总结。',
      knowledgeItems: [{ name: '难点Z', status: 'learning' }],
      actionPlan: ['重新完成一次完整的学习'],
    });
    expect(fields.topicSummary).toBeNull();
    // 知识点状态仍可用于「上次待巩固」，不连坐
    expect(fields.unresolvedPoints).toEqual(['难点Z']);
  });
});
