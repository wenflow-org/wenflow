/**
 * 阶段推进判定的终态语义（cockpitStages.useCockpitStages）。
 *
 * 回归来源（2026-10-08 develop 走查 d-session-vl）：虚拟会话 156f6cd2 状态 abandoned、
 * 停在 currentStage=path，接口响应里没有 stageStatus。旧判据
 *   `st === 'learning' && (isTerminal || learning?.wrapup)`
 * 让 Learn 因为「会话已终止」而判完成，于是阶段条同屏出现
 *   ✓ Goal → Path 进行中 → ✓ Learn 0/6 课已完成
 * ——后一阶段已完成、前一阶段仍进行中。此处锁定：终止 ≠ 学完。
 */
import { describe, expect, it } from 'vitest';
import { computed, type ComputedRef } from 'vue';
import { useCockpitStages } from '../cockpitStages';
import type { PathMilestoneView } from '../cockpitPathViews';
import type { LearnLesson } from '../cockpitLessons';

type Deps = Parameters<typeof useCockpitStages>[0];

/** 只填与判定相关的字段，其余取空值；调用方按需覆盖。 */
function build(over: Partial<Record<keyof Deps, ComputedRef<unknown>>> = {}) {
  const base: Record<keyof Deps, ComputedRef<unknown>> = {
    currentStage: computed(() => 'path'),
    bindings: computed(() => ({}) as Record<string, unknown>),
    stageStatus: computed(() => ({}) as Record<string, Record<string, unknown>>),
    stageResults: computed(() => ({}) as Record<string, unknown>),
    isTerminal: computed(() => false),
    isFailedTerminal: computed(() => false),
    isInterruptedTerminal: computed(() => false),
    lessonInterrupted: computed(() => false),
    isPaused: computed(() => false),
    hasWrapup: computed(() => false),
    goalConversationMessages: computed(() => [] as Array<{ role: string; content: string }>),
    pathStatusPath: computed(() => ({}) as Record<string, unknown>),
    pathMilestonesView: computed(() => [] as PathMilestoneView[]),
    learnLessons: computed(() => [] as LearnLesson[]),
    pathGenerationFailed: computed(() => false)
  };
  return useCockpitStages({ ...base, ...over } as unknown as Deps);
}

/** 6 门课、全未完成——对齐走查现场 Learn 副标的 0/6。 */
function untouchedLessons(total: number): LearnLesson[] {
  return Array.from({ length: total }, (_, i) => ({
    taskId: `t${i}`,
    title: `第 ${i + 1} 课`,
    milestone: 'm1',
    state: 'pending' as const,
    teachingSessionId: '',
    hasSummary: false,
    hasAdvisory: false,
    advisoryAt: '',
    advisoryStatus: 'pending' as const,
  }));
}

