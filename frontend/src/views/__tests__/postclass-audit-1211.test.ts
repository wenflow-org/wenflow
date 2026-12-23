/**
 * 课后总结页回归（2026-12-11，390×844 + 1440×900 + 4K）。
 *
 * 走查实测：
 *  - 知识图谱由模型生成固定三列网格（96px 1fr 108px），宿主压到 280px 后
 *    中间列只剩 30px，科目变动逐字竖排；iframe 高度上限 920 还会裁掉下半段；
 *  - 两栏「压在外面 / 先拿在手」在手机档也挤成竖排；
 *  - 反馈提交键 38px，低于 44 触控下限。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { readLearningPageSource } from '../../test-utils/learningPageSource';
import { readEvaluationPageSource } from '../../test-utils/evaluationPageSource';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(resolve(here, path), 'utf8');

const sandbox = read('../../components/VisualCanvasSandbox.vue');
const feedback = read('../../components/learning/SessionFeedbackPanel.vue');
const evaluation = readEvaluationPageSource();
const teachingFigure = read('../../components/TeachingFigure.vue');
const learningPage = readLearningPageSource();

describe('课后总结：知识图谱窄屏重排', () => {
  it('窄屏把被挤扁的三列网格折成「首列独占 + 后两列左右」', () => {
    expect(sandbox).toContain('normalizeNarrowGrids');
    expect(sandbox).toContain("data-wf-narrow");
    expect(sandbox).toContain("grid-template-columns', 'minmax(0, 1fr) auto'");
    expect(sandbox).toContain("grid-column', '1 / -1'");
  });

  it('两栏对照卡在手机档上下堆叠，不再逐字竖排', () => {
    expect(sandbox).toContain("data-wf-narrow', 'stack'");
    expect(sandbox).toContain("grid-template-columns', 'minmax(0, 1fr)'");
  });

  it('画布高度不再卡 920，折行后的下半段不会被裁掉', () => {
    expect(sandbox).toContain('Math.min(2400');
    expect(sandbox).not.toContain('Math.min(920');
  });

  it('宽扁流程图在手机档抬高字号，避免 720 视口缩到 280 后只剩 5px', () => {
    expect(sandbox).toContain('data-wf-wide-svg');
    expect(sandbox).toContain('font-size: 20px');
  });

  it('「放大」在手机档有 44px 触控高度', () => {
    expect(sandbox).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.wf-sandbox__expand \{[\s\S]*?min-height: 44px/);
  });

  it('放大层的「关闭」在手机档也有 44px 触控高度', () => {
    expect(teachingFigure).toMatch(/@media \(max-width: 640px\) \{[\s\S]*?\.figure-zoom__btn \{[\s\S]*?min-height: 44px/);
  });
});

describe('课后总结：反馈与底部动作', () => {
  it('手机档提交反馈抬到 44px', () => {
    expect(feedback).toMatch(/\.session-feedback__actions \.feedback-btn \{[\s\S]*?height: 44px/);
  });

  it('页面给吸底动作条预留尾部空间，最后一块反馈不被盖住', () => {
    expect(evaluation).toContain('padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px))');
  });

  it('吸底「继续练习 / 返回」抬到 44px', () => {
    expect(evaluation).toMatch(/\.evaluation-ctabar__btn \{[\s\S]*?min-height: 44px;[\s\S]*?height: 44px;/);
  });
});

describe('结算后继续练习：竞态防护', () => {
  it('延伸模式按当前 URL 判定，服务端回 completed 不再静默退回总结页', () => {
    expect(learningPage).toContain("const wantsExtension = () => extensionMode.value || route.query.mode === 'extension'");
    expect(learningPage).toContain('if (wantsExtension()) return aiTeachingAPI.startExtensionSession');
    expect(learningPage).toContain('if (wantsExtension()) {');
    expect(learningPage).toContain('延伸课还在准备中，请稍后重新尝试');
  });

  it('boot 单飞 + runId 丢弃迟到结果；20s 温和说明，90s 才给重试，5min 硬上限（2026-12-22 r15）', () => {
    expect(learningPage).toContain('let bootInFlight = false');
    expect(learningPage).toContain('let bootRunId = 0');
    expect(learningPage).toContain('if (bootInFlight && !initStuck.value) return');
    expect(learningPage).toContain('if (runId !== bootRunId) return');
    expect(learningPage).toContain('startBootWaitClock((sec) => {');
    expect(learningPage).toContain('withBootAttemptDeadline(startSessionByMode())');
  });
});
