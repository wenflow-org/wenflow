/**
 * P1 truthCard v1 在 path-kc-mapping 的契约回归：
 * - truthCard 挂 conceptKcs[].kcs[].truthCard，经 coerce / normalize 后保留；
 * - conceptId/kcId 以父概念组与 KC 为准（覆盖模型写错的旧身份）；
 * - 结构无效的 truthCard 丢弃但不阻断路径；缺失 truthCard 的旧载荷继续可用；
 * - 未提供人工审校元数据时 verified 一律降级为 draft；
 * - kcGraph 节点携带 truthCard 版本/身份（旧节点保持三字段形状）；
 * - existingKcs 带 truthCard/shortLabel/claim 时在复用路径上保留。
 */
import * as fs from 'fs';
import * as path from 'path';
import yaml from 'js-yaml';
import {
  auditKcGranularity,
  coerceKcMapperParsed,
  deriveKcGraph,
  normalizeKcMapperOutput,
} from '../index';
import { validateTruthCard } from '../../../core/truth-card';

const VERSION = 'truthCard/v1@2026-12-17.1';
const NAME = '教育本质的属加种差界定';
const SHORT = '属加种差';

function makeTruthCard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: 'truthCard/v1',
    truthCardVersion: VERSION,
    conceptId: 'concept-1',
    kcId: 'kc-1a',
    name: NAME,
    shortLabel: SHORT,
    claim: '教育是有目的地培养人的社会活动：属概念是社会活动，种差是有目的地培养人。',
    criteria: [
      { id: 'kc-1a.c1', text: '能在新案例中指出「社会活动」排除的是动物本能，而非个人或少数人' },
      { id: 'kc-1a.c2', text: '能用属加种差解释为何家庭教育算教育、海豚顶球不算' },
    ],
    mechanism: '先归入社会活动（排除生物本能），再以「有目的地培养人」与其他社会活动区分。',
    coreContrasts: ['社会活动 vs 动物本能', '有影响 vs 有目的的教育'],
    boundaryCases: [
      { caseId: 'b1', text: '家长在家教育孩子不玩手机', kind: 'in', why: '家庭教育；目的性+培养人+社会活动齐' },
      { caseId: 'b2', text: '用零食教海豚顶球', kind: 'out', why: '动物训练，非人类社会活动' },
    ],
    commonMisconceptions: [
      { label: '社会活动=多人/组织', claim: '父子在家缺社会活动', correction: '社会活动是相对动物本能的属概念，家庭教育也是社会活动', teacherInduced: true },
    ],
    caseBank: [
      { caseId: 'c1', text: '爷爷清明上坟讲家史', role: 'near' },
      { caseId: 'c2', text: '爸爸看新闻，孩子跟着听', role: 'counterexample' },
    ],
    masteryAction: '对未见案例写出算/不算教育 + 属加种差依据 + 一条边界',
    transferProbeSeeds: ['社区志愿者教老人用手机算不算教育？为什么？', '无人讲解的互动展项呢？'],
    authorityRefs: [],
    sourceStatus: 'draft',
    reviewedBy: null,
    halfLifeTier: 'core',
    ...overrides,
  };
}

function makePayload(options: {
  conceptId?: string;
  kc?: Record<string, unknown>;
  truthCard?: unknown;
  links?: Array<Record<string, unknown>>;
} = {}): Record<string, unknown> {
  const kc: Record<string, unknown> = {
    kcId: 'kc-1a',
    name: NAME,
    shortLabel: SHORT,
    taxonomy: 'conceptual',
    prerequisiteKCs: [],
    truthCard: makeTruthCard(),
    ...(options.kc ?? {}),
  };
  if (options.truthCard === null) delete kc.truthCard;
  else if (options.truthCard !== undefined) kc.truthCard = options.truthCard;
  return {
    conceptKcs: [{ conceptId: options.conceptId ?? 'concept-1', kcs: [kc] }],
    taskKcLinks: options.links ?? [{ taskKey: 'task-1-0', taskTitle: '用属加种差判断边界案例', linkedKCs: ['kc-1a'] }],
  };
}

