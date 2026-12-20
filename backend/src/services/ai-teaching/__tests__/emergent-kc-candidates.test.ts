import {
  buildEmergentCandidateFeed,
  captureEmergentKcCandidatesForSession,
  extractEmergentKcCandidates,
  filterNovelEmergentCandidates,
  selectEmergentCandidatesForFeed,
  EMERGENT_KC_CANDIDATE_SCHEMA,
  type ExtractEmergentCandidatesArgs,
} from '../emergent-kc-candidates';
import prisma from '../../../config/database';

jest.mock('../../../config/database', () => ({
  __esModule: true,
  default: { learner_evidence: { upsert: jest.fn().mockResolvedValue({}) } },
}));

const baseArgs = (over: Partial<ExtractEmergentCandidatesArgs> = {}): ExtractEmergentCandidatesArgs => ({
  session: { id: 'sess-1', userId: 'u-1', learningPathId: 'path-1', taskId: 'task-1', mode: 'tutor' },
  lessonContract: { coreKcs: [{ kcId: 'kc-1', name: '原计划KC' }] },
  context: { taskKcs: [{ kcId: 'kc-1', name: '原计划KC' }] },
  knowledgeState: [],
  wrapup: { summary: { knowledgeItems: [] } },
  parkingLot: [],
  messages: [],
  occurredAt: new Date('2026-12-20T08:00:00.000Z'),
  ...over,
});

describe('emergent KC candidates — extraction (P0)', () => {
  it('从契约外 knowledgeState 新点抽取候选；不把 coreKc 当候选；引用学习者原话', () => {
    const candidates = extractEmergentKcCandidates(baseArgs({
      knowledgeState: [{ name: '原计划KC', status: 'learning' }, { name: '新知识点A', status: 'learning', progress: 60 }],
      wrapup: { summary: { knowledgeItems: [{ name: '新知识点A', status: 'learning' }] } },
      messages: [{ id: 11, role: 'user', content: '最受启发的是：新知识点A的关键是看边界条件，而不是套公式。' }],
    }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      schema: EMERGENT_KC_CANDIDATE_SCHEMA, label: '新知识点A', status: 'candidate', reviewStatus: 'unreviewed',
      source: 'learner_summary', actor: 'learner', kind: 'new_knowledge_point',
      provenance: { messageId: 11, quoteSource: 'learner_message' },
    });
    expect(candidates[0].sourceFlags).toEqual(expect.arrayContaining(['knowledge_state_extra', 'wrapup_knowledge_item']));
    expect(candidates[0].provenance.quote).toContain('新知识点A的关键是看边界条件');
    expect(candidates[0].observedStatus).toBe('learning');
  });

  it('仅 wrapup 的契约外点也能抽 candidate；无 quote 的候选仍记账但不进 feed', () => {
    const candidates = extractEmergentKcCandidates(baseArgs({
      wrapup: { summary: { knowledgeItems: [
        { name: '边界条件决定结论是否成立', status: 'learning' },
        { name: '纯模型预付概念', status: 'pending' },
      ] } },
      messages: [{ id: 21, role: 'user', content: '边界条件决定结论是否成立，这一点很关键。' }],
    }));
    expect(candidates.map((c) => c.label)).toEqual(['边界条件决定结论是否成立', '纯模型预付概念']);
    expect(candidates[0]).toMatchObject({ source: 'learner_understanding', provenance: { messageId: 21, quoteSource: 'learner_message' } });
    expect(candidates[1].provenance).toMatchObject({ quote: null, quoteSource: 'none' });
    const feed = buildEmergentCandidateFeed(candidates.map((c) => ({ payload: JSON.stringify(c), taskId: 'task-1' })));
    expect(feed.map((f) => f.label)).toEqual(['边界条件决定结论是否成立']);
    expect(feed[0]).toMatchObject({ taskId: 'task-1', source: 'learner_understanding', messageId: 21 });
    expect(JSON.stringify(feed)).not.toContain('纯模型预付概念');
  });

  it('学习者「让我意外的是」总结句（wrapup 没列）也形成候选，且带原话', () => {
    const candidates = extractEmergentKcCandidates(baseArgs({
      messages: [{ id: 31, role: 'user', content: '刚才这段里让我意外的是：WebP 质量参数改变会显著改变体积，所以不能只看扩展名。' }],
    }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ source: 'learner_summary', actor: 'learner', kind: 'new_knowledge_point' });
    expect(candidates[0].label).toContain('WebP 质量参数改变会显著改变体积');
    expect(candidates[0].label).not.toContain('让我意外的是');
    expect(candidates[0].provenance).toMatchObject({ messageId: 31, quoteSource: 'learner_message' });
    expect(candidates[0].provenance.quote).toContain('刚才这段里让我意外的是：WebP 质量参数');
  });

  it('同一学习者消息已被结构化候选引用时不重复生成 summary candidate', () => {
    const candidates = extractEmergentKcCandidates(baseArgs({
      wrapup: { summary: { knowledgeItems: [{ name: '机翼先改变流场的因果顺序', status: 'learning' }] } },
      messages: [{ id: 41, role: 'user', content: '最受启发的是把因果顺序倒过来：机翼先改变流场的因果顺序，速度差是结果。' }],
    }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0].source).toBe('learner_summary');
    expect(candidates[0].label).toBe('机翼先改变流场的因果顺序');
  });

  it('候选上限 3/节：结构化新点占满后不再抽 learner summary/parkingLot', () => {
    const candidates = extractEmergentKcCandidates(baseArgs({
      knowledgeState: [{ name: '新点甲' }, { name: '新点乙' }, { name: '新点丙' }, { name: '新点丁' }],
      messages: [{ id: 51, role: 'user', content: '让我意外的是：学习者自己又总结了一个全新的规律，这是额外的候选。' }],
      parkingLot: [{ topic: '为什么缓存命中还会慢？', studentWords: '我不太懂缓存命中之后为什么还慢' }],
    }));
    expect(candidates).toHaveLength(3);
    expect(candidates.map((c) => c.label)).toEqual(['新点甲', '新点乙', '新点丙']);
  });

  it('parkingLot 只收短的开放问题；长总结句不冒充新知识点', () => {
    const candidates = extractEmergentKcCandidates(baseArgs({
      parkingLot: [
        { topic: '为什么缓存命中还会慢？', studentWords: '我不太懂缓存命中之后为什么还慢' },
        { topic: '最让我原来是这样的是：上表面快 8、下表面慢 6 并不是两个巧合，而是一笔环量绕行时留下的两个脚印，完整复述整节课', studentWords: '太长总结' },
      ],
    }));
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ label: '为什么缓存命中还会慢？', source: 'parking_lot', kind: 'open_question', actor: 'learner' });
    expect(candidates[0].provenance).toMatchObject({ quoteSource: 'parking_lot' });
    expect(candidates[0].provenance.quote).toBe('我不太懂缓存命中之后为什么还慢');
  });

  it('同一 session 同一 label 的 candidateId 稳定（幂等键）；不同 session 分离', () => {
    const a = extractEmergentKcCandidates(baseArgs({ knowledgeState: [{ name: '稳定候选点' }] }))[0];
    const b = extractEmergentKcCandidates(baseArgs({ knowledgeState: [{ name: '稳定候选点' }] }))[0];
    const c = extractEmergentKcCandidates(baseArgs({ session: { id: 'sess-2', userId: 'u-1' }, knowledgeState: [{ name: '稳定候选点' }] }))[0];
    expect(a.candidateId).toBe(b.candidateId);
    expect(a.candidateId).not.toBe(c.candidateId);
    expect(a.candidateId).toMatch(/^kcc_[0-9a-f]{20}$/);
  });
});

