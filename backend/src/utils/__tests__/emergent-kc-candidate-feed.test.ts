/**
 * emergent-kc-candidate-feed 共享投影单测（A12）：
 * - label 身份归一唯一口径 = trim + NFKC + 小写 + 去空白（仅身份/去重键；不改展示 label/quote）；
 * - legacy `deterministic-fallback` 仅读侧兼容类型，不再允许新写入语义候选；
 * - feed 去重按 NFKC 身份键，不做语义相似/关键词。
 */
import {
  buildEmergentCandidateFeed,
  normalizeCandidateLabel,
  parseEmergentKcCandidatePayload,
  selectEmergentCandidatesForFeedFromRows,
  EMERGENT_KC_CANDIDATE_SCHEMA,
  type EmergentCandidateExtractionMethod,
  type EmergentKcCandidatePayload,
} from '../emergent-kc-candidate-feed';

const payload = (over: Partial<EmergentKcCandidatePayload> = {}): EmergentKcCandidatePayload => ({
  schema: EMERGENT_KC_CANDIDATE_SCHEMA,
  candidateId: 'kcc_1',
  label: '候选一',
  claim: '候选一的完整断言',
  kind: 'new_knowledge_point',
  source: 'learner_summary',
  sourceFlags: ['semantic:new_claim'],
  actor: 'learner',
  provenance: {
    sessionId: 'sess-1', messageId: 1,
    quote: '这是一句足够长的学习者原话引用', quoteSource: 'learner_message', quoteSha: 'sha',
  },
  status: 'candidate',
  reviewStatus: 'unreviewed',
  relation: 'new_claim',
  novelty: 'novel',
  relevance: 'next_stage',
  anchorKc: null,
  confidence: 0.8,
  rationale: null,
  extractionMethod: 'llm',
  model: 'm',
  createdAt: '2026-12-20T00:00:00.000Z',
  ...over,
});

describe('normalizeCandidateLabel（A12 唯一身份键口径：trim + NFKC + lower + 去空白）', () => {
  it('全角/半角、大小写、空白差异归为同一键；不改变任何展示文本', () => {
    expect(normalizeCandidateLabel(' ＡＢＣ 定义 ')).toBe('abc定义');
    expect(normalizeCandidateLabel('ABC定义')).toBe('abc定义');
    expect(normalizeCandidateLabel('候选 A')).toBe('候选a');
    expect(normalizeCandidateLabel('候选\tA')).toBe('候选a');
    expect(normalizeCandidateLabel('ＡＢＣ 定义')).toBe(normalizeCandidateLabel('abc定义'));
    expect(normalizeCandidateLabel(null)).toBe('');
    expect(normalizeCandidateLabel(undefined)).toBe('');
  });

  it('只做身份归一：不折叠标点/顺序/词序（不是语义相似）', () => {
    expect(normalizeCandidateLabel('候选-A')).not.toBe(normalizeCandidateLabel('候选A'));
    expect(normalizeCandidateLabel('ab')).not.toBe(normalizeCandidateLabel('ba'));
    expect(normalizeCandidateLabel('迎角改变流场')).not.toBe(normalizeCandidateLabel('流场改变迎角'));
  });
});

describe('feed 投影：NFKC 身份去重（不改展示 label/quote）', () => {
  it('全角/半角同键只留先到一条；展示 label/quote 保持原文', () => {
    const rows = [
      { payload: JSON.stringify(payload({ candidateId: 'kcc_full', label: 'ＡＢＣ 定义' })) },
      { payload: JSON.stringify(payload({ candidateId: 'kcc_half', label: 'abc定义', provenance: { sessionId: 'sess-2', messageId: 2, quote: '第二条足够长的原话引用', quoteSource: 'learner_message', quoteSha: 's2' } })) },
    ];
    const feed = buildEmergentCandidateFeed(rows);
    expect(feed).toHaveLength(1);
    expect(feed[0].candidateId).toBe('kcc_full');
    expect(feed[0].label).toBe('ＡＢＣ 定义');
    expect(feed[0].quote).toBe('这是一句足够长的学习者原话引用');
  });

  it('selectEmergentCandidatesForFeedFromRows：先按模型字段过滤，再按 NFKC label 身份去重 + cap（不是语义合并）', () => {
    const rows = [
      { payload: JSON.stringify(payload({ candidateId: 'kcc_lesson', label: '候选 A', relevance: 'next_lesson' })) },
      { payload: JSON.stringify(payload({ candidateId: 'kcc_stage_full', label: '候选Ａ', relevance: 'next_stage' })) },
      { payload: JSON.stringify(payload({ candidateId: 'kcc_stage_half', label: '候选a', relevance: 'next_stage' })) },
      { payload: JSON.stringify(payload({ candidateId: 'kcc_other', label: '候选 B', relevance: 'next_stage' })) },
    ];
    const result = selectEmergentCandidatesForFeedFromRows(rows, { allowedRelevance: ['next_stage'] });
    expect(result.candidates.map((c) => c.candidateId)).toEqual(['kcc_stage_full', 'kcc_other']);
    expect(result.candidates[0].label).toBe('候选Ａ');
    expect(result.dropped).toEqual([{ label: '候选 A', reason: 'semantic_relevance' }]);
  });
});

describe('A12 类型清理：deterministic-fallback 仅 legacy 读兼容', () => {
  it('旧行 payload/extractionMethod 仍可解析并投影（不丢旧候选）', () => {
    const legacy = payload({ candidateId: 'kcc_legacy', label: '旧确定性候选', extractionMethod: 'deterministic-fallback' as unknown as EmergentCandidateExtractionMethod });
    expect(parseEmergentKcCandidatePayload(JSON.stringify(legacy))?.extractionMethod).toBe('deterministic-fallback');
    const feed = buildEmergentCandidateFeed([{ payload: JSON.stringify(legacy) }]);
    expect(feed).toHaveLength(1);
    expect(feed[0].extractionMethod).toBe('deterministic-fallback');
    expect(feed[0].label).toBe('旧确定性候选');
  });

  it('类型层面：新写入只允许 llm；deterministic-fallback 不能赋给写入类型', () => {
    const semantic: EmergentCandidateExtractionMethod = 'llm';
    expect(semantic).toBe('llm');
    // @ts-expect-error deterministic-fallback 已从写入类型移除（仅读侧 legacy 值可存在）
    const legacyWrite: EmergentCandidateExtractionMethod = 'deterministic-fallback';
    expect(String(legacyWrite)).toBe('deterministic-fallback');
  });
});
