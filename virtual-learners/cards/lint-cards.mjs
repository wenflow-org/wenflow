/**
 * 虚拟学习者卡库质量门禁（2026-12-16 认知体系精简版 v3）。
 *
 * 用法：node virtual-learners/cards/lint-cards.mjs [file]
 * 默认检查 virtual-learners/cards/virtual-learners-200.json，并核对 golden-100.json + frontier-100.json 合并一致性。
 */
import fs from 'node:fs';
import path from 'node:path';

const DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const TARGET = process.argv[2] ? path.resolve(process.argv[2]) : path.join(DIR, 'virtual-learners-200.json');

const ENUMS = {
  knowledgeLevel: new Set(['beginner', 'elementary', 'intermediate', 'advanced']),
  availableTime: new Set(['minimal', 'moderate', 'abundant']),
  cognitiveLoadTolerance: new Set(['low', 'normal', 'high']),
  techComfort: new Set(['low', 'medium', 'high']),
  learningStyle: new Set(['reading', 'watching', 'doing', 'listening']),
  motivationType: new Set(['career', 'interest', 'necessity', 'social']),
  verbosity: new Set(['terse', 'normal', 'verbose']),
  enthusiasm: new Set(['low', 'normal', 'high']),
  confusionStyle: new Set(['direct', 'hinting']),
  patience: new Set(['low', 'normal', 'high']),
  questionStyle: new Set(['none', 'clarifying', 'challenging']),
  emotionalRange: new Set(['flat', 'moderate', 'expressive']),
  expect: new Set(['path', 'path_after_reframe', 'triage']),
  tier: new Set(['smoke-12', 'core-24', 'longitudinal-24']),
};

