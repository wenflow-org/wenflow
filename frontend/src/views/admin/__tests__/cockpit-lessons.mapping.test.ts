// @vitest-environment node
/**
 * 同课多会话的课堂映射分级（cockpitLessons.buildLearnLessons）。
 *
 * 回归来源（2026-10-12 总结页走查）：真实路径一节课留下 10 条教学会话（9 discarded +
 * 1 timeout），旧实现 last-write-wins 把课映射到无总结的废弃会话——总结页展开只见
 * 「该课暂无可显示的总结」。分级取优：completed（全量总结）> timeout / finalization_failed
 * （课堂发生过，常有 summary-only 降级总结）> 其余；同分保持先到（后端历史新→旧，先到=最新）。
 */
import { describe, expect, it } from 'vitest';
import { buildLearnLessons, lessonStateLabel, lessonSummaryAvailable, type TeachHistoryItem } from '../cockpitLessons';
import type { PathMilestoneView } from '../cockpitPathViews';

const milestones: PathMilestoneView[] = [
  {
    stageNumber: 1,
    title: 'M1',
    description: '',
    estimatedHours: null,
    tasks: [{ id: 'task_1', title: '第1课', completed: true, current: false }]
  }
];

const CURRENT = { currentTaskId: '', currentTeachingId: '', runtimeStatus: '' };

function lessons(history: TeachHistoryItem[]) {
  return buildLearnLessons(milestones, history, CURRENT);
}

describe('buildLearnLessons：同课多会话的课堂映射分级', () => {
  it('discarded 重试在前也不遮蔽 completed 会话', () => {
    const result = lessons([
      { id: 'ts_disc_1', taskId: 'task_1', taskTitle: '', status: 'discarded' },
      { id: 'ts_disc_2', taskId: 'task_1', taskTitle: '', status: 'discarded' },
      { id: 'ts_done', taskId: 'task_1', taskTitle: '', status: 'completed' }
    ]);
    expect(result[0].teachingSessionId).toBe('ts_done');
  });

  it('无 completed 时 timeout（summary-only 降级总结常挂在它身上）优先于 discarded', () => {
    const result = lessons([
      { id: 'ts_disc', taskId: 'task_1', taskTitle: '', status: 'discarded' },
      { id: 'ts_tmo', taskId: 'task_1', taskTitle: '', status: 'timeout' },
      { id: 'ts_disc_2', taskId: 'task_1', taskTitle: '', status: 'discarded' }
    ]);
    expect(result[0].teachingSessionId).toBe('ts_tmo');
  });

  it('全为 discarded 时取最新一条（历史新→旧，先到=最新）', () => {
    const result = lessons([
      { id: 'ts_disc_new', taskId: 'task_1', taskTitle: '', status: 'discarded' },
      { id: 'ts_disc_old', taskId: 'task_1', taskTitle: '', status: 'discarded' }
    ]);
    expect(result[0].teachingSessionId).toBe('ts_disc_new');
  });

  it('hasSummary 随所选会话终态：completed / timeout / finalization_failed 算有总结', () => {
    expect(lessons([{ id: 'ts_done', taskId: 'task_1', taskTitle: '', status: 'completed' }])[0].hasSummary).toBe(true);
    expect(lessons([{ id: 'ts_tmo', taskId: 'task_1', taskTitle: '', status: 'timeout' }])[0].hasSummary).toBe(true);
    expect(
      lessons([{ id: 'ts_fail', taskId: 'task_1', taskTitle: '', status: 'finalization_failed' }])[0].hasSummary
    ).toBe(true);
  });

  it('hasSummary：只有 discarded（中断重试）的课不算已生成总结', () => {
    const result = lessons([{ id: 'ts_disc', taskId: 'task_1', taskTitle: '', status: 'discarded' }]);
    expect(result[0].teachingSessionId).toBe('ts_disc');
    expect(result[0].hasSummary).toBe(false);
  });
});

/* 2026-11-02 P1-4：当前课的状态原先只把 error / next_task_start_failed 判成 failed，
   timeout、finalization_failed、discarded、superseded 这些结课终态全落进 else 写成 active——
   已超时终局的课在 Learn 树里标「进行中」，与课头/总结页的「超时」同屏打架。 */