function firstKc(output: { conceptKcs: unknown[] }): Record<string, unknown> {
  const group = output.conceptKcs[0] as { kcs?: unknown[] } | undefined;
  return (group?.kcs?.[0] ?? {}) as Record<string, unknown>;
}

describe('truthCard v1 归一与保留', () => {
  it('有效 truthCard 经 coerceKcMapperParsed / normalizeKcMapperOutput 保留，投影进入派生图节点', () => {
    const payload = makePayload();
    const coerced = coerceKcMapperParsed(payload);
    const coercedCard = firstKc(coerced).truthCard as Record<string, unknown>;
    expect(coercedCard).toMatchObject({
      schema: 'truthCard/v1',
      truthCardVersion: VERSION,
      conceptId: 'concept-1',
      kcId: 'kc-1a',
      name: NAME,
      shortLabel: SHORT,
      sourceStatus: 'draft',
      reviewedBy: null,
      halfLifeTier: 'core',
    });
    expect(coercedCard.criteria).toHaveLength(2);
    expect(coerced.kcGraph.nodes[0]).toMatchObject({
      kcId: 'kc-1a',
      conceptId: 'concept-1',
      shortLabel: SHORT,
      truthCardVersion: VERSION,
      claim: expect.any(String),
    });
    expect(coerced.kcGraph.nodes[0]).not.toHaveProperty('truthCard');

    const out = normalizeKcMapperOutput(payload);
    const outCard = firstKc(out).truthCard as Record<string, unknown>;
    expect(outCard).toMatchObject({
      schema: 'truthCard/v1',
      truthCardVersion: VERSION,
      conceptId: 'concept-1',
      kcId: 'kc-1a',
      name: NAME,
      shortLabel: SHORT,
      sourceStatus: 'draft',
      reviewedBy: null,
    });
    expect(out.kcGraph.nodes[0].truthCardVersion).toBe(VERSION);
    expect(out.kcGraph.nodes[0]).not.toHaveProperty('truthCard');
    expect(out.kcGraph.nodes[0]).toMatchObject({ kcId: 'kc-1a', conceptId: 'concept-1', shortLabel: SHORT, claim: outCard.claim });

    // 直接调用 deriveKcGraph（未经 coerce）也应保留 truthCard 的版本/claim 投影，但不复制整张卡。
    const graph = deriveKcGraph(payload.conceptKcs as unknown[]);
    expect(graph.nodes[0].truthCardVersion).toBe(VERSION);
    expect(graph.nodes[0]).toMatchObject({ kcId: 'kc-1a', conceptId: 'concept-1', shortLabel: SHORT });
    expect(graph.nodes[0]).not.toHaveProperty('truthCard');
  });

  it('归一幂等：对已归一输出再跑一次 normalizeKcMapperOutput 结果不变', () => {
    const once = normalizeKcMapperOutput(makePayload());
    const twice = normalizeKcMapperOutput(once);
    expect(twice).toEqual(once);
  });

  it('truthCard 的 conceptId / kcId 从父概念组与 KC 强制归一（覆盖陈旧/缺失值）', () => {
    const payload = makePayload({
      conceptId: 'concept-9',
      truthCard: makeTruthCard({ conceptId: 'stale-concept', kcId: 'kc-stale' }),
    });
    const out = normalizeKcMapperOutput(payload);
    const card = firstKc(out).truthCard as Record<string, unknown>;
    expect(card.conceptId).toBe('concept-9');
    expect(card.kcId).toBe('kc-1a');
    expect(out.kcGraph.nodes[0]).toMatchObject({ conceptId: 'concept-9', truthCardVersion: VERSION });

    const missingIdentity = makeTruthCard();
    delete missingIdentity.conceptId;
    delete missingIdentity.kcId;
    const out2 = normalizeKcMapperOutput(makePayload({ truthCard: missingIdentity }));
    const card2 = firstKc(out2).truthCard as Record<string, unknown>;
    expect(card2.conceptId).toBe('concept-1');
    expect(card2.kcId).toBe('kc-1a');
  });

  it.each([
    ['非对象（字符串）', 'not-a-truth-card'],
    ['schema 错误', makeTruthCard({ schema: 'truthCard/v0' })],
    ['缺少 criteria', makeTruthCard({ criteria: [] })],
    ['缺少 out 边界案例', makeTruthCard({ boundaryCases: [{ caseId: 'b1', text: '仅 in', kind: 'in', why: '只有正例' }] })],
    ['truthCardVersion 非法', makeTruthCard({ truthCardVersion: '2026-12-17.1' })],
  ])('结构无效 truthCard（%s）被丢弃但 KC 与路径仍可用', (_label, invalidCard) => {
    const payload = makePayload({ truthCard: invalidCard });
    let out: ReturnType<typeof normalizeKcMapperOutput> | undefined;
    expect(() => { out = normalizeKcMapperOutput(payload); }).not.toThrow();
    const kc = firstKc(out!);
    expect(kc.truthCard).toBeUndefined();
    expect(kc.name).toBe(NAME);
    expect(kc.taxonomy).toBe('conceptual');
    expect(out!.kcGraph.nodes).toEqual([{ kcId: 'kc-1a', name: NAME, taxonomy: 'conceptual' }]);
    expect(auditKcGranularity(out, { subtasks: [] }).some((w) => w.startsWith('KC_TRUTH_CARD_MISSING'))).toBe(true);
  });

  it('缺失 truthCard 的旧载荷仍返回 KC 与派生图（不硬拒绝），只记缺失告警', () => {
    const out = normalizeKcMapperOutput(makePayload({ truthCard: null }));
    expect(out.conceptKcs).toHaveLength(1);
    expect(firstKc(out).truthCard).toBeUndefined();
    expect(out.kcGraph.nodes).toEqual([{ kcId: 'kc-1a', name: NAME, taxonomy: 'conceptual' }]);
    const warnings = auditKcGranularity(out, { subtasks: [{ taskKey: 'task-1-0', title: 't' }] });
    expect(warnings).toContain('KC_TRUTH_CARD_MISSING(count=1, ids=kc-1a)');
  });

  it('完全旧版载荷（无 truthCard、无 kcGraph、依赖边照旧）继续可用', () => {
    const legacy = {
      conceptKcs: [{
        conceptId: 'concept-1',
        kcs: [
          { kcId: 'kc-1a', name: '识别半联动点', taxonomy: 'procedural' },
          { kcId: 'kc-1b', name: '判断半联动临界点', taxonomy: 'procedural', prerequisiteKCs: ['kc-1a'] },
        ],
      }],
      taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: 't', linkedKCs: ['kc-1a', 'kc-1b'] }],
    };
    const out = normalizeKcMapperOutput(legacy);
    expect(out.conceptKcs[0].kcs).toHaveLength(2);
    expect(out.conceptKcs[0].kcs!.every((kc) => (kc as Record<string, unknown>).truthCard === undefined)).toBe(true);
    expect(out.kcGraph.nodes).toEqual([
      { kcId: 'kc-1a', name: '识别半联动点', taxonomy: 'procedural' },
      { kcId: 'kc-1b', name: '判断半联动临界点', taxonomy: 'procedural' },
    ]);
    expect(out.kcGraph.edges).toEqual([{ from: 'kc-1a', to: 'kc-1b', relation: 'prerequisite' }]);
  });

  it('claim 型名称不被拒绝；旧行动词名称也不在代码层硬拒（仅 prompt 改命名期待）', () => {
    const claimStyle = normalizeKcMapperOutput(makePayload());
    expect(firstKc(claimStyle).name).toBe(NAME);

    const legacyActionStyle = normalizeKcMapperOutput({
      conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: '辨析日常教育用法的目的性缺失', taxonomy: 'conceptual' }] }],
      taskKcLinks: [],
    });
    expect(firstKc(legacyActionStyle).name).toBe('辨析日常教育用法的目的性缺失');
  });
});

