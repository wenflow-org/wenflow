/**
 * 学生意图三道门（跳过讲解 / 结束本课 / 需要帮助）只认决策模型判定。
 * 2026-12-10：全部词面兜底删除——「具体请求」「开始和结束」这类教学内容会被关键词
 * 误判成结束课堂，导致阶段机提前收束、核心 KC 缺证据、任务无法结算。
 */
import fs from 'fs';
import path from 'path';
import {
  resolveEndIntent,
  resolveHelpRequest,
  resolveSkipExplanationRequest,
} from '../student-intent';
import { normalizeTeachingPrecheck, type TeachingPrecheck } from '../teaching-precheck.service';

const noul = (value: number) => ({ type: 'noul', noul: value });
const need = { type: 'choice', choice: 'continue', probabilities: { continue: 0.9, other: 0.1 } };
const precheckWith = (answers: Record<string, unknown>): TeachingPrecheck =>
  normalizeTeachingPrecheck({ need, ...answers }) as TeachingPrecheck;
/** 旧夹具：只带了这三项引入之前的字段 */
const legacyPrecheck = { studentNeed: 'continue', studentNeedConfidence: 0.9 } as TeachingPrecheck;

describe('resolveEndIntent（结束本课）', () => {
  it('没有判定 → 不结束，不做任何词面匹配', () => {
    expect(resolveEndIntent(null)).toEqual({ isEndIntent: false, reason: '', source: 'decision' });
    expect(resolveEndIntent(legacyPrecheck)).toEqual({ isEndIntent: false, reason: '', source: 'decision' });
    // 这句话里的「结束」是教学内容，不是下课；现在不再有正则参与判断。
    expect(resolveEndIntent(precheckWith({ end_lesson_request: noul(0.1) }))).toMatchObject({ isEndIntent: false });
  });

  it('有判定 → 以判定为准', () => {
    const end = precheckWith({ end_lesson_request: noul(0.91) });
    expect(resolveEndIntent(end)).toEqual({
      isEndIntent: true,
      reason: '决策模型判定学生意图为结束本次课堂（p=0.91）',
      source: 'decision',
    });
    const stay = precheckWith({ end_lesson_request: noul(0.3) });
    expect(resolveEndIntent(stay)).toEqual({ isEndIntent: false, reason: '', source: 'decision' });
  });
});

describe('resolveSkipExplanationRequest（跳过讲解直接练/考）', () => {
  it('没有判定 → 不跳；有判定 → 以判定为准', () => {
    expect(resolveSkipExplanationRequest(null)).toEqual({ requested: false, source: 'decision' });
    expect(resolveSkipExplanationRequest(legacyPrecheck)).toEqual({ requested: false, source: 'decision' });

    const skip = precheckWith({ skip_explanation_request: noul(0.92) });
    expect(resolveSkipExplanationRequest(skip)).toEqual({ requested: true, source: 'decision' });
    const stay = precheckWith({ skip_explanation_request: noul(0.2) });
    expect(resolveSkipExplanationRequest(stay)).toEqual({ requested: false, source: 'decision' });
  });
});

describe('resolveHelpRequest（需要帮助）', () => {
  it('没有判定 → 不求助；有判定 → 以判定为准', () => {
    expect(resolveHelpRequest(null)).toEqual({ requested: false, source: 'decision' });
    expect(resolveHelpRequest(legacyPrecheck)).toEqual({ requested: false, source: 'decision' });

    const help = precheckWith({ help_request: noul(0.8) });
    expect(resolveHelpRequest(help)).toEqual({ requested: true, source: 'decision' });
    const none = precheckWith({ help_request: noul(0.1) });
    expect(resolveHelpRequest(none)).toEqual({ requested: false, source: 'decision' });
  });
});

describe('接线（源码守卫）', () => {
  const source = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf-8');

  it('意图模块不再引入任何词面匹配', () => {
    const intent = source('student-intent.ts');
    expect(intent).not.toContain('detectEndIntent');
    expect(intent).not.toContain('detectLearnerSkipRequest');
    expect(intent).not.toContain('findHelpSignalKeyword');
    expect(intent).not.toContain('patternStudentIntents');
  });

  it('阶段视图与伴学触发改读裁决结果，不再各自调词面匹配', () => {
    const visuals = source('teaching-turn-engine.visuals.ts');
    expect(visuals).toContain('const endIntent = resolveEndIntent(precheck)');
    expect(visuals).toContain('learnerSkipRequested: resolveSkipExplanationRequest(precheck).requested');
    expect(visuals).not.toContain('detectEndIntent');
    // Phase 3.2.2：伴学触发块迁到教学回合后评估阶段模块，源码守卫合并读取入口与阶段模块。
    expect([
      source('teaching-turn-engine.ts'),
      source('teaching-turn-engine.evaluation.ts'),
    ].join('\n')).toContain('peerTriggerService.shouldTrigger(session, teachingOutput, message, precheck)');
  });

  it('判定在进板书准备之前起跑；恢复续讲（没有学生新输入）不判', () => {
    // Phase 3.2.2：上下文装配与阶段决策同属 teaching-turn-engine.context.ts，顺序守卫在该文件内继续有效。
    const engine = source('teaching-turn-engine.context.ts');
    const start = engine.indexOf('const precheckPending = isResumeContinue ? null : startTurnPrecheck(');
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(engine.indexOf('await prepareTurnBoardContext(boardCtx)'));
  });
});
