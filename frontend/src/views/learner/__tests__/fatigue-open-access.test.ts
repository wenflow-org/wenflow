import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 2026-12-20 用户定调：压力/疲劳计算可能不准，但『不让学习者学习』不行，要先放开。
 * 阅读数据、提示建议可以继续展示，但不能用 critical/high 判定拦截学习入口或隐藏开始/继续按钮。
 * 锁定课件（structural locked / 编辑态）的既有规则不在本测试范围。
 */
const src = (rel: string) => readFileSync(resolve(__dirname, '../../../..', rel), 'utf8');

describe('fatigue/pressure must not lock learner access (2026-12-20)', () => {
  it('不安装疲劳导航守卫：V2LearningPage 等入口不再被重定向到学习状态页', () => {
    expect(src('src/main.ts')).not.toContain('installFatigueNavigationGuard');
    expect(src('src/main.ts')).not.toContain('fatigueGuard');
    expect(existsSync(resolve(__dirname, '../../../router/fatigueGuard.ts'))).toBe(false);
  });

  it('首页主 CTA 不因高疲劳改成「查看学习状态」：仍指向学习动作/今日任务', () => {
    const dashboard = src('src/views/learner/V2Dashboard.vue');
    expect(dashboard).not.toContain('fatigueRecover');
    expect(dashboard).not.toContain('v-if="!fatigueRecover"');
    expect(dashboard).not.toContain("to=\"/learning-state\" class=\"btn-primary\">查看学习状态");
    expect(dashboard).toContain('skillActions[0].to');
    expect(dashboard).toContain('@click="goLearn"');
  });

  it('路径详情仍可开始/继续学习：不读疲劳状态，不把当前任务改成「今日先休息」', () => {
    const detail = src('src/views/learner/V2LearningPathDetail.vue');
    expect(detail).not.toContain('fatigueBlocked');
    expect(detail).not.toContain('fatigue-blocked');
    expect(detail).not.toContain('getCurrentState');
    const hero = src('src/views/learner/path-detail/PathHero.vue');
    expect(hero).not.toContain('fatigueBlocked');
    expect(hero).toContain('v-if="currentTask && canLearn"');
    const stages = src('src/views/learner/path-detail/PathStagesSection.vue');
    expect(stages).not.toContain('fatigueBlocked');
    expect(stages).not.toContain('今日先休息');
    expect(stages).toContain("task.id === currentTask?.id && canLearn");
  });

  it('高疲劳提示仍在但明确只是节奏建议，不限制继续学习', () => {
    const dashboard = src('src/views/learner/V2Dashboard.vue');
    expect(dashboard).toContain('仅作节奏建议，不限制继续学习');
  });
});
