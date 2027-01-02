/**
 * D1 生成端接线：applyTurnVisualsPipeline → designVisualCanvasBoard 的 knowledgeRefs 来源。
 *
 * 规则：只从 context.taskKcs 取「kcId + truthCard.truthCardVersion」都非空的可信标识；
 * 缺 truthCardVersion / 空 kcId 的不传（不编造）；无非空结果时不带 knowledgeRefs 字段（旧调用行为不变）。
 */
const mockDesignVisualCanvasBoard = jest.fn();
const mockDesignBoard = jest.fn();

jest.mock('../teaching-board-design.service', () => ({
  designBoard: (...args: unknown[]) => mockDesignBoard(...args),
  designVisualCanvasBoard: (...args: unknown[]) => mockDesignVisualCanvasBoard(...args),
  isVisualCanvasBoardEnabled: () => process.env.BOARD_VISUAL_CANVAS === '1',
  isLegacyHtmlBoardEnabled: () => process.env.BOARD_LEGACY_HTML_ENABLED === '1',
}));
jest.mock('../../../utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { applyTurnVisualsPipeline } from '../teaching-turn-engine.visuals';
import type { TeachingTurnVisualsContext } from '../teaching-turn-engine.types';

function makeCtx(context: Record<string, unknown>): TeachingTurnVisualsContext {
  const now = Date.now();
  const reply = '我们把它放到几条轴上看看。';
  const teachingOutput = { reply, analysis: {}, knowledge: { points: [] }, control: {}, pedagogy: { strategies: [] } };
  return {
    sessionId: 'sess-refs',
    session: { id: 'sess-refs', userId: 'u1', taskId: 'task-1', subject: '心理学', topic: '归因', messages: [] },
    message: '为什么同一件事会有两套归因？',
    options: {},
    context,
    updatedMessages: [
      { role: 'assistant', content: '上一轮老师的话。', timestamp: new Date(now - 60_000).toISOString() },
      { role: 'user', content: '为什么同一件事会有两套归因？', timestamp: new Date(now - 30_000).toISOString() },
    ],
    previousTeachingState: {},
    sessionArtifacts: { board: null },
    lessonContract: {},
    teachingOutput,
    effectiveTeachingOutput: teachingOutput,
    assistantMessage: { role: 'assistant', content: reply, timestamp: new Date(now).toISOString() },
    boardDesignFailures: 0,
    boardDesignAttempts: 0,
    phaseView: null,
    completionReady: false,
    isResumeContinue: false,
    opportunityForTurn: null,
    deferWholeStructureFigure: null,
    visualOpportunity: null,
    nextStageDecision: {},
    turnInput: {},
    deliveredSupplement: null,
    narratedReply: null,
    isFirstTurnOfTask: true,
    boardViewForTurn: (source) => source,
    board: null,
    boardForTurn: null,
  } as unknown as TeachingTurnVisualsContext;
}

const BASE_CONTEXT = {
  taskTitle: '同一件事，两套归因',
  taskDescription: '同一件事为什么会有两套归因？',
  taskType: 'diagnose',
};

const originalVisualCanvas = process.env.BOARD_VISUAL_CANVAS;
const originalLegacyHtml = process.env.BOARD_LEGACY_HTML_ENABLED;

beforeEach(() => {
  process.env.BOARD_VISUAL_CANVAS = '1';
  delete process.env.BOARD_LEGACY_HTML_ENABLED;
  mockDesignVisualCanvasBoard.mockReset();
  mockDesignBoard.mockReset();
  mockDesignBoard.mockResolvedValue({ figure: null, reason: 'not-needed' });
  mockDesignVisualCanvasBoard.mockResolvedValue({ outcome: 'keep', reason: 'd1-test-keep' });
});

afterAll(() => {
  if (originalVisualCanvas === undefined) delete process.env.BOARD_VISUAL_CANVAS;
  else process.env.BOARD_VISUAL_CANVAS = originalVisualCanvas;
  if (originalLegacyHtml === undefined) delete process.env.BOARD_LEGACY_HTML_ENABLED;
  else process.env.BOARD_LEGACY_HTML_ENABLED = originalLegacyHtml;
});

describe('D1 引擎接线：taskKcs → knowledgeRefs', () => {
  it('有 truthCard 的 taskKc → 传 knowledgeRefs（kcId + truthCardVersion）；缺版本/空 kcId/重复的不传', async () => {
    const ctx = makeCtx({
      ...BASE_CONTEXT,
      taskKcs: [
        { kcId: 'kc-1a', name: '归因', taxonomy: 'conceptual', truthCard: { truthCardVersion: 'truthCard/v1@2026-12-17.1' } },
        { kcId: 'kc-1a', name: '归因', taxonomy: 'conceptual', truthCard: { truthCardVersion: 'truthCard/v1@2026-12-17.1' } },
        { kcId: 'kc-2b', name: '无卡', taxonomy: 'conceptual' },
        { kcId: 'kc-3c', name: '空版本', taxonomy: 'conceptual', truthCard: { truthCardVersion: '   ' } },
        { kcId: '  ', name: '空 id', taxonomy: 'conceptual', truthCard: { truthCardVersion: 'truthCard/v1@2026-12-18.1' } },
        { kcId: 'kc-4d', name: '第二张卡', taxonomy: 'conceptual', truthCard: { truthCardVersion: 'truthCard/v1@2026-12-19.1' } },
      ],
    });
    await applyTurnVisualsPipeline(ctx);
    expect(mockDesignVisualCanvasBoard).toHaveBeenCalledTimes(1);
    const request = mockDesignVisualCanvasBoard.mock.calls[0][0] as Record<string, unknown>;
    expect(request.knowledgeRefs).toEqual([
      { kcId: 'kc-1a', truthCardVersion: 'truthCard/v1@2026-12-17.1' },
      { kcId: 'kc-4d', truthCardVersion: 'truthCard/v1@2026-12-19.1' },
    ]);
    expect(mockDesignVisualCanvasBoard.mock.calls[0][1]).toEqual({ userId: 'u1', sessionId: 'sess-refs', taskId: 'task-1' });
    // 设计返回 keep → 不落板；这条用例只验证入参接线。
    expect(ctx.board).toBeNull();
  });

  it('默认关闭 Legacy HTML：context.taskKcs 为空/缺失 → 跳过 LLM 调用（0 次）', async () => {
    await applyTurnVisualsPipeline(makeCtx({ ...BASE_CONTEXT, taskKcs: [] }));
    expect(mockDesignVisualCanvasBoard).toHaveBeenCalledTimes(0);

    await applyTurnVisualsPipeline(makeCtx({ ...BASE_CONTEXT }));
    expect(mockDesignVisualCanvasBoard).toHaveBeenCalledTimes(0);
  });

  it('显式开启 BOARD_LEGACY_HTML_ENABLED=1：context.taskKcs 为空/缺失 → 保留 legacy 行为且不带 knowledgeRefs 字段', async () => {
    process.env.BOARD_LEGACY_HTML_ENABLED = '1';
    await applyTurnVisualsPipeline(makeCtx({ ...BASE_CONTEXT, taskKcs: [] }));
    expect(mockDesignVisualCanvasBoard).toHaveBeenCalledTimes(1);
    const request = mockDesignVisualCanvasBoard.mock.calls[0][0] as Record<string, unknown>;
    expect('knowledgeRefs' in request).toBe(false);

    mockDesignVisualCanvasBoard.mockClear();
    await applyTurnVisualsPipeline(makeCtx({ ...BASE_CONTEXT }));
    expect(mockDesignVisualCanvasBoard).toHaveBeenCalledTimes(1);
    const requestNoTaskKcs = mockDesignVisualCanvasBoard.mock.calls[0][0] as Record<string, unknown>;
    expect('knowledgeRefs' in requestNoTaskKcs).toBe(false);
  });

  it('taskKcs 全是没有 truthCardVersion 的 KC → 默认跳过 Legacy HTML；开启开关后不传 knowledgeRefs（不编造版本）', async () => {
    const kcsWithoutVersion = [
      { kcId: 'kc-1a', name: '归因', taxonomy: 'conceptual' },
      { kcId: 'kc-2b', name: '空版本', taxonomy: 'conceptual', truthCard: { truthCardVersion: '' } },
      { kcId: 'kc-3c', name: 'null 卡', taxonomy: 'conceptual', truthCard: null },
    ];
    await applyTurnVisualsPipeline(makeCtx({ ...BASE_CONTEXT, taskKcs: kcsWithoutVersion }));
    expect(mockDesignVisualCanvasBoard).toHaveBeenCalledTimes(0);

    process.env.BOARD_LEGACY_HTML_ENABLED = '1';
    await applyTurnVisualsPipeline(makeCtx({ ...BASE_CONTEXT, taskKcs: kcsWithoutVersion }));
    expect(mockDesignVisualCanvasBoard).toHaveBeenCalledTimes(1);
    const request = mockDesignVisualCanvasBoard.mock.calls[0][0] as Record<string, unknown>;
    expect('knowledgeRefs' in request).toBe(false);
  });
});