describe('emergent KC candidates — feed projection', () => {
  it('feed 去重、要求 quote≥8 字、最多 5 条，不带 mastery/不写 core 字段', () => {
    const make = (id: string, label: string, quote: string | null) => JSON.stringify({
      schema: EMERGENT_KC_CANDIDATE_SCHEMA, candidateId: id, label, claim: label, kind: 'new_knowledge_point',
      source: 'learner_summary', sourceFlags: ['learner_summary_message'], actor: 'learner',
      provenance: { sessionId: 's', messageId: 1, quote, quoteSource: quote ? 'learner_message' : 'none', quoteSha: null },
      status: 'candidate', reviewStatus: 'unreviewed', createdAt: '2026-12-20T08:00:00.000Z',
    });
    const rows = [
      { payload: make('kcc_1', '候选一', '这是一句足够长的学习者原话引用') },
      { payload: make('kcc_1b', '候选一', '重复标签不应重复进 feed 的另一个引用文本') },
      { payload: make('kcc_2', '候选二', '太短') },
      { payload: make('kcc_3', '候选三', null) },
      ...['四', '五', '六', '七'].map((n, i) => ({ payload: make(`kcc_${i + 4}`, `候选${n}`, `这是候选${n}带原话的有效引用内容`) })),
    ];
    const feed = buildEmergentCandidateFeed(rows);
    expect(feed).toHaveLength(5);
    expect(feed.map((f) => f.label)).toEqual(['候选一', '候选四', '候选五', '候选六', '候选七']);
    expect(feed[0]).not.toHaveProperty('status');
    expect(feed[0]).not.toHaveProperty('observedStatus');
  });

  it('坏 payload 跳过不抛错', () => {
    expect(buildEmergentCandidateFeed([{ payload: 'not-json' }, { payload: '{}' }, { payload: null }])).toEqual([]);
  });
});