describe('useCockpitStages 终态语义', () => {
  it('已放弃、停在 Path：Learn 不得判完成（回归 d-session-vl）', () => {
    const s = build({
      currentStage: computed(() => 'path'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => true),
      learnLessons: computed(() => untouchedLessons(6))
    });

    expect(s.stageDone('learning')).toBe(false);
    /* 2026-12-05 一体式步进 Tab：读数改成 `已开始/总课次` 的纯分数（`0/6 课`），
       不再带「已开始」前缀——四个 Tab 并排时，前缀把每格都撑长，
       而分数本身在「学习」这一格就是唯一语义（用户原话「满屏 4/7」的整治即此）。 */
    expect(s.stageProgress('learning')).toBe('0/6 课');
  });

  it('已放弃、停在 Path：已走过的 Goal 仍判完成（不误伤）', () => {
    const s = build({
      currentStage: computed(() => 'path'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => true)
    });

    expect(s.stageDone('goal')).toBe(true);
    // 终止点所在阶段由 isInterruptedTerminal 拦住，不伪装成完成
    expect(s.stageDone('path')).toBe(false);
  });

  it('失败终态停在 Learn：Learn 本身不判完成', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => true),
      /* 2026-10-31 五轮评审 P1：到 Learn 的前提是路径证据存在，夹具补齐
         （无证据时指针钳制到路径档，属另一条契约） */
      bindings: computed(() => ({ learningPathId: 'lp_t' }))
    });

    expect(s.stageDone('learning')).toBe(false);
    expect(s.stageDone('goal')).toBe(true);
    expect(s.stageDone('path')).toBe(true);
  });

  it('正常完成（completed，停在 Learn）：Learn 判完成', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => false),
      bindings: computed(() => ({ learningPathId: 'lp_t' }))
    });

    expect(s.stageDone('learning')).toBe(true);
  });

  it('生成失败的 Path 不得因 currentStage 越过它被判完成（绿勾）', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      isTerminal: computed(() => true),
      bindings: computed(() => ({ learningPathId: 'lp_failed' })),
      pathGenerationFailed: computed(() => true),
    });

    expect(s.stageDone('path')).toBe(false);
    expect(s.stageProgressParts('path').status).toBe('生成失败');
    expect(s.stageDone('goal')).toBe(true);
  });

  /* 2026-11-30 走查 SQL 目标台：页面会话状态是目标对话 completed，课堂本身 timeout。
     isInterruptedTerminal 只看页面/会话终态时会是 false，Learn 因此显示成正常进行——
     课堂其实中断了。中断事实来自课节生命周期（lessonInterrupted），判词必须跟着它走。
     2026-12-05：读数收成单数字后，中断仍以「中断 ·」前缀保留（真异常不能靠颜色暗示）。 */
  it('课堂中断（目标台 completed、课堂 timeout）：Learn 读数带「中断 ·」前缀', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => false),
      lessonInterrupted: computed(() => true),
      bindings: computed(() => ({ learningPathId: 'lp_t' })),
      learnLessons: computed(() => untouchedLessons(3))
    });

    expect(s.stageDone('learning')).toBe(true);
    expect(s.stageProgress('learning')).toBe('中断 · 0/3 课');
    expect(s.stageProgress('learning')).not.toContain('课堂已收尾');
  });

  /* 2026-12-11 浅色走查：「已暂停 · 3 轮」整段吃 faint + 等宽，12px 中文在白底几乎看不见。
     前缀与数字必须能分开渲染（前缀语义色 600，数字等宽弱化），字符串口径保持不变。 */
  it('暂停态读数拆分：前缀「已暂停」与数字分段返回，整串仍保持原格式', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      isPaused: computed(() => true),
      bindings: computed(() => ({ learningPathId: 'lp_t' })),
      learnLessons: computed(() => untouchedLessons(3))
    });

    expect(s.stageProgressParts('learning')).toEqual({ status: '已暂停', metric: '0/3 课' });
    expect(s.stageProgress('learning')).toBe('已暂停 · 0/3 课');
  });

  it('课堂正常收尾：Learn 读数只报分数，收尾由 ✓ 符号承担（2026-12-05）', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => false),
      lessonInterrupted: computed(() => false),
      bindings: computed(() => ({ learningPathId: 'lp_t' })),
      learnLessons: computed(() => untouchedLessons(3))
    });

    /* 收尾是常态，不该在读数里写「课堂已收尾」——那是第四种口径词，四个 Tab 只有一格该有分数。
       收尾这件事由前缀符号表达（stageDone → '✓'）。 */
    expect(s.stageProgress('learning')).toBe('0/3 课');
    expect(s.stageMark('learning')).toBe('✓');  });

  it('确实写出学习总结：Learn 判完成（保留的唯一正向证据）', () => {
    // hasWrapup 由真实调用方注入（cockpitWrapup 从两处字段 OR 出来）；判据 2026-10-19 起
    // 改为读注入值，夹具因此与接线一致地同时给两处。
    const s = build({
      currentStage: computed(() => 'learning'),
      stageStatus: computed(() => ({ learning: { wrapup: true } })),
      hasWrapup: computed(() => true)
    });

    expect(s.stageDone('learning')).toBe(true);
  });

  it('总结只落在 stageResults.teaching 一侧：学习瓦片与总结卡同判据（2026-10-19 单源）', () => {
    // 原先 stageDone('learning') 只读 stageStatus.learning.wrapup，而总结卡读两处字段——
    // 字段一真一假时会出现「总结卡有内容、学习瓦片没打勾」。现在两处同源。
    const s = build({
      currentStage: computed(() => 'learning'),
      stageResults: computed(() => ({ teaching: { wrapup: true } })),
      hasWrapup: computed(() => true)
    });

    expect(s.stageDone('learning')).toBe(true);
    expect(s.stageDone('wrapup')).toBe(true);
  });

  it('已放弃、停在 Goal：Learn 与 Path 都不判完成', () => {
    const s = build({
      currentStage: computed(() => 'goal'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => true)
    });

    expect(s.stageDone('path')).toBe(false);
    expect(s.stageDone('learning')).toBe(false);
  });

  /* #135：timeout/finalization_failed/discarded/superseded 同为中断终态——
     isFailedTerminal 只覆盖 failed/abandoned，其余终止态此前会把当前阶段打勾。 */
  it.each(['timeout', 'finalization_failed', 'discarded', 'superseded'] as const)(
    '%s 停在当前阶段：当前阶段不判完成',
    (via) => {
      const s = build({
        currentStage: computed(() => 'learning'),
        isTerminal: computed(() => true),
        isFailedTerminal: computed(() => false),
        isInterruptedTerminal: computed(() => true)
      });
      void via;

      expect(s.stageDone('learning')).toBe(false);
      // 已走过的阶段仍判完成（不误伤）
      expect(s.stageDone('goal')).toBe(true);
    }
  );
});

