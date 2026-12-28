import fs from 'node:fs';
import path from 'node:path';
import { parseCardDocument, validateCard, resolveCardKey, ensureCardKey, buildCardWallEntries, buildCardTaskGroups, storyIdOf, cleanDisplayName, deriveCardNickname, stripWaveTags, mergeEnrichedPersonaSeed, cardOwnerKey, cardToProfile, type LearnerCard } from '../card-import.service';

function emptyIndex() {
  return { byKey: new Map<string, string>(), refs: new Map<string, string[]>(), seenInDoc: new Set<string>() };
}

function card(over: Partial<LearnerCard> = {}): LearnerCard {
  return {
    cardKey: 'w6-math-01',
    persona: { nameHint: '高一学生', background: '县城重点高中高一在读，函数基础薄弱' },
    story: {
      visibleOpening: '我这次月考函数只考了 58 分，家长会后天就要开了，我真的不知道从哪补起。',
      followUps: ['你平时函数作业完成情况如何？', '考试时是想不到方法还是算错？', '每天能拿出多少时间补？'],
      goalSeed: { domain: '高中数学·函数', budget: { dailyMinutes: 60, horizonDays: 30, expectedHours: 30 } },
    },
    source: { kind: 'web', ref: 'https://example.com/note/math-01' },
    ...over,
  };
}

describe('card-import：parseCardDocument', () => {
  it('解析 yaml 的 cards 数组', () => {
    const r = parseCardDocument('cards:\n  - cardKey: a-01\n    persona:\n      background: x\n', 'yaml');
    expect(r.parseError).toBeUndefined();
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0].cardKey).toBe('a-01');
  });

  it('解析 json 的 cards 数组', () => {
    const r = parseCardDocument(JSON.stringify({ cards: [{ cardKey: 'a-01' }] }), 'json');
    expect(r.parseError).toBeUndefined();
    expect(r.cards[0].cardKey).toBe('a-01');
  });

  it('缺 cards 数组时报错', () => {
    expect(parseCardDocument('foo: 1\n', 'yaml').parseError).toContain('cards');
  });

  it('语法错误时报错而非抛出', () => {
    const r = parseCardDocument('cards: [1,2', 'json');
    expect(r.parseError).toBeTruthy();
    expect(r.cards).toEqual([]);
  });
});

