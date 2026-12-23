import { auditVisualCanvasGeometry, normalizeVisualCanvasSpec, validateVisualCanvasHtml } from '../visual-canvas-guard';
import { normalizeTeachingFigureForProbe } from '../index';
import { openBoard, boardPromptInputForTeacher, buildBoardFigureAttachment } from '../../../services/ai-teaching/board-state';

describe('visual-canvas-guard & board-state integration', () => {
  it('accepts clean semantic SVG visual canvas and normalizes through probe entry', () => {
    const html = `<div class="wf-canvas"><svg viewBox="0 0 680 320" style="width:100%;height:auto;display:block"><circle cx="340" cy="160" r="120" fill="none" stroke="var(--wf-accent)" /><text x="340" y="160">己</text></svg></div>`;
    const res = normalizeTeachingFigureForProbe({
      kind: 'visual-canvas',
      spec: {
        title: '《差序格局》水波纹同心圆',
        visualSummary: '以「己」为圆心，向外依次展开亲属圈、熟人圈与走廊/公家外圈，虚线标出公私界线。',
        interactive: false,
        mode: 'replace',
        html,
      },
    });
    expect(res.reason).toBe('ok');
    expect(res.figure?.kind).toBe('visual-canvas');
    expect(res.figure?.engine).toBe('visual-canvas');

    const board = openBoard('task-1', res.figure!, { conceal: 'none' });
    const promptInput = boardPromptInputForTeacher(board);
    expect(promptInput.boardPresent).toBe(true);
    expect(promptInput.boardContext).toContain('以「己」为圆心');
    expect(promptInput.boardContext).not.toContain('<svg');

    const attachment = buildBoardFigureAttachment(board, [], 'earth');
    expect(attachment?.figures[0].engine).toBe('visual-canvas');
    expect(attachment?.figures[0].kind).toBe('visual-canvas');
  });

  it('allows restrained range slider interactive canvas', () => {
    const html = `<div><svg viewBox="0 0 600 240"><circle cx="300" cy="120" r="60" /></svg><input type="range" min="0" max="100" value="50" /><script>document.querySelector('input').addEventListener('input', () => {});</script></div>`;
    const result = normalizeVisualCanvasSpec({
      title: '公私界线滑动演示',
      visualSummary: '拖动底部滑块移动界线位置，观察走廊归属变化。',
      html,
    });
    expect(result.spec).not.toBeNull();
    expect(result.spec?.interactive).toBe(true);
  });

  it('does not trust self-reported interactive without real controls', () => {
    const result = normalizeVisualCanvasSpec({
      title: '静态三轴图',
      visualSummary: '模型自称可拖动，但 HTML 里没有任何控件。',
      interactive: true,
      html: '<div class="wf-canvas"><svg viewBox="0 0 600 240"><circle cx="120" cy="120" r="40" /><circle cx="480" cy="120" r="40" /></svg></div>',
    });
    expect(result.spec).not.toBeNull();
    expect(result.spec?.interactive).toBe(false);
  });

  it('does not call a static button or script-only canvas interactive', () => {
    const buttonOnly = normalizeVisualCanvasSpec({
      title: '静态按钮',
      html: '<div><button>切换视角</button><svg viewBox="0 0 600 240"><circle cx="300" cy="120" r="40" /></svg></div>',
    });
    const scriptOnly = normalizeVisualCanvasSpec({
      title: '脚本绘制',
      html: '<div><script>document.body.dataset.ready="1";</script><svg viewBox="0 0 600 240"><circle cx="300" cy="120" r="40" /></svg></div>',
    });
    expect(buttonOnly.spec?.interactive).toBe(false);
    expect(scriptOnly.spec?.interactive).toBe(false);
  });

  it('rejects external URLs, network APIs, host escape, storage access, and text quiz inputs', () => {
    const cases: Array<[string, string]> = [
      ['external-url', '<div><img src="https://evil.example/a.png" /><svg></svg></div>'],
      ['network-api', '<div><svg><circle r="10"/></svg><script>fetch("/api/secret")</script></div>'],
      ['host-escape', '<div><svg><circle r="10"/></svg><script>window.top.location = "x"</script></div>'],
      ['storage-access', '<div><svg><circle r="10"/></svg><script>console.log(document.cookie)</script></div>'],
      ['forbidden-tag', '<div><iframe src="about:blank"></iframe><svg><circle r="10"/></svg></div>'],
      ['text-input-quiz', '<div><svg><circle r="10"/></svg><input type="text" placeholder="填空" /></div>'],
    ];
    for (const [expected, html] of cases) {
      const check = validateVisualCanvasHtml(html);
      expect(check.ok).toBe(false);
      // 先收窄判别联合（strictNullChecks=false 下 `!check.ok` 不触发收窄）
      if (check.ok === false) expect(check.reason).toBe(expected);
    }
  });

  it('detects SVG text overflowing its enclosing rect or clipping viewBox', () => {
    const overflowHtml = `<div><svg viewBox="0 0 680 320">
      <rect x="460" y="210" width="160" height="56" rx="8" />
      <text x="540" y="242" text-anchor="middle" font-size="14">边界靠什么定·秩序靠什么维持</text>
    </svg></div>`;
    const issues = auditVisualCanvasGeometry(overflowHtml);
    expect(issues.some((i) => i.code === 'svg-text-overflow-rect')).toBe(true);

    const cleanHtml = `<div><svg viewBox="0 0 680 320">
      <rect x="440" y="210" width="200" height="56" rx="8" />
      <text x="540" y="242" text-anchor="middle" font-size="13">明确边界</text>
    </svg></div>`;
    expect(auditVisualCanvasGeometry(cleanHtml)).toEqual([]);
  });

  it('detects annotation path crossing label text, but not a label sitting above a line', () => {
    // 2026-12-11 实跑 rev1：虚线括号 M110 178 Q300 195 450 178 正好从 y=192 的标签中间穿过。
    const crossingHtml = `<div><svg viewBox="0 0 680 220">
      <text x="280" y="192" font-size="11" text-anchor="middle">第2列与第1列成比例：不是主元列</text>
      <path d="M110 178 Q 300 195 450 178" fill="none" stroke="var(--wf-warm)" stroke-dasharray="4 4" />
    </svg></div>`;
    const issues = auditVisualCanvasGeometry(crossingHtml);
    expect(issues.some((i) => i.code === 'svg-path-overlaps-text')).toBe(true);

    // 正常做法：箭头线在 y=49，标签在 y=42（字底约 44.75），不应误报。
    const cleanHtml = `<div><svg viewBox="0 0 680 220">
      <line x1="150" y1="49" x2="520" y2="49" stroke="var(--wf-accent)" />
      <text x="335" y="42" font-size="11" text-anchor="middle">x₂=1</text>
    </svg></div>`;
    expect(auditVisualCanvasGeometry(cleanHtml)).toEqual([]);
  });

  it('detects overlapping text pills, but not two separated pills', () => {
    // 2026-12-11 Git 实跑 rev2：两个 origin/main 标签胶囊 x=515..645 与 x=605..735 压叠 40px。
    const overlapHtml = `<div><svg viewBox="0 0 760 400">
      <rect x="515" y="38" width="130" height="24" rx="12" />
      <text x="580" y="54" text-anchor="middle" font-size="12">origin/main</text>
      <rect x="605" y="38" width="130" height="24" rx="12" />
      <text x="670" y="54" text-anchor="middle" font-size="12">origin/main?</text>
    </svg></div>`;
    const issues = auditVisualCanvasGeometry(overlapHtml);
    expect(issues.some((i) => i.code === 'svg-label-overlap')).toBe(true);

    const cleanHtml = `<div><svg viewBox="0 0 760 400">
      <rect x="515" y="38" width="130" height="24" rx="12" />
      <text x="580" y="54" text-anchor="middle" font-size="12">origin/main</text>
      <rect x="650" y="38" width="100" height="24" rx="12" />
      <text x="700" y="54" text-anchor="middle" font-size="12">origin/main?</text>
    </svg></div>`;
    expect(auditVisualCanvasGeometry(cleanHtml)).toEqual([]);
  });
});