describe('novel emergent candidate filter — baseline-aware feed dedupe', () => {
  const item = (label: string) => ({
    candidateId: 'kcc_' + label.length, label, claim: label, kind: 'new_knowledge_point' as const, source: 'learner_summary' as const,
    quote: '这是一句足够长的学习者原话引用', messageId: 1, sessionId: 's', taskId: null,
  });

  it('drops exact duplicates, paraphrase overlap and control-volume duplicate; keeps genuinely new candidates', () => {
    const baseline = [
      '机翼先改变流场的因果顺序',
      '用控制体看进出的动量，把机翼对气流的力和气流对机翼的反作用算成一笔账，比先盯表面压强直观得多',
    ];
    const labels = [
      '机翼先改变流场的因果顺序',
      '速度差不是升力的原因，而是机翼先改变流场之后的结果',
      '用控制体看进出的动量，把机翼对气流的力和气流对机翼的反作用算成一笔账，比先盯表面压强直观得多',
      '图上只画了「下偏更大、压强差更大」，并没有量上表面路程，也没有测流速',
      'WebP 质量从 80 调到 95 体积会升到接近 PNG，所以不能只看扩展名就说 WebP 一定省',
    ];
    const result = filterNovelEmergentCandidates(labels.map(item), baseline);
    expect(result.candidates.map((c) => c.label)).toEqual([
      '图上只画了「下偏更大、压强差更大」，并没有量上表面路程，也没有测流速',
      'WebP 质量从 80 调到 95 体积会升到接近 PNG，所以不能只看扩展名就说 WebP 一定省',
    ]);
    expect(result.dropped).toHaveLength(3);
    expect(result.dropped.map((d) => d.reason)).toEqual(['exact', 'overlap', 'exact']);
  });

  it('keeps all candidates when there is no baseline signal; dedupe is case/punctuation insensitive', () => {
    const all = filterNovelEmergentCandidates([item('一个新候选点')], []);
    expect(all.candidates).toHaveLength(1);
    expect(all.dropped).toEqual([]);
    const exact = filterNovelEmergentCandidates([item('新候选：含标点与空格 Test')], ['新候选含标点与空格test']);
    expect(exact.candidates).toEqual([]);
    expect(exact.dropped[0]).toMatchObject({ reason: 'exact' });
  });
});