describe('card-import：validateCard', () => {
  it('合规卡 → ok', () => {
    const r = validateCard(card(), emptyIndex());
    expect(r.status).toBe('ok');
    expect(r.errors).toEqual([]);
  });

  it('cardKey 非法 / 缺失 → error', () => {
    expect(validateCard(card({ cardKey: '' }), emptyIndex()).errors.join()).toContain('cardKey 必填');
    expect(validateCard(card({ cardKey: '中文 key' }), emptyIndex()).errors.join()).toContain('cardKey');
  });

  it('文件内 cardKey 重复 → 第二个报 error', () => {
    const idx = emptyIndex();
    expect(validateCard(card(), idx).status).toBe('ok');
    expect(validateCard(card(), idx).errors.join()).toContain('文件内 cardKey 重复');
  });

  it('库内已存在 → exists 且带 existingProfileId', () => {
    const idx = emptyIndex();
    idx.byKey.set('w6-math-01', 'prof-1');
    const r = validateCard(card(), idx);
    expect(r.status).toBe('exists');
    expect(r.existingProfileId).toBe('prof-1');
  });

  it('库内已存在但字段非法 → error 优先于 exists（防止 update=true 用坏卡覆盖健康档案）', () => {
    const idx = emptyIndex();
    idx.byKey.set('w6-math-01', 'prof-1');
    const r = validateCard(card({ persona: { nameHint: 'x' }, source: {} }), idx);
    expect(r.status).toBe('error');
    expect(r.errors.join()).toContain('background');
    expect(r.existingProfileId).toBeUndefined();
  });

  it('persona.background 缺失 → error（此人是谁必须给）', () => {
    const r = validateCard(card({ persona: { nameHint: 'x' } }), emptyIndex());
    expect(r.status).toBe('error');
    expect(r.errors.join()).toContain('background');
  });

  it('source.kind=web 但 ref 非 http → error（假来源事故防线）', () => {
    const r = validateCard(card({ source: { kind: 'web', ref: '红书笔记截图' } }), emptyIndex());
    expect(r.errors.join()).toContain('http');
  });

  it('source.kind=synthetic 但给了 URL → 告警而非放行伪造链接', () => {
    const r = validateCard(card({ source: { kind: 'synthetic', ref: 'https://example.com/a' } }), emptyIndex());
    expect(r.status).toBe('warn');
    expect(r.warnings.join()).toContain('确认标注是否正确');
  });

  it('source.kind 缺失 / 非法 → error', () => {
    expect(validateCard(card({ source: {} }), emptyIndex()).errors.join()).toContain('source.kind 必填');
    expect(validateCard(card({ source: { kind: 'foo' as 'web' } }), emptyIndex()).errors.join()).toContain('非法');
  });

  it('同源引用撞车 → 同源预警（跨波重渲染高发的确定性哨兵）', () => {
    const idx = emptyIndex();
    idx.refs.set('https://example.com/post/1', ['w5-cook-03']);
    const r = validateCard(card({ source: { kind: 'web', ref: 'https://example.com/post/1' } }), idx);
    expect(r.warnings.join()).toContain('同源预警');
    expect(r.warnings.join()).toContain('w5-cook-03');
  });

  it('内容体量远超窗口容量 → 告警（物理排不进；不再按「与容量不相等」报警）', () => {
    const r = validateCard(
      card({ story: { ...card().story, goalSeed: { budget: { dailyMinutes: 60, horizonDays: 30, expectedHours: 200 } } } }),
      emptyIndex()
    );
    expect(r.warnings.join()).toContain('超过窗口可用容量');
    expect(r.warnings.join()).not.toContain('预算不自洽');
  });

  it('预算自洽 → 无预算告警', () => {
    const r = validateCard(card(), emptyIndex());
    expect(r.warnings.join()).not.toContain('预算');
  });

  it('followUps 非 3 条 → 告警（角色卡故事池契约）', () => {
    const r = validateCard(card({ story: { ...card().story, followUps: ['只有一条'] } }), emptyIndex());
    expect(r.warnings.join()).toContain('followUps');
  });

  it('开场白过短 → 长度告警', () => {
    const r = validateCard(card({ story: { ...card().story, visibleOpening: '想学数学' } }), emptyIndex());
    expect(r.warnings.join()).toContain('visibleOpening 长度');
  });

  it('自带资料：缺 title / 缺正文 → error', () => {
    const noTitle = validateCard(card({ materials: [{ kind: 'book', title: '', content: 'x' }] } as Partial<LearnerCard> as LearnerCard), emptyIndex());
    expect(noTitle.errors.join()).toContain('title 必填');
    const noBody = validateCard(card({ materials: [{ kind: 'book', title: '某书' }] } as Partial<LearnerCard> as LearnerCard), emptyIndex());
    expect(noBody.errors.join()).toContain('content 与 outline 至少给一个');
  });

  it('自带资料：kind 非法 → error；合法 outline 卡通过', () => {
    const badKind = validateCard(card({ materials: [{ kind: 'video' as 'book', title: '某课', outline: ['第1章'] }] } as Partial<LearnerCard> as LearnerCard), emptyIndex());
    expect(badKind.errors.join()).toContain('kind 非法');
    const ok = validateCard(card({ materials: [{ kind: 'book', title: '《统计学习基础》', outline: ['第1章 监督学习', '第2章 线性模型'] }] } as Partial<LearnerCard> as LearnerCard), emptyIndex());
    expect(ok.errors).toEqual([]);
  });
});

describe('card-import：resolveCardKey（历史卡身份回退）', () => {
  it('优先 profile.cardKey（卡库导入写入）', () => {
    expect(resolveCardKey({ cardKey: 'w6-math-01' }, ['w6', 'rw-life-01'])).toBe('w6-math-01');
  });

  it('回退 personaSeed.scenarioCard.personaId（批量导入卡）', () => {
    const p = { personaSeed: { scenarioCard: { personaId: 'rw-life-01' } } };
    expect(resolveCardKey(p, ['w6', 'rw-life-01', '生活'])).toBe('rw-life-01');
  });

  it('tags 回退跳过波次标签 w5/w6（否则整波卡撞成同一个 key）', () => {
    expect(resolveCardKey({}, ['w6', 'rw-school-26'])).toBe('rw-school-26');
    expect(resolveCardKey({}, ['w5'])).toBeNull();
    expect(resolveCardKey({}, ['w6', 'w5'])).toBeNull();
  });

  it('nameHint 符合 cardKey 形态时才回退', () => {
    expect(resolveCardKey({ personaSeed: { nameHint: 'rw-cook-03' } }, [])).toBe('rw-cook-03');
    expect(resolveCardKey({ personaSeed: { nameHint: '高三学生小张' } }, [])).toBeNull();
  });
});

/**
 * ensureCardKey（2026-10-08）：自建卡不带 key 会被导出静默跳过——端到端验证实测到
 * 「卡库自建 1 张 / 导出 0 张」，所以创建时就要把 key 写进档案 JSON。
 */