const TEMPLATE_BG_RE = /^[「“"][^」”"]{2,120}[」”"]\s*诉求的虚拟学习者/;
const TEMPLATE_FU_RE = /你现在卡在哪一步？——（补充：|能按这个目标验收就行/;
const BROKEN_LATEX_RE = /\$([^$]{1,80})\$/g;
const BROKEN_LATEX_INNER_RE = /(?<!\\)\b(?:ge|le|mu|phi|times|alpha|Delta)\b|(?<!\\)text\{|^lg\s+p-h$|(?<!\\)\bhat\{/;

function hasLongOverlap(a, b, len = 22) {
  const s1 = String(a || '').replace(/\s+/g, '');
  const s2 = String(b || '').replace(/\s+/g, '');
  if (s1.length < len || s2.length < len) return false;
  for (let i = 0; i <= s2.length - len; i += 4) {
    const sub = s2.slice(i, i + len);
    if (s1.includes(sub)) return true;
  }
  return false;
}

export function lintCard(card) {
  const errors = [];
  const warnings = [];
  const p = card.persona || {};
  const s = card.story || {};
  const gs = s.goalSeed || {};
  const ev = card.eval || {};

  if (!card.cardKey) errors.push('缺 cardKey');
  if (!card.nickname || /^想(?:搞懂|解决)/.test(card.nickname)) {
    errors.push('nickname 应为人物称呼短语，不应以「想搞懂/想解决」开头');
  }
  if (!ENUMS.knowledgeLevel.has(card.knowledgeLevel)) {
    errors.push(`knowledgeLevel 非法或缺失: ${card.knowledgeLevel}`);
  }

  if (!p.nameHint || /^想(?:搞懂|解决)/.test(p.nameHint)) errors.push('persona.nameHint 应为人物名');
  if (typeof p.age !== 'number' || p.age < 10 || p.age > 80) errors.push('persona.age 缺失或越界');
  if (!p.occupation) errors.push('persona.occupation 缺失');
  if (!p.education) errors.push('persona.education 缺失');
  if (!p.background || TEMPLATE_BG_RE.test(p.background)) errors.push('persona.background 缺失或仍为机械模板前缀');

  for (const field of ['availableTime', 'cognitiveLoadTolerance', 'techComfort', 'learningStyle', 'motivationType']) {
    if (!ENUMS[field].has(p[field])) errors.push(`persona.${field} 缺失或非法: ${p[field]}`);
  }
  if (!p.overloadReaction) errors.push('persona.overloadReaction 缺失');

  const traits = p.personalityTraits || {};
  for (const tk of ['verbosity', 'enthusiasm', 'confusionStyle', 'patience', 'questionStyle', 'emotionalRange']) {
    if (!ENUMS[tk].has(traits[tk])) errors.push(`personalityTraits.${tk} 缺失或非法: ${traits[tk]}`);
  }

  for (const arrField of ['knownConcepts', 'struggleConcepts', 'failurePatterns']) {
    if (!Array.isArray(p[arrField]) || p[arrField].length < 2) errors.push(`persona.${arrField} 至少 2 项`);
  }
  if (!Array.isArray(p.voiceSamples) || p.voiceSamples.length !== 2) {
    errors.push('persona.voiceSamples 须恰好 2 句口语原话');
  }

  const opening = String(s.visibleOpening || '').trim();
  if (opening.length < 30 || opening.length > 600) errors.push(`story.visibleOpening 长度不合规: ${opening.length}`);
  if (!Array.isArray(s.followUps) || s.followUps.length !== 3 || s.followUps.some((x) => !String(x || '').trim())) {
    errors.push('story.followUps 须恰好 3 条非空');
  } else if (s.followUps.some((x) => TEMPLATE_FU_RE.test(x))) {
    errors.push('story.followUps 仍含八股文模板');
  }
  if (!s.storyOutline) errors.push('story.storyOutline 缺失');
  if (!Array.isArray(s.hiddenDetails) || s.hiddenDetails.length < 1) errors.push('story.hiddenDetails 缺失');
  if (!s.misdiagnosis) errors.push('story.misdiagnosis 缺失');
  if (!s.disclosurePlan || !s.disclosurePlan.idealProbe) errors.push('story.disclosurePlan.idealProbe 缺失');

  if (ev.focus) {
    if (hasLongOverlap(p.background, ev.focus)) errors.push('persona.background 疑似直接照抄 eval.focus 剧透');
    if (Array.isArray(s.followUps) && hasLongOverlap(s.followUps[0], ev.focus)) {
      errors.push('story.followUps[0] 疑似直接照抄 eval.focus 剧透');
    }
  }

  if (!ENUMS.expect.has(ev.expect)) errors.push(`eval.expect 非法: ${ev.expect}`);
  if (!ENUMS.tier.has(ev.tier)) errors.push(`eval.tier 非法或缺失: ${ev.tier}`);
  if (!Array.isArray(ev.targetCapabilities) || ev.targetCapabilities.length < 1) {
    errors.push('eval.targetCapabilities 至少标注 1 项能力');
  }

  if (ev.expect === 'triage' && gs.expectPlan !== false) {
    errors.push(`eval.expect=${ev.expect} 时必须声明 story.goalSeed.expectPlan=false`);
  }

  const budget = gs.budget || {};
  if (gs.expectPlan !== false && budget.dailyMinutes && budget.horizonDays && budget.expectedHours) {
    const cap = (Number(budget.dailyMinutes) * Number(budget.horizonDays)) / 60;
    if (Number(budget.expectedHours) > cap + 0.5) {
      errors.push(`内容体量 ${budget.expectedHours}h 超出窗口容量 ${cap.toFixed(1)}h`);
    }
  }
  if (ev.expect !== 'triage') {
    if (Number(budget.horizonDays || 0) < 21) {
      errors.push(`正向教学卡须满足持续性：horizonDays(${budget.horizonDays}) 必须 >= 21 天`);
    }
    if (Number(budget.expectedHours || 0) < 8) {
      errors.push(`正向教学卡须具体系体量：expectedHours(${budget.expectedHours}) 必须 >= 8 小时`);
    }
    const cs = ev.cognitiveShift || {};
    if (!cs.from || !cs.to || !cs.whyNotOneShotAI) {
      errors.push('正向教学卡必须声明 eval.cognitiveShift（from/to/whyNotOneShotAI）');
    }
  }
  if (ev.group === 'C' && (!budget.deadline || typeof budget.deadline !== 'object')) {
    errors.push('C 组应试卡必须声明 story.goalSeed.budget.deadline');
  }

  const rawText = JSON.stringify(card);
  for (const m of rawText.matchAll(BROKEN_LATEX_RE)) {
    if (BROKEN_LATEX_INNER_RE.test(m[1])) {
      errors.push(`检测到损坏的 LaTeX 语法（$${m[1]}$）`);
      break;
    }
  }

  if (ev.tier === 'longitudinal-24' && ((!Array.isArray(card.stories) || card.stories.length < 2) || !ev.simScript)) {
    errors.push('longitudinal-24 必须同时包含多阶段 stories[] (>=2) 与 eval.simScript');
  }

  return { errors, warnings };
}

const doc = JSON.parse(fs.readFileSync(TARGET, 'utf8'));
const cards = doc.cards || [];
const dist = {
  knowledgeLevel: {},
  availableTime: {},
  cognitiveLoadTolerance: {},
  techComfort: {},
  expect: {},
  tier: {},
  verbosity: {},
  questionStyle: {},
  group: {},
  withMaterials: 0,
  withDeadline: 0,
  withMultiStory: 0,
  withSchoolAnchor: 0,
};

let totalErrors = 0;
let totalWarnings = 0;
const seenKeys = new Set();

for (const c of cards) {
  if (seenKeys.has(c.cardKey)) {
    console.error(`[DUPLICATE] ${c.cardKey}`);
    totalErrors++;
  }
  seenKeys.add(c.cardKey);
  const { errors, warnings } = lintCard(c);
  totalErrors += errors.length;
  totalWarnings += warnings.length;
  if (errors.length || warnings.length) {
    console.log(`\n[${c.cardKey}] errors=${errors.length} warnings=${warnings.length}`);
    for (const e of errors) console.log(`  ERR: ${e}`);
    for (const w of warnings) console.log(`  WARN: ${w}`);
  }
  const inc = (obj, k) => { obj[k] = (obj[k] || 0) + 1; };
  inc(dist.knowledgeLevel, c.knowledgeLevel);
  inc(dist.availableTime, c.persona?.availableTime);
  inc(dist.cognitiveLoadTolerance, c.persona?.cognitiveLoadTolerance);
  inc(dist.techComfort, c.persona?.techComfort);
  inc(dist.expect, c.eval?.expect);
  inc(dist.tier, c.eval?.tier);
  inc(dist.group, c.eval?.group);
  inc(dist.verbosity, c.persona?.personalityTraits?.verbosity);
  inc(dist.questionStyle, c.persona?.personalityTraits?.questionStyle);
  if (Array.isArray(c.materials) && c.materials.length) dist.withMaterials++;
  if (c.story?.goalSeed?.budget?.deadline) dist.withDeadline++;
  if (Array.isArray(c.stories) && c.stories.length >= 2) dist.withMultiStory++;
  if (c.story?.goalSeed?.schoolAnchor) dist.withSchoolAnchor++;
}

// Verify split files parity if checking virtual-learners-200.json
if (path.basename(TARGET) === 'virtual-learners-200.json') {
  const golden = JSON.parse(fs.readFileSync(path.join(DIR, 'golden-100.json'), 'utf8')).cards || [];
  const frontier = JSON.parse(fs.readFileSync(path.join(DIR, 'frontier-100.json'), 'utf8')).cards || [];
  if (golden.length + frontier.length !== cards.length) {
    console.error(`Split mismatch: golden(${golden.length}) + frontier(${frontier.length}) !== ${cards.length}`);
    totalErrors++;
  }
}

console.log('\n=== SUMMARY ===');
console.log('Total cards:', cards.length, 'Errors:', totalErrors, 'Warnings:', totalWarnings);
console.log(JSON.stringify(dist, null, 2));
if (totalErrors > 0) process.exit(1);