describe('semantic-first candidate feed + capture (2026-12-20)', () => {
  const item = (label: string, extra: Record<string, unknown> = {}) => ({
    candidateId: 'kcc_' + label.length, label, claim: label, kind: 'new_knowledge_point' as const, source: 'learner_summary' as const,
    quote: '这是一句足够长的学习者原话引用', messageId: 1, sessionId: 's', taskId: null, ...extra,
  });

  it('triaged novel candidate is kept even when its label overlaps existing baseline text; restatement/already_covered are dropped semantically', () => {
    const candidates = [
      item('机翼先改变流场的因果顺序', { novelty: 'novel' as const, relation: 'new_claim' as const, extractionMethod: 'llm' as const }),
      item('原有复述', { novelty: 'already_covered' as const, relation: 'restatement' as const, extractionMethod: 'llm' as const }),
      item('另一种复述', { novelty: 'partial' as const, relation: 'restatement' as const, extractionMethod: 'llm' as const }),
      item('未分诊旧候选', { extractionMethod: 'deterministic-fallback' as const }),
    ];
    const result = selectEmergentCandidatesForFeed(candidates, ['机翼先改变流场的因果顺序', '未分诊旧候选']);
    expect(result.candidates.map((c) => c.label)).toEqual(['机翼先改变流场的因果顺序']);
    expect(result.dropped.map((d) => d.reason)).toEqual(expect.arrayContaining(['semantic_already_covered', 'semantic_restatement', 'exact']));
  });

  it('stage feed keeps next_stage triaged candidates and drops next_lesson; untriaged legacy still passes to overlap fallback', () => {
    const result = selectEmergentCandidatesForFeed(
      [
        item('下一阶段候选', { novelty: 'novel' as const, relation: 'boundary' as const, relevance: 'next_stage' as const }),
        item('下节课候选', { novelty: 'novel' as const, relation: 'extension' as const, relevance: 'next_lesson' as const }),
        item('低相关候选', { novelty: 'novel' as const, relation: 'new_claim' as const, relevance: 'low' as const }),
        item('旧未分诊候选', { extractionMethod: 'deterministic-fallback' as const }),
      ],
      [],
      { allowedRelevance: ['next_stage'] },
    );
    expect(result.candidates.map((c) => c.label)).toEqual(['下一阶段候选', '旧未分诊候选']);
    expect(result.dropped.map((d) => d.reason)).toEqual(['semantic_relevance', 'semantic_relevance']);
  });

  it('untriaged legacy candidates still fall back to deterministic overlap filtering', () => {
    const result = selectEmergentCandidatesForFeed(
      [item('已存在的旧概念'), item('图上只画了「下偏更大、压强差更大」，并没有量上表面路程')],
      ['已存在的旧概念'],
    );
    expect(result.candidates.map((c) => c.label)).toEqual(['图上只画了「下偏更大、压强差更大」，并没有量上表面路程']);
    expect(result.dropped[0]).toMatchObject({ reason: 'exact' });
  });

  const semanticCandidate = (over: Record<string, unknown> = {}) => ({
    label: '迎角改变流场的因果顺序', claim: '先有迎角改变流场，速度差和压强差才跟着出现',
    kind: 'new_knowledge_point', source: 'learner_summary', actor: 'learner', evidenceMessageId: 501,
    quote: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现', quoteSource: 'learner_message',
    relation: 'new_claim', novelty: 'novel', relevance: 'next_stage', anchorKc: '原计划KC', confidence: 0.86, rationale: '新的因果理解',
    ...over,
  });

  it('capture uses semantic extraction and persists triage fields to learner_evidence', async () => {
    const upsert = prisma.learner_evidence.upsert as jest.Mock; upsert.mockClear();
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, model: 'deepseek-v4.1-flash', candidates: [semanticCandidate()] });
    const args = baseArgs({
      messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }],
      knowledgeState: [{ name: '原计划KC', status: 'learning' }],
    });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor });
    expect(result.extractionMethod).toBe('llm');
    expect(result.model).toBe('deepseek-v4.1-flash');
    expect(result.candidates).toBe(1);
    expect(semanticExtractor).toHaveBeenCalledTimes(1);
    expect(semanticExtractor.mock.calls[0][0].baselineSignals).toMatchObject({ coreKcNames: ['原计划KC'] });
    expect(upsert).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(upsert.mock.calls[0][0].create.payload);
    expect(payload).toMatchObject({
      label: '迎角改变流场的因果顺序', kind: 'new_knowledge_point', source: 'learner_summary', actor: 'learner',
      relation: 'new_claim', novelty: 'novel', relevance: 'next_stage', anchorKc: '原计划KC', confidence: 0.86,
      extractionMethod: 'llm', model: 'deepseek-v4.1-flash', provenance: { messageId: 501, quoteSource: 'learner_message' },
    });
    expect(payload.sourceFlags).toEqual(expect.arrayContaining(['semantic:new_claim']));
    expect(upsert.mock.calls[0][0].create.confidence).toBe(0.86);
  });

  it('capture drops semantic candidates without a quote and does not fall back to deterministic when model succeeds', async () => {
    const upsert = prisma.learner_evidence.upsert as jest.Mock; upsert.mockClear();
    const semanticExtractor = jest.fn().mockResolvedValue({ ok: true, model: 'm', candidates: [semanticCandidate({ quote: '' })] });
    const args = baseArgs({ messages: [{ id: 501, role: 'user', content: '最受启发的是：先有迎角改变流场，速度差和压强差才跟着出现。' }], knowledgeState: [{ name: '新知识点A', status: 'learning' }] });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor });
    expect(result.extractionMethod).toBe('llm');
    expect(result.candidates).toBe(0);
    expect(upsert).not.toHaveBeenCalled();
  });

  it('capture falls back to deterministic extraction only when the semantic extractor fails', async () => {
    const upsert = prisma.learner_evidence.upsert as jest.Mock; upsert.mockClear();
    const semanticExtractor = jest.fn().mockRejectedValue(new Error('gateway down'));
    const args = baseArgs({
      knowledgeState: [{ name: '新知识点A', status: 'learning' }],
      messages: [{ id: 11, role: 'user', content: '最受启发的是：新知识点A的关键是看边界条件，而不是套公式。' }],
    });
    const result = await captureEmergentKcCandidatesForSession(args, { semanticExtractor });
    expect(result.extractionMethod).toBe('deterministic-fallback');
    expect(result.candidates).toBeGreaterThan(0);
    expect(upsert).toHaveBeenCalled();
    const payload = JSON.parse(upsert.mock.calls[0][0].create.payload);
    expect(payload.extractionMethod).toBe('deterministic-fallback');
    expect(payload.novelty).toBeUndefined();
  });
});