describe('card-import：ensureCardKey（自建卡补 key）', () => {
  const ID = 'ab12cd34-1111-2222-3333-444455556666';

  it('没有任何 key 来源时补 vl-<profileId 前 8 位>', () => {
    const p = { personaSeed: { nameHint: '夜班便利店店员' } };
    expect(ensureCardKey(p, ID)).toEqual({
      personaSeed: { nameHint: '夜班便利店店员' },
      cardKey: 'vl-ab12cd34',
    });
  });

  it('同一 id 恒得同一个 key（导出/回灌的幂等前提）', () => {
    const a = ensureCardKey({}, ID) as Record<string, unknown>;
    const b = ensureCardKey({}, ID) as Record<string, unknown>;
    expect(a.cardKey).toBe(b.cardKey);
  });

  it('已有显式 cardKey → 原样返回，不覆盖导入卡的 key', () => {
    const p = { cardKey: 'w6-math-01', personaSeed: {} };
    expect(ensureCardKey(p, ID)).toBe(p);
  });

  it('personaId / nameHint / tags 任一能解析出 key → 原样返回', () => {
    const byPersonaId = { personaSeed: { scenarioCard: { personaId: 'rw-life-01' } } };
    const byNameHint = { personaSeed: { nameHint: 'rw-cook-03' } };
    const byTags = { personaSeed: {} };
    expect(ensureCardKey(byPersonaId, ID)).toBe(byPersonaId);
    expect(ensureCardKey(byNameHint, ID)).toBe(byNameHint);
    expect(ensureCardKey(byTags, ID, ['w6', 'rw-school-26'])).toBe(byTags);
  });

  it('波次标签（w5/w6）不算 key → 照补', () => {
    const p = { personaSeed: {} };
    expect(ensureCardKey(p, ID, ['w6', 'w5'])).toEqual({ personaSeed: {}, cardKey: 'vl-ab12cd34' });
  });

  it('空 profile（批量创建骨架）也能补 key，且不动原对象', () => {
    const p: Record<string, unknown> = {};
    const out = ensureCardKey(p, ID);
    expect(out.cardKey).toBe('vl-ab12cd34');
    expect(p.cardKey).toBeUndefined();
  });
});