describe('buildLearnLessons：当前课的结课终态判定', () => {
  const currentMilestones: PathMilestoneView[] = [
    {
      stageNumber: 1,
      title: 'M1',
      description: '',
      estimatedHours: null,
      tasks: [{ id: 'task_1', title: '第1课', completed: false, current: true }]
    }
  ];

  function currentLesson(runtimeStatus: string) {
    return buildLearnLessons(
      currentMilestones,
      [{ id: 'ts_1', taskId: 'task_1', taskTitle: '', status: runtimeStatus }],
      { currentTaskId: 'task_1', currentTeachingId: 'ts_1', runtimeStatus }
    )[0];
  }

  it.each(['timeout', 'finalization_failed', 'discarded', 'superseded', 'failed', 'error', 'next_task_start_failed'])(
    '结课终态 %s → failed，不再标「进行中」',
    (status) => {
      const lesson = currentLesson(status);
      expect(lesson.state).toBe('failed');
      expect(lessonStateLabel(lesson.state)).toBe('中断，可恢复');
    }
  );

  it('仍在跑的课 → active', () => {
    for (const status of ['active', 'running', 'in_progress']) {
      expect(currentLesson(status).state).toBe('active');
    }
  });
});

/* 2026-12-12 教学会话「总结」页走查：步点写「总结 1 篇」，正文却是
   「该课暂无可显示的总结」。真实数据：同一节课有多条 completed 会话，最后一条是重开后
   立即收尾的空会话（0 消息、wrapup 为空）。终态推断把空会话当成「有总结的那条」。
   现在清单带 hasWrapup，总结与转录分开记：转录可以跟随当前课堂，总结必须指回真落了
   wrapup 的那节课。 */
describe('buildLearnLessons：总结以真实 wrapup 为准', () => {
  const completedMilestones: PathMilestoneView[] = [
    {
      stageNumber: 1,
      title: 'M1',
      description: '',
      estimatedHours: null,
      tasks: [{ id: 'task_1', title: '第1课', completed: true, current: false }]
    }
  ];

  it('最新 completed 空会话不冒充总结；summarySessionId 指回有 wrapup 的旧课堂', () => {
    const result = buildLearnLessons(
      completedMilestones,
      [
        { id: 'ts_empty', taskId: 'task_1', taskTitle: '', status: 'completed', hasWrapup: false },
        { id: 'ts_old', taskId: 'task_1', taskTitle: '', status: 'completed', hasWrapup: true, startTime: '2026-12-12T08:15:33.409Z' }
      ],
      { currentTaskId: 'task_1', currentTeachingId: 'ts_empty', runtimeStatus: 'completed' }
    )[0];
    expect(result.hasSummary).toBe(true);
    expect(result.summarySessionId).toBe('ts_old');
    expect(result.summaryAt).toBe('2026-12-12T08:15:33.409Z');
    // 「学习」页签仍打开当前课堂转录，不被总结来源改写
    expect(result.teachingSessionId).toBe('ts_empty');
  });

  it('所选会话明确没有 wrapup → 不再凭 completed 终态报有总结', () => {
    const result = lessons([
      { id: 'ts_empty', taskId: 'task_1', taskTitle: '', status: 'completed', hasWrapup: false }
    ])[0];
    expect(result.hasSummary).toBe(false);
    expect(result.summarySessionId).toBe('');
  });

  it('有 wrapup 的 timeout 胜过更新的 completed 空会话', () => {
    const result = lessons([
      { id: 'ts_new_empty', taskId: 'task_1', taskTitle: '', status: 'completed', hasWrapup: false },
      { id: 'ts_tmo_wrapup', taskId: 'task_1', taskTitle: '', status: 'timeout', hasWrapup: true }
    ])[0];
    expect(result.summarySessionId).toBe('ts_tmo_wrapup');
    expect(result.hasSummary).toBe(true);
  });
});

/* 2026-12-12 走查：从「教学会话」打开一节较早任务的课堂时，路径里正在进行中的
   下一节课（已有活跃课堂）此前落到 pending + 空 id——课表把它写成「未开始」且点不开。 */