/**
 * 总结阶段副标（2026-10-19 用户走查「总结是按课走的，已生成应该也是按课程走吧」）：
 * 一节课一份总结，读数须与「学习」步点的 N/M 课同形，不能退回「已生成」这种有/无的说法。
 */
describe('useCockpitStages 总结步点按课计数', () => {
  function lessonsWithSummary(total: number, withSummary: number): LearnLesson[] {
    return Array.from({ length: total }, (_, i) => ({
      taskId: `t${i}`,
      title: `第 ${i + 1} 课`,
      milestone: 'm1',
      state: (i < withSummary ? 'done' : 'pending') as LearnLesson['state'],
      teachingSessionId: i < withSummary ? `ts_${i}` : '',
      hasSummary: i < withSummary,
      hasAdvisory: false,
      advisoryAt: '',
      advisoryStatus: 'pending' as const,
    }));
  }

  it('12 课已出 5 份总结：读数写「5 篇」（2026-12-05 单数字口径）', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      hasWrapup: computed(() => true),
      learnLessons: computed(() => lessonsWithSummary(12, 5))
    });

    /* 旧读数「已出总结 5/12 课」的分母与「学习」格同值，两格并排读成活重复。
       现在只报已生成篇数；未生成时留空（不写 0/12）。 */
    expect(s.stageProgress('wrapup')).toBe('5 篇');
    expect(s.stageMiniStatus('wrapup')).toBe('5/12');
  });

  it('12 课全部有总结：读数仍只报篇数「12 篇」', () => {
    const s = build({
      hasWrapup: computed(() => true),
      learnLessons: computed(() => lessonsWithSummary(12, 12))
    });

    expect(s.stageProgress('wrapup')).toBe('12 篇');
  });

  it('当前课堂的总结已落库但历史条目未带终态：按课堂 id 补记这一节', () => {
    const lessons = lessonsWithSummary(12, 0);
    lessons[0] = { ...lessons[0], teachingSessionId: 'ts_live' };
    const s = build({
      bindings: computed(() => ({ teachingSessionId: 'ts_live' }) as Record<string, unknown>),
      hasWrapup: computed(() => true),
      learnLessons: computed(() => lessons)
    });

    expect(s.stageProgress('wrapup')).toBe('1 篇');
  });

  it('无课程树（单节课堂会话控制台）：保留旧的「总结已生成」兜底', () => {
    const s = build({
      hasWrapup: computed(() => true),
      learnLessons: computed(() => [] as LearnLesson[])
    });

    expect(s.stageProgress('wrapup')).toBe('总结已生成');
    expect(s.stageMiniStatus('wrapup')).toBe('已生成');
  });
});

/**
 * R10 路径详情（gc_1797350428319_y3ld5uf 同类）：
 * 步骤条曾同屏出现 ✓ 目标 中断 · 4 轮 / ✓ 路径 中断 · 4 阶段 / ✓ 总结 中断 · 2 篇——
 * stageProgressParts 用 reached(stageActive||stageDone) 给所有已走过阶段都挂「中断」。
 * 现只标真正中断的阶段；完成阶段不再与「中断」同框；单位统一为「课」且学习格数已完成课数。
 */