describe('card-import：卡墙索引映射（buildCardWallEntries，2026-10-05 卡库改版）', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'prof-1',
    userId: 'user-1',
    profile: JSON.stringify({
      personaSeed: {
        nameHint: '高一学生',
        scenarioCard: { cardKey: 'w6-math-01', opening: '我这次月考函数只考了 58 分。', sourceKind: 'web' },
      },
      cardKey: 'w6-math-01',
    }),
    tags: JSON.stringify(['w6-math-01', '数学', '函数']),
    learningGoal: '高中数学·函数',
    knowledgeLevel: 'beginner',
    presetKey: null,
    users: { name: '小陈', email: 'c1@vl.local' },
    ...over,
  });

  it('解析 personaSeed.scenarioCard 展示字段；preset 按 presetKey 判定', () => {
    const [a] = buildCardWallEntries([row()]);
    expect(a.cardKey).toBe('w6-math-01');
    expect(a.name).toBe('高一学生');
    expect(a.opening).toContain('58 分');
    expect(a.sourceKind).toBe('web');
    expect(a.preset).toBe(false);
    expect(a.userId).toBe('user-1');
  });

  /* 2026-10-27 用户「内部的信息密度也不高」：卡面此前没有任何「这张卡能开几节课」的读数，
     而创建实例时恰恰要按任务勾选——任务数从故事池直接数，与派生前勾任务的同源。 */
  it('taskCount 取故事池长度（卡面读数）；无故事池 / 坏 JSON 记 0 不抛', () => {
    const withPool = buildCardWallEntries([row({
      profile: JSON.stringify({
        personaSeed: { nameHint: '有故事' },
        storyPool: [{ id: 'story-1', title: '亏了三万的那只基金' }, { id: 'story-2', title: 'B' }, { id: 'story-3', title: 'C' }],
      }),
    })])[0];
    expect(withPool.taskCount).toBe(3);
    // 首个任务标题：卡面上真正会被开的那节课（目标抽象、任务具体）
    expect(withPool.firstTaskTitle).toBe('亏了三万的那只基金');
    const noPool = buildCardWallEntries([row({ profile: JSON.stringify({ personaSeed: { nameHint: '无故事' } }) })])[0];
    expect(noPool.taskCount).toBe(0);
    expect(noPool.firstTaskTitle).toBeNull();
    // 无标题的故事不编造占位文案
    const untitled = buildCardWallEntries([row({
      profile: JSON.stringify({ storyPool: [{ id: 's1' }] }),
    })])[0];
    expect(untitled.taskCount).toBe(1);
    expect(untitled.firstTaskTitle).toBeNull();
    const bad = buildCardWallEntries([row({ profile: '{oops' })])[0];
    expect(bad.taskCount).toBe(0);
    expect(bad.firstTaskTitle).toBeNull();
  });

  /* 2026-11-10 口径统一：实例判据 = derivedFrom ∪ origin（instance-scope.INSTANCE_MARKER_KEYS）。
     此前卡墙只认 derivedFrom，批量实验建的实例（只写 origin）被当身份卡上墙。 */
  it('isInstance：derivedFrom 与 origin 任一存在即实例，模板卡两者都没有', () => {
    const template = buildCardWallEntries([row()])[0];
    expect(template.isInstance).toBe(false);
    expect(template.derivedFrom).toBeNull();
    const cloned = buildCardWallEntries([row({
      profile: JSON.stringify({ derivedFrom: { profileId: 'src-1', name: '源卡' } }),
    })])[0];
    expect(cloned.isInstance).toBe(true);
    expect(cloned.derivedFrom).toBe('源卡');
    const batch = buildCardWallEntries([row({
      profile: JSON.stringify({ origin: { kind: 'batch-experiment', runId: 'run-1' } }),
    })])[0];
    expect(batch.isInstance).toBe(true);
    // 批量实例没有来源卡名
    expect(batch.derivedFrom).toBeNull();
  });

  it('name 回退链：nameHint → displayName → cardKey → email；坏 JSON 降级占位不抛', () => {
    const noHint = buildCardWallEntries([row({ profile: JSON.stringify({ personaSeed: { scenarioCard: { cardKey: 'k-1' } } }) })])[0];
    expect(noHint.name).toBe('小陈');
    const bad = buildCardWallEntries([row({ profile: '{oops' })])[0];
    // 坏 JSON 也从 tags 兜底出 key（跳过波次标签的同款过滤），占位展示更准确
    expect(bad.cardKey).toBe('w6-math-01');
    expect(bad.name).toBe('小陈');
  });

  it('scenarioCard 缺 cardKey 的存量卡由 tags[0] 兜底（导入时恒写入）', () => {
    const legacy = buildCardWallEntries([row({
      profile: JSON.stringify({ personaSeed: { nameHint: '老卡' } }),
      tags: JSON.stringify(['legacy-key-01', '标签']),
    })])[0];
    expect(legacy.cardKey).toBe('legacy-key-01');
  });

  it('昵称链（2026-10-05）：seed.nickname > nameHint > users.name 清理版 > key；users.name 批次产物名取括号内人设短语', () => {
    const rows = [
      row({ profile: JSON.stringify({ personaSeed: { nickname: '想啃西瓜书的研究生', scenarioCard: { cardKey: 'k1' } } }) }),
      row({ id: 'p2', userId: 'u2', profile: JSON.stringify({ personaSeed: { nameHint: '高一学生', scenarioCard: { cardKey: 'k2' } } }) }),
      row({ id: 'p3', userId: 'u3', profile: JSON.stringify({ personaSeed: { scenarioCard: { cardKey: 'k3' } } }), users: { name: 'rw-wild6-03（24岁广告公司文案）', email: 'x@vl.local' } }),
    ];
    const [a, b, c] = buildCardWallEntries(rows);
    expect(a.name).toBe('想啃西瓜书的研究生');
    expect(b.name).toBe('高一学生');
    expect(c.name).toBe('24岁广告公司文案');
  });

  it('卡面标签剔 cardKey 自身与波次标签（demo 面貌不入批次代号）', () => {
    const [e] = buildCardWallEntries([row({ tags: JSON.stringify(['k-1', 'w6', 'w5', '数学']) , profile: JSON.stringify({ personaSeed: { scenarioCard: { cardKey: 'k-1' } } }) })]);
    expect(e.tags).toEqual(['数学']);
  });

  it('预置卡 preset=true', () => {
    const [p] = buildCardWallEntries([row({ presetKey: 'retiree-photography' })]);
    expect(p.preset).toBe(true);
  });

  /* 2026-12-17：分诊守门哨兵（故事 goalSeed.expectPlan=false）在卡面标 triage，卡墙据此排除。
     导入后的画像没有顶层 eval（或为 null），可靠判据是 storyPool[].goalSeed.expectPlan。 */
  it('triage 字段：故事池任一条 goalSeed.expectPlan=false 即 true；普通卡 false', () => {
    const normal = buildCardWallEntries([row()])[0];
    expect(normal.triage).toBe(false);
    const normalExplicit = buildCardWallEntries([row({
      profile: JSON.stringify({
        personaSeed: { nameHint: '普通卡' },
        storyPool: [{ id: 'story-1', title: 'A', goalSeed: { expectPlan: true } }],
      }),
    })])[0];
    expect(normalExplicit.triage).toBe(false);
    const triage = buildCardWallEntries([row({
      profile: JSON.stringify({
        eval: null,
        personaSeed: { nameHint: '分诊哨兵', scenarioCard: { expectPlan: false } },
        storyPool: [{ id: 'story-1', title: '哨兵故事', goalSeed: { expectPlan: false } }],
      }),
    })])[0];
    expect(triage.triage).toBe(true);
    // 顶层 eval 显式 triage 也认（兜底）；多故事任一条为哨兵即整卡视为 triage
    const byEval = buildCardWallEntries([row({
      profile: JSON.stringify({ eval: { expect: 'triage' }, storyPool: [] }),
    })])[0];
    expect(byEval.triage).toBe(true);
    const multi = buildCardWallEntries([row({
      profile: JSON.stringify({
        storyPool: [
          { id: 'story-1', title: '普通', goalSeed: { expectPlan: true } },
          { id: 'story-2', title: '哨兵', goalSeed: { expectPlan: false } },
        ],
      }),
    })])[0];
    expect(multi.triage).toBe(true);
  });

  /* 2026-10-29 卡库不是账号：模板卡 userId=null、users 关联为 null，展示名不得依赖账号 */
  it('users=null 的纯档案卡：展示链走 nickname → nameHint → cardKey，userId 原样为 null', () => {
    const [byNickname] = buildCardWallEntries([row({
      userId: null,
      users: null,
      profile: JSON.stringify({ personaSeed: { nickname: '想啃西瓜书的研究生', nameHint: '研究生' }, cardKey: 'k-nick' }),
    })]);
    expect(byNickname.userId).toBeNull();
    expect(byNickname.name).toBe('想啃西瓜书的研究生');
    expect(byNickname.email).toBeNull();

    const [byHint] = buildCardWallEntries([row({
      userId: null,
      users: null,
      profile: JSON.stringify({ personaSeed: { nameHint: '高一学生' }, cardKey: 'k-hint' }),
    })]);
    expect(byHint.name).toBe('高一学生');

    // 无 nickname / nameHint：回退 cardKey；坏 JSON 也从 tags 兜底出 key
    const [byKey] = buildCardWallEntries([row({
      userId: null,
      users: null,
      profile: JSON.stringify({ cardKey: 'k-only-key' }),
    })]);
    expect(byKey.name).toBe('k-only-key');

    const [badJson] = buildCardWallEntries([row({ userId: null, users: null, profile: '{oops' })]);
    expect(badJson.cardKey).toBe('w6-math-01');
    expect(badJson.name).toBe('w6-math-01');
    expect(badJson.email).toBeNull();
  });

  it('cardOwnerKey：card-<profileId>（material-store 会清洗非法字符，uuid 安全）', () => {
    expect(cardOwnerKey('ab12cd34-1111-2222-3333-444455556666')).toBe('card-ab12cd34-1111-2222-3333-444455556666');
  });
});

