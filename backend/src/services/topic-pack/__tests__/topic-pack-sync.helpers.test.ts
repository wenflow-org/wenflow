/**
 * 三源同步的纯函数单测：MCP 返回体取文本 + 按标题切分。
 * 网络/落盘部分由集成测试覆盖（sync-local-dir / sync-mcp 的 IO 分支）。
 */
import { extractMcpText, splitMcpDocument } from '../topic-pack-sync.service';

describe('topic-pack 同步纯函数', () => {
  describe('extractMcpText', () => {
    it('拼接 content[].text', () => {
      const text = extractMcpText({
        isError: false,
        content: [{ type: 'text', text: '第一章' }, { type: 'text', text: '第二章' }],
      });
      expect(text).toBe('第一章\n\n第二章');
    });

    it('裸字符串原样返回（trim 由调用方负责）', () => {
      expect(extractMcpText('  正文  ')).toBe('  正文  ');
      expect(extractMcpText('正文')).toBe('正文');
    });

    it('structuredContent 回落为 JSON', () => {
      const text = extractMcpText({ structuredContent: { chapters: ['a'] } });
      expect(text).toContain('chapters');
    });

    it('嵌套 data 递归取文本', () => {
      const text = extractMcpText({ data: { content: [{ text: '深层' }] } });
      expect(text).toBe('深层');
    });

    it('空值返回空串', () => {
      expect(extractMcpText(null)).toBe('');
      expect(extractMcpText({})).toBe('');
    });
  });

  describe('splitMcpDocument', () => {
    it('按一级/二级标题切分为多份，每份都带 H1', () => {
      const text = ['# 第一章 函数', '内容 A', '## 1.1 定义', '内容 B', '# 第二章 图像', '内容 C'].join('\n');
      const docs = splitMcpDocument('二次函数', text);
      expect(docs.length).toBe(3);
      expect(docs[0].title).toBe('第一章 函数');
      expect(docs[0].markdown.startsWith('# 第一章 函数')).toBe(true);
      expect(docs[1].title).toBe('1.1 定义');
      expect(docs[2].title).toBe('第二章 图像');
    });

    it('无标题时整篇作为单份并补 H1', () => {
      const docs = splitMcpDocument('专题名', '一段没有标题的正文');
      expect(docs.length).toBe(1);
      expect(docs[0].title).toBe('专题名');
      expect(docs[0].markdown.startsWith('# 专题名')).toBe(true);
    });

    it('空文本返回空数组', () => {
      expect(splitMcpDocument('x', '   ')).toEqual([]);
    });

    it('只有一级标题且无正文时不产生空文档', () => {
      const docs = splitMcpDocument('x', '# 只有标题');
      expect(docs.length).toBe(1);
      expect(docs[0].markdown.trim()).toBe('# 只有标题');
    });

    it('D5-15：maxDocs 截断，最多产出指定份数', () => {
      const text = Array.from({ length: 6 }, (_, i) => `# 第${i + 1}章\n\n内容 ${i + 1}`).join('\n');
      expect(splitMcpDocument('x', text, 3)).toHaveLength(3);
      expect(splitMcpDocument('x', text, 1)).toHaveLength(1);
      expect(splitMcpDocument('x', text, 0)).toEqual([]);
      // 默认上限为单包资料上限，避免大响应切出无界文档
      const many = Array.from({ length: 150 }, (_, i) => `# 文档${i + 1}\n\n内容`).join('\n');
      expect(splitMcpDocument('x', many)).toHaveLength(100);
    });
  });
});
