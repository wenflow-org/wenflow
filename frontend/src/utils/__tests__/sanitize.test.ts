/**
 * sanitize.ts 回归测试 —— 全站 AI 内容 XSS 收敛的唯一入口（V2GoalConversation/V2LearningPage 聊天气泡）。
 * 此前零覆盖：DOMPurify 配置与 markdown-it 行为的交互很微妙，一次依赖升级或配置调整
 * 就可能静默破坏防线而无任何报警。
 *
 * 断言策略：用 DOMParser 解析输出后查询「活节点/活属性」——
 * 转义后的可见文本（如 &lt;script&gt;）不算注入，字符串包含检查会误报。
 */
import { describe, expect, it } from 'vitest';
import { normalizeLooseBoldMarkers, renderAiMessageHtml, renderAiMessageHtmlWithMermaid } from '../sanitize';

function doc(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/** 输出中所有真实 <a> 的 href 列表 */
function liveHrefs(html: string): string[] {
  return Array.from(doc(html).querySelectorAll('a'))
    .map((a) => a.getAttribute('href') || '');
}

describe('renderAiMessageHtml 安全回归', () => {
  it('原始 <script> 不产生可执行节点，仅转义为可见文本', () => {
    const out = renderAiMessageHtml('<script>alert(1)</script>');
    expect(doc(out).querySelector('script')).toBeNull();
    expect(out).toContain('&lt;script&gt;');
  });

  it('markdown 链接的 javascript: 协议不会成为任何活链接的 href', () => {
    const out = renderAiMessageHtml('[点我](javascript:alert(1))');
    // markdown-it validateLink 拒绝后保留字面文本，不生成 <a>
    expect(liveHrefs(out).some((h) => /^javascript:/i.test(h))).toBe(false);
    expect(doc(out).querySelectorAll('a').length).toBe(0);
    expect(out).toContain('点我');
  });

  it('vbscript:/data:text/html 协议同样不生成活链接', () => {
    const out1 = renderAiMessageHtml('[a](vbscript:msgbox(1))');
    const out2 = renderAiMessageHtml('[b](DATA:text/html;base64,PHNjcmlwdD4=)');
    expect(liveHrefs(out1).some((h) => /^vbscript:/i.test(h))).toBe(false);
    expect(liveHrefs(out2).some((h) => /^data:text\/html/i.test(h))).toBe(false);
  });

  it('原始 <img onerror> 整体转义，无活 img 节点', () => {
    const out = renderAiMessageHtml('<img src="x" onerror="alert(1)">');
    expect(doc(out).querySelector('img')).toBeNull();
    expect(out).toContain('&lt;img');
  });

  it('原始标签上的 onclick/style/srcset/data-* 属性不存在于任何活节点', () => {
    const out = renderAiMessageHtml('<a href="https://example.com" onclick="alert(1)" style="position:fixed" srcset="x 2x" data-payload="p">x</a>');
    const d = doc(out);
    expect(d.querySelector('[onclick]')).toBeNull();
    expect(d.querySelector('[style]')).toBeNull();
    expect(d.querySelector('[srcset]')).toBeNull();
    expect(d.querySelector('[data-payload]')).toBeNull();
  });

  it('iframe/object/embed/form/input 等危险标签无活节点', () => {
    const out = renderAiMessageHtml([
      '<iframe src="https://evil.example"></iframe>',
      '<object data="x"></object>',
      '<embed src="x">',
      '<form action="x"><input type="text"></form>'
    ].join('\n'));
    const d = doc(out);
    expect(d.querySelector('iframe, object, embed, form, input')).toBeNull();
  });

  it('svg/math/foreignObject 无活节点（mathMl profile 不放行注入）', () => {
    const out = renderAiMessageHtml('<svg><script>alert(1)</script></svg><math><mtext><foreignObject>x</foreignObject></mtext></math>');
    const d = doc(out);
    expect(d.querySelector('svg, math, mtext, foreignObject')).toBeNull();
  });
});

describe('renderAiMessageHtml 功能存活', () => {
  it('基本 markdown 正常渲染：加粗/代码/列表/安全链接', () => {
    const out = renderAiMessageHtml('**重点** 与 `code`\n\n- 条目一\n\n[文档](https://example.com/docs)');
    expect(out).toContain('<strong>重点</strong>');
    expect(out).toContain('<code>code</code>');
    expect(out).toContain('<li>条目一</li>');
    expect(liveHrefs(out)).toContain('https://example.com/docs');
  });

  it('普通 https 图片正常渲染', () => {
    const out = renderAiMessageHtml('![示意图](https://cdn.example.com/a.png)');
    const img = doc(out).querySelector('img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('https://cdn.example.com/a.png');
  });

  it('空输入与 null 安全', () => {
    expect(renderAiMessageHtml('')).toBe('');
    expect(renderAiMessageHtml(null)).toBe('');
    expect(renderAiMessageHtml(undefined)).toBe('');
  });

  it('普通消息面保留 mermaid 代码块（没有运行器，不能变成裸 div）', () => {
    const out = renderAiMessageHtml('```mermaid\nflowchart TD\n  A --> B\n```');
    expect(doc(out).querySelector('pre code.language-mermaid')).not.toBeNull();
    expect(doc(out).querySelector('.mermaid')).toBeNull();
  });

  it('课堂专用渲染把 mermaid 变成占位并修正括号标签', () => {
    const out = renderAiMessageHtmlWithMermaid('```mermaid\nflowchart TD\n  B[pd.read_excel(路径)] --> C[df.columns]\n```');
    const placeholder = doc(out).querySelector('.mermaid');
    expect(placeholder).not.toBeNull();
    expect(placeholder?.textContent).toContain('B["pd.read_excel(路径)"]');
    expect(doc(out).querySelector('pre code.language-mermaid')).toBeNull();
  });

  it('课堂专用渲染自动为多段回复末尾的提问/行动段标记 .wf-turn-ask', () => {
    const out = renderAiMessageHtmlWithMermaid('这一步抓得准，**第一问才是分歧的根**。\n\n用一句话说清：三派最根本的分歧卡在哪一问上？');
    const ask = doc(out).querySelector('p.wf-turn-ask');
    expect(ask).not.toBeNull();
    expect(ask?.textContent).toContain('哪一问上');

    // 单段短问不加框，纯陈述结尾也不加框
    const single = renderAiMessageHtmlWithMermaid('你觉得这一步对吗？');
    expect(doc(single).querySelector('p.wf-turn-ask')).toBeNull();

    const plainEnd = renderAiMessageHtmlWithMermaid('第一段解释。\n\n今天先收在这里，下节课继续。');
    expect(doc(plainEnd).querySelector('p.wf-turn-ask')).toBeNull();
  });

  it('R19：中文句末标点收尾的加粗后紧跟汉字时仍正常渲染（不露 **）', () => {
    const out = renderAiMessageHtml('前面那**问题从「做什么」变成了「凭什么知道」。**接下来我们看例子。');
    expect(doc(out).querySelector('strong')?.textContent).toBe('问题从「做什么」变成了「凭什么知道」。');
    expect(doc(out).body.textContent).not.toContain('**');
    const withMermaid = renderAiMessageHtmlWithMermaid('前面那**问题从「做什么」变成了「凭什么知道」。**接下来我们看例子。');
    expect(doc(withMermaid).querySelector('strong')?.textContent).toContain('凭什么知道');
  });

  /* 2026-12-23 用户走查：模型常在标记内侧打空格（`** 先比时间**`、`** 一样，就回 304**`），
     整对星号原样漏给学员。规整只收内侧空白，不动代码块与其余 markdown。 */
  it('加粗标记内侧有多余空白时收掉，字面星号不再上屏', () => {
    for (const raw of ['** 先比时间** 再看这一组', '** 一样，就回 304**', '这里的 ** 注意 ** 是重点', '**要点：** 先看时间']) {
      const out = renderAiMessageHtml(raw);
      expect(doc(out).body.textContent, raw).not.toContain('**');
      expect(doc(out).querySelector('strong'), raw).not.toBeNull();
    }
    // 纯文本里的单星号（非成对）保持原样，不误伤
    expect(doc(renderAiMessageHtml('乘号写作 2 * 3，不构成加粗')).body.textContent).toContain('2 * 3');
  });

  it('规整不碰行内代码与代码块里的星号', () => {
    const raw = '先看 `a ** b` 这个式子。\n\n```\nlet x = a ** 2\n\nlet y = c ** 3\n```';
    const normalized = normalizeLooseBoldMarkers(raw);
    expect(normalized).toContain('a ** b');
    expect(normalized).toContain('a ** 2');
    expect(normalized).toContain('c ** 3');
  });
});