describe('card-import：cleanDisplayName（批次产物名清理）', () => {
  it('ID（人设短语）取括号内短语', () => {
    expect(cleanDisplayName('rw-wild6-03（24岁广告公司文案）')).toBe('24岁广告公司文案');
    expect(cleanDisplayName('vl-x1(half-width)')).toBe('half-width');
  });
  it('正常名/空值原样', () => {
    expect(cleanDisplayName('研一学生小陈')).toBe('研一学生小陈');
    expect(cleanDisplayName('rw-plain-id')).toBe('rw-plain-id');
    expect(cleanDisplayName(null)).toBeNull();
    expect(cleanDisplayName('')).toBeNull();
  });
});

describe('card-import：存量卡规范化（deriveCardNickname / stripWaveTags，2026-10-05）', () => {
  it('昵称推导：竖线/括号族取人设短语；key 形态 nameHint 跳过走 users.name；已有 nickname 不重复派生', () => {
    expect(deriveCardNickname({ nameHint: 'rw-school-02｜二年级学生家长·社区快递驿站店主' }, null)).toBe('二年级学生家长·社区快递驿站店主');
    expect(deriveCardNickname({ nameHint: 'rw-int6-07（24岁广告公司文案）' }, null)).toBe('24岁广告公司文案');
    expect(deriveCardNickname({ nameHint: '高一学生' }, null)).toBe('高一学生');
    expect(deriveCardNickname({ nameHint: 'w6-math-01' }, 'rw-wild6-03（重度玩家）')).toBe('重度玩家');
    expect(deriveCardNickname({ nameHint: 'w6-math-01' }, 'rw-plain-id')).toBeNull();
    expect(deriveCardNickname({ nickname: '已有' }, '任意')).toBeNull();
  });

  it('波次标签剔除：w0/w5/w6 全剔，普通标签与 cardKey 锚保留', () => {
    expect(stripWaveTags(['k-1', 'w0', 'w5', 'w6', '数学', 'W12'])).toEqual(['k-1', '数学']);
  });
});

