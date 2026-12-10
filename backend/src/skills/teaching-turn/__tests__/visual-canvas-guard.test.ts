import { normalizeVisualCanvasSpec, validateVisualCanvasHtml } from '../visual-canvas-guard';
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
      if (!check.ok) expect(check.reason).toBe(expected);
    }
  });
});
