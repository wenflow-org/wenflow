/**
 * 学生意图三道门（跳过讲解 / 结束本课 / 需要帮助）的裁决来源：
 * 有决策模型的判定就用判定；没有判定（未启用 / 预筛未命中 / 超时 / 旧夹具没带字段）才退回词面匹配。
 */
import fs from 'fs';
import path from 'path';
import {
  patternStudentIntents,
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

describe('patternStudentIntents（词面基线）', () => {
  it('三类意图各按词面给结论；不沾边的句子全为否', () => {
    expect(patternStudentIntents('今天就到这儿吧，谢谢老师')).toEqual({ endLesson: true, skipExplanation: false, helpKeyword: null });
    expect(patternStudentIntents('这题先到这儿，换下一题')).toMatchObject({ endLesson: false });
    expect(patternStudentIntents('别讲了，直接考我')).toMatchObject({ skipExplanation: true });
    expect(patternStudentIntents('我懂了，继续')).toMatchObject({ skipExplanation: false });
    expect(patternStudentIntents('这里我搞不懂，帮我讲讲')).toMatchObject({ helpKeyword: '不懂' });
    expect(patternStudentIntents('继续')).toMatchObject({ helpKeyword: null });
  });
});

describe('resolveEndIntent（结束本课）', () => {
  it('没有判定 → 词面匹配', () => {
    expect(resolveEndIntent('今天就到这儿了', null)).toMatchObject({ isEndIntent: true, source: 'pattern' });
    expect(resolveEndIntent('今天就到这儿了', legacyPrecheck)).toMatchObject({ isEndIntent: true, source: 'pattern' });
    expect(resolveEndIntent('继续', null)).toMatchObject({ isEndIntent: false, source: 'pattern' });
  });

  it('有判定 → 以判定为准，词面匹配不参与', () => {
    const end = precheckWith({ end_lesson_request: noul(0.91) });
    // 词面不认识这句告别，判定认识
    expect(patternStudentIntents('老师我有点事，先走一步').endLesson).toBe(false);
    expect(resolveEndIntent('老师我有点事，先走一步', end)).toEqual({
      isEndIntent: true,
      reason: '决策模型判定学生意图为结束本次课堂（p=0.91）',
      source: 'decision',
    });

    // 词面认、判定不认：不算结束（比如只是在聊「这题到这儿」）
    const stay = precheckWith({ end_lesson_request: noul(0.3) });
    expect(resolveEndIntent('今天就到这儿了', stay)).toEqual({ isEndIntent: false, reason: '', source: 'decision' });
  });
});

describe('resolveSkipExplanationRequest（跳过讲解直接练/考）', () => {
  it('没有判定 → 词面匹配；有判定 → 以判定为准', () => {
    expect(resolveSkipExplanationRequest('别讲了，直接考我', null)).toEqual({ requested: true, source: 'pattern' });
    expect(resolveSkipExplanationRequest('别讲了，直接考我', legacyPrecheck)).toEqual({ requested: true, source: 'pattern' });
    expect(resolveSkipExplanationRequest('继续', null)).toEqual({ requested: false, source: 'pattern' });

    const skip = precheckWith({ skip_explanation_request: noul(0.92) });
    expect(resolveSkipExplanationRequest('这部分我熟，直接上题吧', skip)).toEqual({ requested: true, source: 'decision' });
    const stay = precheckWith({ skip_explanation_request: noul(0.2) });
    expect(resolveSkipExplanationRequest('别讲了，直接考我', stay)).toEqual({ requested: false, source: 'decision' });
  });
});

describe('resolveHelpRequest（需要帮助）', () => {
  it('没有判定 → 关键词路径，带命中的词（触发层还要过理解度读数）', () => {
    expect(resolveHelpRequest('这里我搞不懂', null)).toEqual({ requested: true, keyword: '不懂', source: 'pattern' });
    expect(resolveHelpRequest('这里我搞不懂', legacyPrecheck)).toEqual({ requested: true, keyword: '不懂', source: 'pattern' });
    expect(resolveHelpRequest('继续', null)).toMatchObject({ requested: false });
  });

  it('有判定 → 以判定为准，不再看关键词', () => {
    const help = precheckWith({ help_request: noul(0.8) });
    expect(resolveHelpRequest('这步卡住了，不知道从哪下手', help)).toEqual({ requested: true, keyword: null, source: 'decision' });
    const none = precheckWith({ help_request: noul(0.1) });
    expect(resolveHelpRequest('这里我搞不懂', none)).toEqual({ requested: false, keyword: null, source: 'decision' });
  });
});

describe('接线（源码守卫）', () => {
  const source = (file: string) => fs.readFileSync(path.join(__dirname, '..', file), 'utf-8');

  it('阶段视图与伴学触发改读裁决结果，不再各自调词面匹配', () => {
    // 阶段机：跳过请求由调用方按裁决来源定好
    expect(source('teaching-turn-phase.ts')).not.toContain('detectLearnerSkipRequest(');
    const visuals = source('teaching-turn-engine.visuals.ts');
    expect(visuals).toContain('const endIntent = resolveEndIntent(message, precheck)');
    expect(visuals).toContain('learnerSkipRequested: resolveSkipExplanationRequest(message, precheck).requested');
    // 伴学触发拿到本轮判定
    expect(source('teaching-turn-engine.ts')).toContain('peerTriggerService.shouldTrigger(session, teachingOutput, message, precheck)');
  });

  it('判定在进板书准备之前起跑；恢复续讲（没有学生新输入）不判', () => {
    const engine = source('teaching-turn-engine.ts');
    const start = engine.indexOf('const precheckPending = isResumeContinue ? null : startTurnPrecheck(');
    expect(start).toBeGreaterThan(0);
    expect(start).toBeLessThan(engine.indexOf('await prepareTurnBoardContext(boardCtx)'));
  });
});