describe('buildLearnLessons：路径进行中的课不因打开旧会话而变未开始', () => {
  const milestones: PathMilestoneView[] = [
    {
      stageNumber: 1,
      title: 'M1',
      description: '',
      estimatedHours: null,
      tasks: [
        { id: 'task_1', title: '第1课', completed: true, current: false, status: 'completed' },
        { id: 'task_2', title: '第2课', completed: false, current: false, status: 'in_progress' },
        { id: 'task_3', title: '第3课', completed: false, current: false, status: 'todo' }
      ]
    }
  ];

  it('进行中的下一课标 active 并挂到最近课堂；未开始的课仍 pending', () => {
    const result = buildLearnLessons(
      milestones,
      [
        { id: 'ts_2_new', taskId: 'task_2', taskTitle: '', status: 'active' },
        { id: 'ts_2_old', taskId: 'task_2', taskTitle: '', status: 'completed' },
        { id: 'ts_1', taskId: 'task_1', taskTitle: '', status: 'completed' }
      ],
      { currentTaskId: 'task_1', currentTeachingId: 'ts_1', runtimeStatus: 'completed' }
    );
    expect(result[1].state).toBe('active');
    expect(result[1].teachingSessionId).toBe('ts_2_new');
    expect(result[2].state).toBe('pending');
    expect(result[2].teachingSessionId).toBe('');
  });
});

/* R10 路径详情：总结按课的同源判定。
   真实数据（gc_1797660169801_pb6svla / gc_1797653280323_jn0u62g）：第 2 课课堂 timeout
   实际落了 summary-only 降级总结（history.hasWrapup=true），但任务未 completed；
   旧 buildLearnLessons 只在 completed 分支读历史 → 第 2 课 hasSummary=false，
   而 wrapupLessonStat 的当前课堂兜底把它数进「总结 2 篇」→ 全局 2 篇、课头却说本课尚未生成总结。 */
describe('R10 buildLearnLessons：未完成/中断课已落总结也算 hasSummary', () => {
  const twoLessons = [
    {
      stageNumber: 1, title: 'M1', description: '', estimatedHours: null,
      tasks: [
        { id: 'task_1', title: '第1课', completed: true, current: false },
        { id: 'task_2', title: '第2课', completed: false, current: true },
      ],
    },
  ] as PathMilestoneView[];

  it('第 2 课 timeout 且 hasWrapup=true（任务未完成）→ failed 但仍 hasSummary，总结指向 timeout 课堂', () => {
    const result = buildLearnLessons(
      twoLessons,
      [
        { id: 'ts_2', taskId: 'task_2', taskTitle: '', status: 'timeout', hasWrapup: true, startTime: '2026-12-20T08:00:00.000Z' },
        { id: 'ts_1', taskId: 'task_1', taskTitle: '', status: 'completed', hasWrapup: true, startTime: '2026-12-20T07:00:00.000Z' },
      ],
      { currentTaskId: 'task_2', currentTeachingId: 'ts_2', runtimeStatus: 'timeout' }
    );
    expect(result[1].state).toBe('failed');
    expect(result[1].hasSummary).toBe(true);
    expect(result[1].summarySessionId).toBe('ts_2');
    expect(result[0].hasSummary).toBe(true);
  });

  it('历史尚未带终态但当前课堂已有 wrapup：按课堂 id 补记这一节（非完成课）', () => {
    const result = buildLearnLessons(
      twoLessons,
      [{ id: 'ts_2', taskId: 'task_2', taskTitle: '', status: 'active' }],
      { currentTaskId: 'task_2', currentTeachingId: 'ts_2', runtimeStatus: 'timeout', currentHasWrapup: true }
    );
    expect(result[1].hasSummary).toBe(true);
    expect(result[1].summarySessionId).toBe('ts_2');
  });

  it('discarded 且未落 wrapup 的未完成课仍不算有总结', () => {
    const result = buildLearnLessons(
      twoLessons,
      [{ id: 'ts_2', taskId: 'task_2', taskTitle: '', status: 'discarded', hasWrapup: false }],
      { currentTaskId: 'task_2', currentTeachingId: 'ts_2', runtimeStatus: 'discarded' }
    );
    expect(result[1].hasSummary).toBe(false);
    expect(result[1].summarySessionId).toBe('');
  });

  it('lessonSummaryAvailable：与总结步点/总结课表/学习课头同一兜底（当前课堂已有 wrapup）', () => {
    const lesson = { hasSummary: false, teachingSessionId: 'ts_2' };
    expect(lessonSummaryAvailable(lesson, { currentTeachingId: 'ts_2', hasCurrentWrapup: true })).toBe(true);
    expect(lessonSummaryAvailable(lesson, { currentTeachingId: 'other', hasCurrentWrapup: true })).toBe(false);
    expect(lessonSummaryAvailable({ hasSummary: true, teachingSessionId: '' }, {})).toBe(true);
  });
});