describe('truthCard 来源闸门（verified 不得凭空自报）', () => {
  it('无审校元数据却写 verified → 降级为 draft、reviewedBy 清空', () => {
    const out = normalizeKcMapperOutput(makePayload({
      truthCard: makeTruthCard({ sourceStatus: 'verified', reviewedBy: null, authorityRefs: [] }),
    }));
    const card = firstKc(out).truthCard as Record<string, unknown>;
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
  });

  it('模型自填 reviewedBy 但没有可核来源 → 仍降级为 draft', () => {
    const out = normalizeKcMapperOutput(makePayload({
      truthCard: makeTruthCard({ sourceStatus: 'verified', reviewedBy: 'AI 自评', authorityRefs: [] }),
    }));
    const card = firstKc(out).truthCard as Record<string, unknown>;
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
  });

  it('显式人工审校元数据齐全时 verified 被保留（只有降级、无自动升级）', () => {
    const verified = makeTruthCard({
      sourceStatus: 'verified',
      reviewedBy: '学科编辑 张三',
      reviewedAt: '2026-12-17T10:00:00+08:00',
      authorityRefs: [{
        refId: 'a1',
        sourceType: 'textbook',
        citation: '王道俊、郭文安《教育学》第七版',
        quote: '教育是有目的地培养人的社会活动。',
        locator: '第一章 教育的概念',
        verifiedBy: '张三',
        verifiedAt: '2026-12-17',
      }],
    });
    const out = normalizeKcMapperOutput(makePayload({ truthCard: verified }));
    const card = firstKc(out).truthCard as Record<string, unknown>;
    expect(card.sourceStatus).toBe('verified');
    expect(card.reviewedBy).toBe('学科编辑 张三');
  });

  it('draft 且 authorityRefs=[] 合法；未审校内容不会被后端自动升级', () => {
    const out = normalizeKcMapperOutput(makePayload({ truthCard: makeTruthCard({ authorityRefs: [], sourceStatus: 'draft' }) }));
    const card = firstKc(out).truthCard as Record<string, unknown>;
    expect(card.sourceStatus).toBe('draft');
    expect(card.reviewedBy).toBeNull();
    expect(card.authorityRefs).toEqual([]);
  });
});

