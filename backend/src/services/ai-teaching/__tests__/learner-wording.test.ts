import { sanitizeLearnerWording, sanitizeLearnerWordingDeep } from '../learner-wording';
import { ensureOpeningLearnerWording } from '../teaching-opening-guards';
import { projectMessagesForClient } from '../teaching-checkpoint';

const FORBIDDEN = /truthCard|待审校|待证据|待复核|延迟探针|保持探针|试教示意|示例材料/i;

describe('R19 学员出口文案归一', () => {
  it('把 R19 实测开场句换成学员能理解的话，不残留内部审校词', () => {
    const src = '这节课的材料是五种教学方法的常见描述，先直接摆出来：\n\n这是待审校的试教材料，不必把它当成定论。';
    const out = sanitizeLearnerWording(src);
    expect(out).toContain('给本课准备的练习材料');
    expect(out).not.toMatch(FORBIDDEN);
    expect(out).toContain('先直接摆出来');
  });

  it('示例材料标签、待证据、truthCard 审校态都换成可理解文案', () => {
    expect(sanitizeLearnerWording('示例材料（五种方法的常见描述）：')).toBe('本课材料（五种方法的常见描述）：');
    expect(sanitizeLearnerWording('待证据：还没有可计入的迁移证据')).not.toMatch(FORBIDDEN);
    expect(sanitizeLearnerWording('待审校：truthCard 尚未通过学科审校')).not.toMatch(FORBIDDEN);
    expect(sanitizeLearnerWording('待审校的试教示意对话')).toBe('给本课准备的练习对话');
  });

  it('不误伤学科正当用语：单独的「试教」「示意」保留原样', () => {
    expect(sanitizeLearnerWording('试教是师范生常见的教学实践环节。')).toBe('试教是师范生常见的教学实践环节。');
    expect(sanitizeLearnerWording('图中用箭头示意力的方向。')).toBe('图中用箭头示意力的方向。');
  });

  it('ensureOpeningLearnerWording 同时清洗 message / question / material / quickReplies', () => {
    const opening = {
      message: '这是待审校的试教材料，先读一遍。',
      question: '你觉得 truthCard 的判据合理吗？',
      quickReplies: [{ text: '先看示例材料' }],
      material: { title: '本课材料', text: '示例材料（五种方法）：\n讲授：……' },
      mode: 'example-first' as const,
    };
    const out = ensureOpeningLearnerWording(opening);
    expect(out.message).not.toMatch(FORBIDDEN);
    expect(out.question).not.toMatch(FORBIDDEN);
    expect(out.material?.text).not.toMatch(FORBIDDEN);
    expect(out.quickReplies[0].text).not.toMatch(FORBIDDEN);
    // 不改原对象
    expect(opening.message).toContain('待审校');
  });

  it('projectMessagesForClient 清洗存量会话消息与 openingMaterial（旧数据也不再泄露）', () => {
    const messages = [{
      role: 'assistant',
      content: '这是待审校的试教材料，不必把它当成定论。',
      timestamp: '2026-12-21T16:43:10.023Z',
      promptDebug: { raw: 'internal' },
      analysis: {
        openingMaterial: { title: '本课材料', text: '示例材料（五种方法的常见描述）：\n讲授：……' },
        quickReplies: [{ text: '先看示例材料' }],
      },
    }, {
      role: 'user',
      content: 'PBL 更重发现',
      timestamp: '2026-12-21T16:44:10.023Z',
    }];
    const out = projectMessagesForClient(messages);
    expect(out[0].content).not.toMatch(FORBIDDEN);
    expect(out[0].analysis.openingMaterial.text).not.toMatch(FORBIDDEN);
    expect(out[0].analysis.quickReplies[0].text).not.toMatch(FORBIDDEN);
    expect(out[1].content).toBe('PBL 更重发现');
    expect(out[0]).not.toHaveProperty('promptDebug');
    // 原消息不被改写（证据/审计仍拿到原文）
    expect(messages[0].content).toContain('待审校');
  });

  it('sanitizeLearnerWordingDeep 不修改入参', () => {
    const input = { a: '待审校：truthCard 尚未通过学科审校', b: ['示例材料'], n: 3 };
    const out = sanitizeLearnerWordingDeep(input);
    expect(out.a).not.toMatch(FORBIDDEN);
    expect(out.b[0]).toBe('本课材料');
    expect(out.n).toBe(3);
    expect(input.a).toContain('待审校');
  });
});