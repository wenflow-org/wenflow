/**
 * GOAL-04（2026-12-19 审计）：done 面板「生成完成。」在渐进式路径 designedStages<totalPathStages 时
 * 被读成整条路径的课都已就绪。修复：副文按 generation-status 的 design 字段说实话——
 * 已就绪 N/M 个阶段，其余阶段学完上一阶段后再生成；数字缺失/非渐进时保留旧句。
 */
import { ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { buildDoneGenNote, useGoalGenerationTracking } from '../../../composables/learning/goal-conversation/useGoalGenerationTracking';
import type { GenerationLifecycleDTO } from '@/api/learning';

function lc(overrides: Partial<GenerationLifecycleDTO> = {}, design: Partial<GenerationLifecycleDTO['design']> = {}): GenerationLifecycleDTO {
  return {
    lifecycle: 'ready',
    phase: 'ready',
    status: 'ready',
    runId: null,
    heartbeatAt: null,
    retryAllowed: false,
    retryType: null,
    completedStages: 1,
    totalStages: 3,
    currentStageNumber: null,
    errorMessage: null,
    canStartLearning: true,
    learningProgress: { completedTasks: 0, startedTasks: 0, inProgressTasks: 0, totalTasks: 3, completedStages: 0, totalStages: 3, percent: 0 },
    design: { active: false, status: null, phase: 'ready', progressive: true, completedStages: 1, totalStages: 1, designedStages: 1, totalPathStages: 3, ...design },
    ...overrides
  };
}

describe('GOAL-04：渐进式 done 副文不再把 1/3 说成生成完成', () => {
  it('ready + progressive + designedStages=1/3：说明只就绪 1/3、其余随学习进度生成', () => {
    const note = buildDoneGenNote(lc());
    expect(note).not.toBe('生成完成。');
    expect(note).toContain('1/3');
    expect(note).toContain('学完上一阶段后自动生成');
    expect(note).toBe('已就绪 1/3 个阶段；其余阶段会在学完上一阶段后自动生成。');
  });

  it('ready + progressive + designedStages=2/3：同样给出真实比例', () => {
    const note = buildDoneGenNote(lc({}, { designedStages: 2, totalPathStages: 3 }));
    expect(note).toBe('已就绪 2/3 个阶段；其余阶段会在学完上一阶段后自动生成。');
  });

  it('全部阶段就绪（3/3）或非渐进：仍说生成完成', () => {
    expect(buildDoneGenNote(lc({}, { designedStages: 3, totalPathStages: 3 }))).toBe('生成完成。');
    expect(buildDoneGenNote(lc({}, { progressive: false, designedStages: 1, totalPathStages: 3 }))).toBe('生成完成。');
    expect(buildDoneGenNote(lc({ phase: 'stage_design' }))).toBe('正在后台生成阶段与课程，可先进入查看进度');
  });

  it('缺 design 数字不猜：回退旧句；失败/无状态文案不变', () => {
    expect(buildDoneGenNote(lc({}, { designedStages: 0, totalPathStages: 3 }))).toBe('生成完成。');
    expect(buildDoneGenNote(lc({ design: undefined as never }))).toBe('生成完成。');
    expect(buildDoneGenNote(lc({ phase: 'stage_design', status: 'failed' }))).toBe('生成没有完成，可在学习路径里重试。');
    expect(buildDoneGenNote(lc({ phase: 'stage_design', status: 'stale' }))).toBe('生成没有完成，可在学习路径里重试。');
    expect(buildDoneGenNote(null)).toBe('路径已创建，正在确认生成进度…');
  });

  it('doneGenNote 在跟踪未建立时仍报「正在确认」，不虚报完成/进行中（既有行为不变）', () => {
    const live = { learningPath: null, hardBlocked: false, reopenableTerminal: false } as never;
    const router = { push: vi.fn() } as never;
    const track = useGoalGenerationTracking(
      live,
      ref<string | null>(null),
      ref<'preview' | 'generating' | 'done'>('done'),
      router,
      ref(false),
    );
    expect(track.doneGenNote.value).toBe('路径已创建，正在确认生成进度…');
    expect(track.genTrack.value).toBeNull();
  });
});