describe('existingKcs 的 truthCard/shortLabel/claim 在复用路径上保留', () => {
  it('reused 既有 KC 经 prerequisiteKCs 引入时，派生节点带 truthCard 投影（claim/版本）且不复制整卡', () => {
    const existingCard = makeTruthCard();
    const existing = [{
      kcId: 'kc-1a',
      name: NAME,
      shortLabel: SHORT,
      claim: existingCard.claim,
      taxonomy: 'conceptual',
      truthCard: existingCard,
    }];
    const incoming = {
      conceptKcs: [{
        conceptId: 'concept-2',
        kcs: [{
          kcId: 'kc-1b',
          name: '教育目的的社会本位与个人本位',
          shortLabel: '目的本位',
          taxonomy: 'conceptual',
          prerequisiteKCs: ['kc-1a'],
          truthCard: makeTruthCard({
            conceptId: 'concept-2',
            kcId: 'kc-1b',
            name: '教育目的的社会本位与个人本位',
            shortLabel: '目的本位',
            criteria: [{ id: 'kc-1b.c1', text: '能说明社会本位与个人本位的分歧' }],
          }),
        }],
      }],
      taskKcLinks: [{ taskKey: 'task-2-0', taskTitle: 't', linkedKCs: ['kc-1b'] }],
    };
    const coerced = coerceKcMapperParsed(incoming, existing);
    const reusedNode = coerced.kcGraph.nodes.find((n) => n.kcId === 'kc-1a');
    expect(reusedNode).toBeDefined();
    expect(reusedNode).toMatchObject({
      kcId: 'kc-1a',
      conceptId: 'concept-1',
      shortLabel: SHORT,
      claim: existingCard.claim,
      truthCardVersion: VERSION,
    });
    expect(reusedNode).not.toHaveProperty('truthCard');
    expect(coerced.kcGraph.edges).toEqual([{ from: 'kc-1a', to: 'kc-1b', relation: 'prerequisite' }]);
  });

  it('模型复用 kcId 但漏写 truthCard/shortLabel 时，从 existingKcs 回填', () => {
    const existingCard = makeTruthCard();
    const existing = [{
      kcId: 'kc-1a',
      name: NAME,
      shortLabel: SHORT,
      claim: existingCard.claim,
      taxonomy: 'conceptual',
      truthCard: existingCard,
    }];
    const incoming = {
      conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: NAME, taxonomy: 'conceptual' }] }],
      taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: 't', linkedKCs: ['kc-1a'] }],
    };
    const out = coerceKcMapperParsed(incoming, existing);
    const kc = firstKc(out);
    expect(kc.truthCard).toMatchObject({
      schema: 'truthCard/v1',
      truthCardVersion: VERSION,
      conceptId: 'concept-1',
      kcId: 'kc-1a',
      claim: existingCard.claim,
    });
    expect(kc.shortLabel).toBe(SHORT);
  });

  it('existingKcs 身份与父概念组不一致时不嫁接旧 truthCard', () => {
    const otherConceptCard = makeTruthCard({ conceptId: 'concept-other', kcId: 'kc-1a' });
    const existing = [{ kcId: 'kc-1a', name: NAME, taxonomy: 'conceptual', truthCard: otherConceptCard }];
    const incoming = {
      conceptKcs: [{ conceptId: 'concept-1', kcs: [{ kcId: 'kc-1a', name: NAME, taxonomy: 'conceptual' }] }],
      taskKcLinks: [{ taskKey: 'task-1-0', taskTitle: 't', linkedKCs: ['kc-1a'] }],
    };
    const out = coerceKcMapperParsed(incoming, existing);
    expect(firstKc(out).truthCard).toBeUndefined();
  });
});