describe('card-import：富化合并保留显式 nickname（#14）', () => {
  it('显式 nickname 不被富化产物覆盖；scenarioCard 原样带回', () => {
    const enriched = { nameHint: '24岁广告公司文案', background: '某广告公司文案' };
    const seed = { nickname: '想啃西瓜书的研究生', scenarioCard: { cardKey: 'k1', opening: 'x' } };
    const merged = mergeEnrichedPersonaSeed(enriched, seed);
    expect(merged.nickname).toBe('想啃西瓜书的研究生');
    expect(merged.nameHint).toBe('24岁广告公司文案');
    expect(merged.scenarioCard).toEqual({ cardKey: 'k1', opening: 'x' });
  });

  it('无显式 nickname 时维持富化产物（不凭空回填），并仍带 scenarioCard', () => {
    const merged = mergeEnrichedPersonaSeed({ nameHint: '高一学生' }, { scenarioCard: { cardKey: 'k2' } });
    expect(merged.nickname).toBeUndefined();
    expect((merged as { nameHint?: string }).nameHint).toBe('高一学生');
    expect(merged.scenarioCard).toEqual({ cardKey: 'k2' });
  });

  it('空白 nickname 视为未提供', () => {
    expect(mergeEnrichedPersonaSeed({}, { nickname: '   ' }).nickname).toBeUndefined();
  });

  it('导入卡展示名：nickname 经富化保留后仍是卡面名，而不是背景派生的 nameHint', () => {
    const merged = mergeEnrichedPersonaSeed(
      { nameHint: '县城重点高中高一在读，函数基础薄弱' },
      { nickname: '想补函数的高一学生', scenarioCard: { cardKey: 'k3' } },
    );
    const [entry] = buildCardWallEntries([{
      id: 'p9', userId: 'u9', profile: JSON.stringify({ personaSeed: merged }), tags: null,
      learningGoal: '高中数学', knowledgeLevel: 'beginner', presetKey: null, users: { name: null, email: null },
    }]);
    expect(entry.name).toBe('想补函数的高一学生');
  });
});

/* 卡 → 虚拟学习者（2026-10-16 用户拍板：卡=身份模板、卡库=身份池，选卡 + 勾任务 → 派生实例） */
describe('card-import：buildCardTaskGroups / storyIdOf（派生前勾任务的数据源）', () => {
  const taskRow = (over: Record<string, unknown> = {}) => ({
    id: 'p1', userId: 'u1',
    profile: JSON.stringify({
      personaSeed: { nickname: '想啃西瓜书的研究生', scenarioCard: { cardKey: 'k1' } },
      storyPool: [
        { id: 'story_a', title: '逻辑回归推导', visibleOpening: '最大似然我卡住了。' },
        { id: 'story_b', title: '学习率怎么选', visibleOpening: '' },
      ],
    }),
    tags: null, learningGoal: '机器学习基础', knowledgeLevel: 'beginner', source: 'custom',
    knownConcepts: null, struggleConcepts: null, personalityTraits: null, presetKey: null, notes: null, createdAt: new Date(),
    // users.name / email 在 Prisma schema 里非空（关联账号必有），夹具不能用 null 蒙混
    users: { name: '甲', email: 'jia@example.com' },
    ...over,
  });

  it('逐卡给任务 id + 标题 + 开场白（空开场白归一为 null）', () => {
    const [g] = buildCardTaskGroups([taskRow()], ['p1']);
    expect(g.name).toBe('想啃西瓜书的研究生');
    expect(g.tasks).toEqual([
      { id: 'story_a', title: '逻辑回归推导', opening: '最大似然我卡住了。' },
      { id: 'story_b', title: '学习率怎么选', opening: null },
    ]);
  });

  it('缺 id 的故事按序位兜底、缺 title 的给占位名（面板不出现无名行）', () => {
    const [g] = buildCardTaskGroups([taskRow({
      profile: JSON.stringify({ storyPool: [{ title: '' }, { id: 'story_ok', title: '有 id' }] }),
    })], ['p1']);
    expect(g.tasks.map((t) => t.id)).toEqual(['story-1', 'story_ok']);
    expect(g.tasks[0].title).toBe('任务 1');
  });

  it('无故事池的卡给空任务表（面板据此说「派不出」而不是静默派个没任务的实例）', () => {
    const [g] = buildCardTaskGroups([taskRow({ profile: JSON.stringify({ personaSeed: {} }) })], ['p1']);
    expect(g.tasks).toEqual([]);
  });

  it('请求里不存在的卡直接跳过（不产出无主分组）', () => {
    expect(buildCardTaskGroups([taskRow()], ['p1', 'ghost'])).toHaveLength(1);
  });

  it('任务 id 口径与克隆挑选同源：无 id / 空白 id 的故事两边算出同一个键', () => {
    const stories = [{ title: 'a' }, { id: 'story_ok', title: 'b' }, { id: '  ', title: 'c' }];
    expect(stories.map((s, i) => storyIdOf(s, i))).toEqual(['story-1', 'story_ok', 'story-3']);
  });
});

/**
 * 场景卡时间模型（2026-12-10 用户口径）：expectedHours 是内容体量参考，daily×days 是窗口容量，
 * 两者不必相等；只有「内容量 > 容量」才是物理上排不进的告警。硬截止（deadline）可选，
 * 声明了就要能读出「什么时候」，否则等于没声明。
 */