describe('R10 路径详情：中断只标当前中断阶段，完成阶段不挂中断', () => {
  function twoLessonSet(): LearnLesson[] {
    return [
      {
        taskId: 't1', title: '第 1 课', milestone: 'm1', state: 'done',
        teachingSessionId: 'ts_1', summarySessionId: 'ts_1', summaryAt: '',
        hasSummary: true, hasAdvisory: false, advisoryAt: '', advisoryStatus: 'pending',
      },
      {
        taskId: 't2', title: '第 2 课', milestone: 'm1', state: 'failed',
        teachingSessionId: 'ts_2', summarySessionId: 'ts_2', summaryAt: '',
        hasSummary: true, hasAdvisory: false, advisoryAt: '', advisoryStatus: 'pending',
      },
    ]
  }
  const twoTasks = computed<PathMilestoneView[]>(() => [{
    stageNumber: 1, title: 'm1', description: '', estimatedHours: null,
    tasks: [
      { id: 't1', title: '第 1 课', completed: true, current: false },
      { id: 't2', title: '第 2 课', completed: false, current: true },
    ],
  }])

  it('课堂 timeout、currentStage 已到 wrapup：只有学习格写「中断」，目标/路径/总结不再被涂红', () => {
    const s = build({
      currentStage: computed(() => 'wrapup'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => false),
      lessonInterrupted: computed(() => true),
      hasWrapup: computed(() => true),
      bindings: computed(() => ({ learningPathId: 'lp_t', teachingSessionId: 'ts_2' })),
      learnLessons: computed(() => twoLessonSet()),
      pathMilestonesView: twoTasks,
    });

    expect(s.stageProgressParts('goal').status).toBe('');
    expect(s.stageProgressParts('path').status).toBe('');
    expect(s.stageProgressParts('wrapup').status).toBe('');
    // 学习格：只标中断 + 已完成课数（1/2），不再把「已开始 2 节」读成 2/2 课
    expect(s.stageProgressParts('learning')).toEqual({ status: '中断', metric: '1/2 课' });
    expect(s.stageProgress('learning')).toBe('中断 · 1/2 课');
    expect(s.stageProgress('wrapup')).toBe('2 篇');
    // 完成阶段本身仍是 done，但不带中断前缀
    expect(s.stageDone('goal')).toBe(true);
    expect(s.stageDone('path')).toBe(true);
  });

  it('会话级中断停在 wrapup 且已有总结：总结格不得 ✓ + 中断，stageDone 必须让位给中断态', () => {
    const s = build({
      currentStage: computed(() => 'wrapup'),
      isTerminal: computed(() => true),
      isInterruptedTerminal: computed(() => true),
      lessonInterrupted: computed(() => false),
      hasWrapup: computed(() => true),
      bindings: computed(() => ({ learningPathId: 'lp_t', teachingSessionId: 'ts_2' })),
      learnLessons: computed(() => twoLessonSet().map((l) => ({ ...l, state: 'done' as const }))),
      pathMilestonesView: twoTasks,
    });

    expect(s.stageDone('wrapup')).toBe(false);
    expect(s.stageProgressParts('wrapup')).toEqual({ status: '中断', metric: '2 篇' });
    expect(s.stageProgressParts('goal').status).toBe('');
    expect(s.stageProgressParts('path').status).toBe('');
    expect(s.stageProgressParts('learning').status).toBe('');
  });

  it('暂停也只标当前阶段：已走过的目标/路径不再写「已暂停」', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      isPaused: computed(() => true),
      bindings: computed(() => ({ learningPathId: 'lp_t' })),
      learnLessons: computed(() => untouchedLessons(3)),
    });

    expect(s.stageProgressParts('goal').status).toBe('');
    expect(s.stageProgressParts('path').status).toBe('');
    expect(s.stageProgressParts('learning')).toEqual({ status: '已暂停', metric: '0/3 课' });
  });

  it('学习格读「已完成课数」：开始 2 节但只完成 1 节 → 1/2 课（此前读成 2/2 课）', () => {
    const s = build({
      currentStage: computed(() => 'learning'),
      bindings: computed(() => ({ learningPathId: 'lp_t' })),
      learnLessons: computed(() => twoLessonSet()),
      pathMilestonesView: twoTasks,
    });

    expect(s.stageProgress('learning')).toBe('1/2 课');
    // 路径进度与学习格同单位、同口径：均数已完成子任务（课），不再「个任务」vs「课」混用
    expect(s.pathProgressText.value).toBe('全路径 1/2 课已完成');
  });
});