describe('prompt path-kc-mapping.yaml 与 truthCard v1 契约', () => {
  const promptPath = path.resolve(__dirname, '../../../../../prompts/core/path-kc-mapping.yaml');
  const doc = yaml.load(fs.readFileSync(promptPath, 'utf8')) as {
    coreVersion: number;
    rules: string[];
    constraints: string[];
    fields: Array<{ name: string; desc: string }>;
    examples: string[];
  };

  it('coreVersion 已递增并声明 claim 型 KC + truthCard 必填', () => {
    expect(doc.coreVersion).toBeGreaterThanOrEqual(4);
    expect(doc.rules.join('\n')).toContain('truthCard');
    expect(doc.constraints.join('\n')).toContain('truthCard');
    expect(doc.fields.find((f) => f.name === 'conceptKcs')?.desc).toContain('truthCardVersion');
  });

  it('示例输出为合法 JSON，且每个 KC 的 truthCard 通过 validateTruthCard', () => {
    const lines = doc.examples[0].trim().split('\n');
    const example = JSON.parse(lines.slice(2).join('\n')) as {
      conceptKcs: Array<{ conceptId: string; kcs: Array<Record<string, unknown>> }>;
      taskKcLinks: Array<{ linkedKCs: string[] }>;
    };
    expect(example.conceptKcs.length).toBeGreaterThan(0);
    for (const group of example.conceptKcs) {
      for (const kc of group.kcs) {
        const result = validateTruthCard(kc.truthCard);
        expect(result.ok).toBe(true);
        if (!result.ok) continue;
        expect(result.card.conceptId).toBe(group.conceptId);
        expect(result.card.kcId).toBe(kc.kcId);
        expect(result.card.name).toBe(kc.name);
        expect(result.card.shortLabel).toBe(kc.shortLabel);
        expect(result.card.sourceStatus).toBe('draft');
        expect(result.card.reviewedBy).toBeNull();
        expect(result.card.authorityRefs).toEqual([]);
      }
    }
    for (const link of example.taskKcLinks) {
      expect(link.linkedKCs.length).toBeGreaterThanOrEqual(1);
      expect(link.linkedKCs.length).toBeLessThanOrEqual(2);
    }
  });
});