describe('card-import：validateCard 的时间口径', () => {
  const withBudget = (budget: Record<string, unknown>) => card({
    story: {
      visibleOpening: '我下周就要交初稿了，但文献综述这章完全不知道怎么组织，想请你帮我理一条能自己写下去的路子。',
      followUps: ['卡在哪', '想拿到什么', '时间怎么安排'],
      goalSeed: { budget },
    },
  });

  it('内容体量远小于窗口容量（6h vs 105 天×45 分钟）→ 不告警', () => {
    const r = validateCard(withBudget({ dailyMinutes: 45, horizonDays: 105, expectedHours: 6 }), emptyIndex());
    expect(r.warnings.join()).not.toContain('不自洽');
    expect(r.warnings.join()).not.toContain('超过窗口可用容量');
  });

  it('内容体量超过窗口容量 → 告警（物理排不进，不是估计误差）', () => {
    const r = validateCard(withBudget({ dailyMinutes: 30, horizonDays: 7, expectedHours: 20 }), emptyIndex());
    expect(r.warnings.join()).toContain('超过窗口可用容量');
  });

  it('硬截止声明完整 → 不产生 deadline 相关告警', () => {
    const r = validateCard(withBudget({
      dailyMinutes: 45, horizonDays: 105, expectedHours: 6,
      deadline: { kind: 'exam', text: '期末全校统考', date: '2027-01-15', daysLeft: 36 },
    }), emptyIndex());
    expect(r.warnings.join()).not.toContain('deadline');
  });

  it('deadline 只有 kind 没有「什么时候」→ 告警缺内容', () => {
    const r = validateCard(withBudget({ dailyMinutes: 45, horizonDays: 30, expectedHours: 12, deadline: { kind: 'exam' } }), emptyIndex());
    expect(r.warnings.join()).toContain('budget.deadline 缺内容');
  });

  it('deadline.kind 非法 / date 非 ISO / daysLeft 非正 → 各自告警', () => {
    const r = validateCard(withBudget({
      dailyMinutes: 45, horizonDays: 30, expectedHours: 12,
      deadline: { kind: '考试', text: '期末', date: '1/15', daysLeft: -3 },
    }), emptyIndex());
    const w = r.warnings.join();
    expect(w).toContain('budget.deadline.kind 非法');
    expect(w).toContain('budget.deadline.date 建议 YYYY-MM-DD');
    expect(w).toContain('budget.deadline.daysLeft 应为正数');
  });

  it('deadline 不是对象 → error（整卡不能导入）', () => {
    const r = validateCard(withBudget({ dailyMinutes: 45, horizonDays: 30, expectedHours: 12, deadline: 'exam' }), emptyIndex());
    expect(r.errors.join()).toContain('budget.deadline 必须是对象');
  });

  /* 2026-12-10 跑课暴露：F100（裁员危机）开场被追加「每天 20 分钟 / 内容量 1.5 小时」。
     分诊负样本要声明 expectPlan=false；eval.expect=triage 却没声明时校验给出提醒。 */
  it('expectPlan 非布尔 → error', () => {
    const r = validateCard(card({
      story: { ...card().story, goalSeed: { budget: { dailyMinutes: 45, horizonDays: 30, expectedHours: 12 }, expectPlan: 'false' } },
    }), emptyIndex());
    expect(r.errors.join()).toContain('expectPlan 必须是布尔值');
  });

  it('eval.expect=triage 但未声明 expectPlan=false → 提醒（否则开场会注入时间自述）', () => {
    const triageCard = card({
      story: { ...card().story, goalSeed: { budget: { dailyMinutes: 45, horizonDays: 30, expectedHours: 12 } } },
      eval: { expect: 'triage' },
    });
    expect(validateCard(triageCard, emptyIndex()).warnings.join()).toContain('expectPlan=false');
  });

  it('声明 expectPlan=false 的分诊卡不再提醒；cardToProfile 把它写进 scenarioCard', () => {
    const triageCard = card({
      story: { ...card().story, goalSeed: { budget: { dailyMinutes: 45, horizonDays: 30, expectedHours: 12 }, expectPlan: false } },
      eval: { expect: 'triage' },
    });
    expect(validateCard(triageCard, emptyIndex()).warnings.join()).not.toContain('expectPlan=false');
    const profile = cardToProfile(triageCard) as { personaSeed: { scenarioCard: { expectPlan: boolean } } };
    expect(profile.personaSeed.scenarioCard.expectPlan).toBe(false);
  });

  it('普通卡 cardToProfile 默认 expectPlan=true（存量卡行为不变）', () => {
    const profile = cardToProfile(card()) as { personaSeed: { scenarioCard: { expectPlan: boolean } } };
    expect(profile.personaSeed.scenarioCard.expectPlan).toBe(true);
  });

  it('富人设与双层故事字段（personalityTraits / hiddenDetails / disclosurePlan / stories[]）无损保留并抬升到顶层', () => {
    const richCard: LearnerCard = {
      ...card(),
      knowledgeLevel: 'intermediate',
      persona: {
        nameHint: '大二工科生小林',
        age: 19,
        occupation: '本科二年级学生',
        background: '线性代数能算矩阵乘法但证明题卡壳',
        availableTime: 'moderate',
        cognitiveLoadTolerance: 'low',
        overloadReaction: '一次给超过两个定义就会愣住要求退回上一步',
        personalityTraits: {
          verbosity: 'terse',
          enthusiasm: 'normal',
          confusionStyle: 'hinting',
          patience: 'normal',
          questionStyle: 'clarifying',
          emotionalRange: 'flat',
        },
        knownConcepts: ['矩阵乘法', '行列式展开'],
        struggleConcepts: ['向量组秩', '线性相关几何意义'],
      },
      story: {
        title: '向量组秩的几何意义',
        sourceType: 'study',
        storyOutline: '期末统考前做证明题毫无头绪',
        triggerEvent: '昨晚刷真题连错三道证明',
        visibleOpening: '我行列式都会算，一到证明向量组线性相关就完全不知道从哪下手。',
        followUps: ['能算出矩阵的秩，但不知道秩和方程组解有什么关系。', '能自己讲清楚证明题为什么这么设。', '只有周末能整块学，平时每次最多半小时。'],
        hiddenDetails: ['只背过极大无关组定义，从没画过二维三维投影'],
        misdiagnosis: '以为是多刷几套证明题模板就能过',
        pressurePoints: ['被直接抛一堆抽象定理'],
        behaviorHooks: ['先问具体二维例子'],
        disclosurePlan: { opening: '直接问证明题怎么下手', idealProbe: '先问秩和方程组解空间的关系' },
        goalSeed: { domain: '线性代数前四章', budget: { dailyMinutes: 30, horizonDays: 30, expectedHours: 6 } },
      },
      stories: [
        {
          id: 'story-1',
          title: '向量组秩的几何意义',
          visibleOpening: '我行列式都会算，一到证明向量组线性相关就完全不知道从哪下手。',
          hiddenDetails: ['只背过极大无关组定义'],
          goalSeed: { domain: '线性代数前四章', budget: { dailyMinutes: 30, horizonDays: 30, expectedHours: 6 } },
        },
        {
          id: 'story-2',
          title: '特征值与相似对角化衔接',
          visibleOpening: '前面秩刚理顺，特征值这章又把几何意义搞丢了。',
          goalSeed: { domain: '特征值与二次型', budget: { dailyMinutes: 30, horizonDays: 21, expectedHours: 4 } },
        },
      ],
    };
    const profile = cardToProfile(richCard) as Record<string, unknown>;
    expect(profile.cognitiveLoadTolerance).toBe('low');
    expect(profile.personalityTraits).toEqual(richCard.persona?.personalityTraits);
    expect(profile.overloadReaction).toBe('一次给超过两个定义就会愣住要求退回上一步');
    expect(profile.knownConcepts).toEqual(['矩阵乘法', '行列式展开']);
    const pool = profile.storyPool as Array<Record<string, unknown>>;
    expect(pool).toHaveLength(2);
    expect(pool[0].hiddenDetails).toEqual(['只背过极大无关组定义']);
    expect(pool[1].id).toBe('story-2');
    expect(pool[1].title).toBe('特征值与相似对角化衔接');
  });
});

