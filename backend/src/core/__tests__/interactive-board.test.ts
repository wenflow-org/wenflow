import {
  deriveInteractiveBoardSummary,
  evaluateSafeMathExpr,
  renderInteractiveBoardHtml,
  validateInteractiveBoard,
} from '../interactive-board';
import {
  hasRealInteractiveControls,
  normalizeVisualCanvasSpec,
  validateVisualCanvasHtml,
} from '../../skills/teaching-turn/visual-canvas-guard';
import { sanitizeInteractionMeta } from '../../routes/ai-teaching.routes.helpers';

describe('interactive-board/v1', () => {
  test('evaluateSafeMathExpr supports arithmetic, power, and whitelisted functions', () => {
    expect(evaluateSafeMathExpr('100 * (p / 60)^(-1.5)', { p: 60 })).toBeCloseTo(100, 6);
    expect(evaluateSafeMathExpr('max(10, sqrt(16) + round(2.6))', {})).toBe(10);
    expect(evaluateSafeMathExpr('abs(-5) + pow(2, 3)', {})).toBe(13);
  });

  test('evaluateSafeMathExpr rejects injection, unknown identifiers, and forbidden calls', () => {
    expect(evaluateSafeMathExpr('eval("1+1")', {})).toBeNull();
    expect(evaluateSafeMathExpr('window.location', {})).toBeNull();
    expect(evaluateSafeMathExpr('x + unknownVar', { x: 1 })).toBeNull();
    expect(evaluateSafeMathExpr('1 / 0', {})).toBeNull();
  });

  test('param-explorer validates, renders safe HTML, and passes visual-canvas guard', () => {
    const raw = {
      schema: 'interactive-board/v1',
      kind: 'param-explorer',
      title: '需求价格与总收益',
      controls: [
        { id: 'p', label: '价格', min: 20, max: 100, step: 2, value: 60, unit: '元' },
        { id: 'ed', label: '弹性', min: 0.5, max: 2.5, step: 0.1, value: 1.5 },
      ],
      outputs: [
        { id: 'q', label: '销量', expr: '100 * (p / 60)^(-ed)', precision: 1 },
        { id: 'tr', label: '总收益', expr: 'p * 100 * (p / 60)^(-ed)', precision: 0, unit: '元' },
      ],
      chart: { xControlId: 'p', yOutputId: 'tr', xLabel: '价格 P', yLabel: '总收益 TR' },
    };

    const validated = validateInteractiveBoard(raw);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;

    const html = renderInteractiveBoardHtml(validated.board);
    expect(validateVisualCanvasHtml(html)).toEqual({ ok: true });
    expect(hasRealInteractiveControls(html)).toBe(true);
    expect(deriveInteractiveBoardSummary(validated.board)).toContain('需求价格与总收益');

    const normalized = normalizeVisualCanvasSpec({ interactiveBoard: raw, mode: 'replace' });
    expect(normalized.reason).toBe('ok');
    expect(normalized.spec?.interactive).toBe(true);
    expect(normalized.spec?.interactiveBoard?.kind).toBe('param-explorer');
  });

  test('case-switcher validates and passes visual-canvas guard', () => {
    const raw = {
      schema: 'interactive-board/v1',
      kind: 'case-switcher',
      title: '不同工作负载对照',
      cases: [
        { id: 'cpu', label: 'CPU 密集', metrics: [{ label: '吞吐', value: '180 req/s', tone: 'accent' }], notes: ['线程超过核数后开销上升'] },
        { id: 'lock', label: '高锁竞争', metrics: [{ label: '吞吐', value: '95 req/s', tone: 'warm' }] },
      ],
    };

    const normalized = normalizeVisualCanvasSpec({ interactiveBoard: raw, mode: 'grow' });
    expect(normalized.reason).toBe('ok');
    expect(normalized.spec?.interactive).toBe(true);
    expect(normalized.spec?.interactiveBoard?.kind).toBe('case-switcher');
    expect(normalized.spec?.html).toContain('data-wf-case="cpu"');
  });

  test('step-stepper validates, renders safe HTML, and passes visual-canvas guard', () => {
    const raw = {
      schema: 'interactive-board/v1',
      kind: 'step-stepper',
      title: '二分查找推进过程',
      steps: [
        { id: 's1', label: '初始化区间', summary: '设左右边界覆盖整个有序数组', vars: [{ label: 'lo', value: '0' }, { label: 'hi', value: '7' }] },
        { id: 's2', label: '取中点比较', summary: '计算 mid 并缩小一半搜索空间', vars: [{ label: 'mid', value: '3' }] },
        { id: 's3', label: '命中目标', summary: '目标值与 mid 处元素相等' },
      ],
    };

    const normalized = normalizeVisualCanvasSpec({ interactiveBoard: raw, mode: 'replace' });
    expect(normalized.reason).toBe('ok');
    expect(normalized.spec?.interactive).toBe(true);
    expect(normalized.spec?.interactiveBoard?.kind).toBe('step-stepper');
    expect(normalized.spec?.html).toContain('data-wf-step="0"');
    expect(normalized.spec?.visualSummary).toContain('二分查找推进过程');
  });

  test('hypothesis-toggle validates, renders safe HTML, and passes visual-canvas guard', () => {
    const raw = {
      schema: 'interactive-board/v1',
      kind: 'hypothesis-toggle',
      title: '植物光合作用控制变量',
      toggles: [
        { id: 'light', label: '光照', defaultOn: true },
        { id: 'co2', label: '二氧化碳', defaultOn: false },
      ],
      outcomes: [
        { when: { light: true, co2: true }, metrics: [{ label: '产氧量', value: '高', tone: 'ok' }], observation: '气泡持续冒出' },
        { when: { light: true, co2: false }, metrics: [{ label: '产氧量', value: '极低', tone: 'warm' }], observation: '几乎无气泡' },
        { when: { light: false, co2: true }, metrics: [{ label: '产氧量', value: '0', tone: 'neutral' }], observation: '无气泡产生' },
      ],
    };

    const normalized = normalizeVisualCanvasSpec({ interactiveBoard: raw, mode: 'replace' });
    expect(normalized.reason).toBe('ok');
    expect(normalized.spec?.interactive).toBe(true);
    expect(normalized.spec?.interactiveBoard?.kind).toBe('hypothesis-toggle');
    expect(normalized.spec?.html).toContain('data-wf-toggle="light"');
    expect(normalized.spec?.visualSummary).toContain('植物光合作用控制变量');
  });

  test('criteria-matrix validates, renders safe HTML, and passes visual-canvas guard', () => {
    const raw = {
      schema: 'interactive-board/v1',
      kind: 'criteria-matrix',
      title: '教材尺度与日常说法对照',
      criteria: [
        { id: 'purpose', label: '有目的', hint: '是否带有明确育人意图' },
        { id: 'social', label: '社会活动', hint: '是否是制度化/社会性活动' },
      ],
      samples: [
        { id: 's1', label: 'A', text: '这孩子真没教育，见人也不打招呼。', cues: { purpose: '指日常礼貌习惯' } },
        { id: 's2', label: 'D', text: '动物园的科普展板也是一种教育。' },
      ],
      selfCheck: true,
    };

    const normalized = normalizeVisualCanvasSpec({ interactiveBoard: raw, mode: 'replace' });
    expect(normalized.reason).toBe('ok');
    expect(normalized.spec?.interactive).toBe(true);
    expect(normalized.spec?.interactiveBoard?.kind).toBe('criteria-matrix');
    expect(normalized.spec?.html).toContain('这孩子真没教育');
    expect(normalized.spec?.visualSummary).toContain('标尺-样本对照板');
  });

  test('text-anatomy validates, renders safe HTML, and passes visual-canvas guard', () => {
    const raw = {
      schema: 'interactive-board/v1',
      kind: 'text-anatomy',
      title: '题干里的已知事件与待求事件',
      roles: [
        { id: 'given', label: '已知条件', tone: 'accent' },
        { id: 'target', label: '待求目标', tone: 'warm' },
      ],
      blocks: [
        {
          id: 'b1',
          heading: '第 1 条',
          segments: [
            { text: '在' },
            { text: '检测呈阳性', roleId: 'given' },
            { text: '的前提下，求' },
            { text: '真正患病的概率', roleId: 'target' },
          ],
        },
      ],
    };

    const normalized = normalizeVisualCanvasSpec({ interactiveBoard: raw, mode: 'replace' });
    expect(normalized.reason).toBe('ok');
    expect(normalized.spec?.interactive).toBe(true);
    expect(normalized.spec?.interactiveBoard?.kind).toBe('text-anatomy');
    expect(normalized.spec?.html).toContain('检测呈阳性');
    expect(normalized.spec?.visualSummary).toContain('原文/结构解剖板');
  });

  test('sanitizeInteractionMeta keeps and cleans boardState without requiring numeric keys', () => {
    const meta = sanitizeInteractionMeta({
      boardState: '  「需求曲线」拖动\n价格=40，\t总收益:6500  ',
    });
    expect(meta).toEqual({ boardState: '「需求曲线」拖动 价格=40， 总收益:6500' });
    expect(sanitizeInteractionMeta({ boardState: 'x'.repeat(400) })?.boardState?.length).toBe(280);
  });

  test('viewpoint-clash validates 2 sides, renders safe HTML, and rejects 1-side cards', () => {
    const valid = {
      schema: 'interactive-board/v1',
      kind: 'viewpoint-clash',
      title: '本原争鸣',
      question: '哪一条证据能击穿其中一方？',
      sides: [
        { id: 'water', label: '观点甲：水', stance: '万物来自水。', reasons: ['生命离不开水', '水有三态'] },
        { id: 'apeiron', label: '观点乙：无定', stance: '本原无固定形态。', reasons: ['单一元素难生对立'] },
      ],
    };
    const normalized = normalizeVisualCanvasSpec({ interactiveBoard: valid, mode: 'replace' });
    expect(normalized.reason).toBe('ok');
    expect(normalized.spec?.interactive).toBe(true);
    expect(normalized.spec?.interactiveBoard?.kind).toBe('viewpoint-clash');
    expect(normalized.spec?.html).toContain('观点甲：水');
    expect(normalized.spec?.visualSummary).toContain('双观点交锋卡');

    const bad = { ...valid, sides: [valid.sides[0]] };
    expect(validateInteractiveBoard(bad)).toEqual({ ok: false, reason: 'interactive-board-bad-sides' });
  });
});
