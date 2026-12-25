/**
 * 判分上下文（2026-12-08）：简答复核必须带着本课材料/板书口径判，不能只拿题干盲判。
 *
 * 病根：裁判只看「题干 + 一句焦点提示」时，遇到以本课既定口径为前提的简答
 * （「按刚锁的那套判断」「对着板上两栏说」）只能退回通用教材口径——
 * 同一道题老师认为对、裁判判错，反馈与判分就此打架。
 */
import { buildJudgeContext, judgeShortAnswerByRubricModel } from '../teaching-checkpoint';
import { describeBoardForTeacher } from '../board-state';

const BASE_STATE = {
  sessionArtifacts: {
    lessonContract: {
      version: 1,
      coreKcs: [
        { kcId: 'kc-1', name: '匹配公开成果与驱动性问题' },
        { kcId: 'kc-2', name: '检验问题成果在新水点的咬合' },
      ],
    },
    board: {
      taskId: 't1',
      revision: 3,
      figure: {
        kind: 'matrix',
        stage: 'revealed',
        conceal: 'full',
        slots: 0,
        fullSpec: {
          title: '两处水点对照',
          rows: [
            { label: '生态池（原设计）', sub: '同一组指标：水温、pH、溶解氧' },
            { label: '食堂排水口旁', sub: '间歇性排放，有时有水有时没水' },
          ],
        },
      },
    },
    pathBackgroundContext: {
      teachingGuidance: { taskMaterial: '三个固定取水点，连续多日测同一组指标' },
    },
  },
};

describe('buildJudgeContext：把课堂口径喂给裁判', () => {
  it('带板书时给出板面口径（与老师看到的是同一份描述）', () => {
    const ctx = buildJudgeContext(BASE_STATE);
    expect(ctx?.board).toBeTruthy();
    expect(ctx?.board).toContain('食堂排水口旁');
    // 与老师侧同一份描述，避免两套说法
    expect(ctx?.board).toBe(describeBoardForTeacher(BASE_STATE.sessionArtifacts.board as never));
  });

  it('带本课材料与核心 KC 名单', () => {
    const ctx = buildJudgeContext(BASE_STATE);
    expect(ctx?.material).toContain('三个固定取水点');
    expect(ctx?.lessonFocus).toContain('匹配公开成果与驱动性问题');
  });

  /**
   * 2026-12-08 实测修正：真实会话的 pathBackgroundContext 里**没有** taskMaterial 字段，
   * 材料实际落在 taskIntent.taskDescription / acceptanceCriteria。只认 taskMaterial 会永远取空。
   */
  it('材料从 taskIntent.taskDescription / acceptanceCriteria 取（真实会话形态）', () => {
    const ctx = buildJudgeContext({
      sessionArtifacts: {
        pathBackgroundContext: {
          taskIntent: {
            taskDescription: '把上一轮写出的驱动性问题套到食堂排水口旁，判断是否还咬得住。',
            acceptanceCriteria: '指出成立的部分与松动部分各一处。',
          },
        },
      },
    });
    expect(ctx?.material).toContain('食堂排水口旁');
    expect(ctx?.material).toContain('松动部分');
  });

  it('无板书时不把「本任务暂无板书」那句指令喂给裁判', () => {
    const ctx = buildJudgeContext({
      sessionArtifacts: { lessonContract: BASE_STATE.sessionArtifacts.lessonContract },
    });
    expect(ctx?.board).toBeUndefined();
    expect(ctx?.lessonFocus).toBeTruthy();
  });

  it('上下文全空 → 返回 null（裁判按题干与常识判）', () => {
    expect(buildJudgeContext({})).toBeNull();
    expect(buildJudgeContext(null)).toBeNull();
  });

  it('材料超长时截断，避免把整篇教材塞进判分请求', () => {
    const ctx = buildJudgeContext({
      sessionArtifacts: { pathBackgroundContext: { teachingGuidance: { taskMaterial: '甲'.repeat(9000) } } },
    });
    expect(ctx?.material!.length).toBeLessThanOrEqual(4000);
  });

  /**
   * 2026-12-23 用户走查：验收判据（truthCard.criteria）从学员可见的 acceptanceCriteria 移出后，
   * 判分不能因此失去本课口径——它改由 taskIntent.kcCriteria 进 ctx.criteria。
   */
  it('内部判分判据走 taskIntent.kcCriteria，进 ctx.criteria 而不混进材料', () => {
    const ctx = buildJudgeContext({
      sessionArtifacts: {
        pathBackgroundContext: {
          taskIntent: {
            taskDescription: '对照四组响应头判断浏览器这次发不发请求。',
            kcCriteria: [
              { id: 'kc-1a.c1', text: '能由 max-age 与响应/访问时刻算出本地副本的当前年龄' },
              { id: 'kc-1b.c1', text: '能指出条件请求头来自本地副本的 ETag 与 Last-Modified' },
            ],
          },
        },
      },
    });
    expect(ctx?.criteria).toEqual([
      '能由 max-age 与响应/访问时刻算出本地副本的当前年龄',
      '能指出条件请求头来自本地副本的 ETag 与 Last-Modified',
    ]);
    expect(ctx?.material).toContain('对照四组响应头');
    expect(ctx?.material).not.toContain('max-age');
  });
});

describe('judgeShortAnswerByRubricModel：带上下文判定', () => {
  it('本课口径随请求下发（lessonContext），且口径优先于通用常识', async () => {
    const judgeCall = jest.fn().mockResolvedValue('{"passed": true, "reason": "按本课口径答对"}');
    const ctx = buildJudgeContext(BASE_STATE);
    const result = await judgeShortAnswerByRubricModel(
      { question: '对着板上两栏，缺了「同一组指标」哪一步就立不住？', expectedKeywords: [] },
      { answerText: '两个水点测的东西不一样，数据横向比不了。' },
      { judgedBy: 'code', passed: false, detail: '占位', keywordMatchDisabled: true },
      judgeCall,
      ctx,
    );

    expect(result?.judgedBy).toBe('model-rubric');
    const payload = JSON.parse(String(judgeCall.mock.calls[0][0][1].content));
    expect(payload.lessonContext.taskMaterial).toContain('三个固定取水点');
    expect(payload.lessonContext.board).toContain('同一组指标');
    expect(payload.lessonContext.confirmedFocus).toContain('匹配公开成果');
    expect(payload.question).toContain('同一组指标');
  });

  it('无上下文时不塞 lessonContext（保持纯题干判定）', async () => {
    const judgeCall = jest.fn().mockResolvedValue('{"passed": true, "reason": "答对"}');
    await judgeShortAnswerByRubricModel(
      { question: '为什么边界条件不能写反？', expectedKeywords: [] },
      { answerText: '写反会导致无法终止。' },
      { judgedBy: 'code', passed: false, detail: '占位', keywordMatchDisabled: true },
      judgeCall,
      null,
    );
    const payload = JSON.parse(String(judgeCall.mock.calls[0][0][1].content));
    expect(payload.lessonContext).toBeNull();
  });
});