describe('系统内置 60 张认知体系卡库文档全量校验', () => {
  const CARDS_DIR = path.resolve(__dirname, '../../../../../../virtual-learners/cards');

  it('golden-100 (36) / frontier-100 (24) / virtual-learners-200 (60) 全量通过 validateCard 且无非合成告警', () => {
    const goldenRaw = fs.readFileSync(path.join(CARDS_DIR, 'golden-100.json'), 'utf8');
    const frontierRaw = fs.readFileSync(path.join(CARDS_DIR, 'frontier-100.json'), 'utf8');
    const allRaw = fs.readFileSync(path.join(CARDS_DIR, 'virtual-learners-200.json'), 'utf8');

    const golden = parseCardDocument(goldenRaw, 'json');
    const frontier = parseCardDocument(frontierRaw, 'json');
    const all = parseCardDocument(allRaw, 'json');

    expect(golden.parseError).toBeUndefined();
    expect(frontier.parseError).toBeUndefined();
    expect(all.parseError).toBeUndefined();
    expect(golden.cards).toHaveLength(36);
    expect(frontier.cards).toHaveLength(24);
    expect(all.cards).toHaveLength(60);

    const reports = all.cards.map((c) => validateCard(c, emptyIndex()));
    const errors = reports.filter((r) => r.errors.length > 0);
    const unexpectedWarnings = reports.filter((r) => r.warnings.some((w) => !w.includes('合成来源')));
    expect(errors).toEqual([]);
    expect(unexpectedWarnings).toEqual([]);

    // 确认每张卡均可正常转成完整 profile 且无损保留人设行为字段与多阶段故事池
    for (const c of all.cards) {
      const profile = cardToProfile(c) as Record<string, unknown>;
      expect(profile.personalityTraits).toBeDefined();
      expect(profile.cognitiveLoadTolerance).toBeDefined();
      expect(Array.isArray(profile.storyPool)).toBe(true);
      if (c.eval?.expect !== 'triage') {
        expect(c.eval?.expect).not.toBe('answer_only');
      }
    }
  });
});
