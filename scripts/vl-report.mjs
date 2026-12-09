/**
 * 虚拟学习者报告（**只读**，node:sqlite 直查，不依赖 Prisma 生成客户端）：单入口三视角。
 *
 * - `--mode=paths`    人设背景 + 故事池 + 路径，一页 HTML（默认 `backend/vlab-runs/<tag>-paths.html`）；
 * - `--mode=dataset`  数据集汇总：规模分布 / scope_size / targetMilestones 落点；
 * - `--mode=blocktype` 源头问题类型标注覆盖率与分布，并可与 AI 盲评产物交叉核对。
 *
 * 三者的样本口径一致：`virtual_learner_profiles.notes/tags LIKE %<tag>%`。只读：不改库、不调 LLM；
 * 产物只写 `backend/vlab-runs/`（已 gitignore）。
 *
 * 用法：
 *   node scripts/vl-report.mjs --mode=paths --tag=vl50 [--only-with-path] [--out=xxx.html]
 *   node scripts/vl-report.mjs --mode=dataset --tag=vl50
 *   node scripts/vl-report.mjs --mode=blocktype --tag=vl50 [--audit=backend/vlab-runs/xxx.json] [--out=...json]
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB = path.join(ROOT, 'backend', 'prisma', 'dev.db');
const arg = (n, d = null) => {
  const h = process.argv.find((a) => a.startsWith(`--${n}=`));
  return h ? h.slice(n.length + 3) : (process.argv.includes(`--${n}`) ? true : d);
};

const jparse = (s) => { try { return JSON.parse(s || '{}') || {}; } catch { return {}; } };
const arr = (v) => (Array.isArray(v) ? v.filter((x) => x !== null && x !== undefined && String(x).trim()) : (v ? [v] : []));
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const bucket = (m, k) => m.set(k, (m.get(k) || 0) + 1);
const dist = (m) => [...m.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).map(([k, v]) => `${k}:${v}`).join('  ');
const pct = (n, d, digits = 1) => (d > 0 ? `${((n / d) * 100).toFixed(digits)}%` : '—');
const pad = (s, n) => String(s ?? '').padEnd(n);
const padL = (s, n) => String(s ?? '').padStart(n);

function openDb() {
  const db = new DatabaseSync(DB, { readOnly: true });
  return { db, all: (sql, p = []) => db.prepare(sql).all(...p) };
}

// ── paths ───────────────────────────────────────────────────────────────

/** 人设字段 → [标签, 值]（只保留有值的） */
function personaRows(p) {
  const list = [
    ['背景', p.background],
    ['年龄 / 职业 / 学历', [p.age ? `${p.age} 岁` : '', p.occupation, p.education].filter(Boolean).join(' · ')],
    ['学习特征', [p.learningStyle ? `风格:${p.learningStyle}` : '', p.availableTime ? `可用时间:${p.availableTime}` : '', p.techComfort ? `技术舒适度:${p.techComfort}` : ''].filter(Boolean).join(' · ')],
    ['性格底色', p.corePersonality],
    ['情绪基线', p.emotionalBaseline],
    ['求助模式', p.helpSeekingPattern],
    ['对抗模式', p.adversarialPattern],
    ['自我觉察', p.selfAwarenessPattern],
    ['执行与坚持', p.planningFollowThrough],
    ['过载反应', p.overloadReaction],
    ['记忆修复', p.memoryRepairPattern],
    ['行为画像总结', p.behavioralProfileSummary],
    ['元认知', p.metacognitiveProfile],
    ['自我调节', p.selfRegulationStyle],
    ['认知负荷耐受', p.cognitiveLoadTolerance],
    ['动机类型', [p.motivationType, p.motivationOrientation].filter(Boolean).join(' / ')],
    ['动机驱动', arr(p.personalityDrivers).join('、')],
    ['情绪触发', arr(p.emotionalTriggers).join('、')],
    ['失败模式', arr(p.failurePatterns).join('、')],
    ['性格特质', arr(p.personalityTraits).join('、')],
    ['既有尝试', arr(p.priorAttempts).join('；')],
    ['沟通风格', p.communicationStyle],
    ['韧性模式', p.resiliencePattern],
    ['数字素养', p.digitalLiteracy],
    ['行为边界', arr(p.behaviorBoundaries).join('；')],
    ['学习偏好', arr(p.learningPreferences).join('、')],
    ['已掌握概念', arr(p.knownConcepts).join('、')],
    ['挣扎概念', arr(p.struggleConcepts).join('、')],
  ];
  return list.filter(([, v]) => String(v ?? '').trim());
}

const storyRows = (s) => [
  ['来源', s.sourceType],
  ['故事大纲', s.storyOutline],
  ['触发事件', s.triggerEvent],
  ['可见开场', s.visibleOpening],
  ['隐藏细节', s.hiddenDetails],
  ['误判', s.misdiagnosis],
  ['压力点', arr(s.pressurePoints).join('；')],
  ['行为钩子', arr(s.behaviorHooks).join('；')],
  ['问题知识', s.problemKnowledge],
  ['目标种子', s.goalSeed],
  ['披露计划', arr(s.disclosurePlan).join('；') || (typeof s.disclosurePlan === 'string' ? s.disclosurePlan : '')],
].filter(([, v]) => String(v ?? '').trim());

function runPaths() {
  const TAG = String(arg('tag') || 'vl50');
  const ONLY_WITH_PATH = process.argv.includes('--only-with-path');
  const { db, all } = openDb();

  const learners = all(
    `SELECT p.id AS profileId, p.userId, u.name, p.profile, p.knowledgeLevel, p.simulationModel, p.tags
       FROM virtual_learner_profiles p JOIN users u ON u.id = p.userId
      WHERE p.notes LIKE ? OR p.tags LIKE ?
      ORDER BY u.name`,
    [`%${TAG}%`, `%${TAG}%`],
  );

  const rows = [];
  for (const l of learners) {
    const prof = jparse(l.profile);
    const stories = Array.isArray(prof.storyPool) ? prof.storyPool : [];
    const lp = all('SELECT id, title, status, estimatedHours, aiPromptTemplate FROM learning_paths WHERE userId=? ORDER BY updatedAt DESC LIMIT 1', [l.userId])[0];
    if (!lp && ONLY_WITH_PATH) continue;
    let hints = null;
    try { hints = jparse(lp?.aiPromptTemplate)?.sceneFraming?.normalizedInput?.planningHints || null; } catch { /* ignore */ }
    const stages = lp ? all('SELECT id, stageNumber, title, goal, description FROM milestones WHERE learningPathId=? ORDER BY stageNumber', [lp.id]) : [];
    const withTasks = stages.map((m) => ({
      ...m,
      tasks: all('SELECT title, taskType, estimatedMinutes, status FROM subtasks WHERE milestoneId=? ORDER BY "order", title', [m.id]),
    }));
    rows.push({ ...l, persona: prof, stories, path: lp || null, hints, stages: withTasks, taskCount: withTasks.reduce((a, m) => a + m.tasks.length, 0) });
  }

  const withPath = rows.filter((r) => r.path);
  const totalTasks = withPath.reduce((a, r) => a + r.taskCount, 0);
  const generated = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const totalStories = rows.reduce((a, r) => a + r.stories.length, 0);

  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>虚拟学习者全景报告 · ${esc(TAG)}</title>
<style>
 body{font:14px/1.55 -apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif;margin:0;background:#f6f8fb;color:#1a2a44}
 header{position:sticky;top:0;background:#fff;border-bottom:1px solid #e6ebf4;padding:12px 22px;z-index:2}
 h1{font-size:17px;margin:0 0 6px}
 .meta{color:#5b6577;font-size:12.5px}
 #filter{margin:8px 0 2px;padding:6px 10px;width:260px;border:1px solid #d7e0f0;border-radius:8px;font-size:13px}
 .toc{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0;max-height:88px;overflow:auto}
 .toc a{font-size:12px;border:1px solid #d7e0f0;border-radius:999px;padding:2px 9px;text-decoration:none;color:#2c63d0;background:#fff}
 .wrap{padding:16px 22px 60px;max-width:1180px;margin:0 auto}
 .card{background:#fff;border:1px solid #e6ebf4;border-radius:10px;margin:10px 0;padding:2px 14px 12px}
 .card>summary{cursor:pointer;padding:10px 0;font-weight:600;display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
 .pill{font-weight:400;font-size:12px;color:#5b6577}
 .ok{color:#15803d}.no{color:#b45309}
 details.sub{margin:6px 0 2px;border-top:1px dashed #eef1f7;padding-top:6px}
 details.sub>summary{cursor:pointer;font-size:13px;color:#2c63d0;padding:3px 0;font-weight:600}
 dl{display:grid;grid-template-columns:118px 1fr;gap:4px 10px;margin:6px 0 4px;font-size:13px}
 dt{color:#5f6f8c}
 dd{margin:0}
 h3{font-size:13.5px;margin:12px 0 5px;color:#2c63d0}
 .task{display:flex;gap:8px;padding:3px 0;border-top:1px dashed #eef1f7;font-size:13px}
 .task:first-of-type{border-top:0}
 .tt{color:#5f6f8c;font-size:12px;min-width:96px}
 .goal{color:#5b6577;font-size:12.5px;margin:2px 0 0}
 .story{border:1px solid #eef1f7;border-radius:8px;padding:8px 10px;margin:8px 0}
 .story h4{margin:0 0 4px;font-size:13px}
 .hidden{color:#b45309}
 .hide{display:none}
</style></head><body>
<header>
  <h1>虚拟学习者全景报告 · <code>${esc(TAG)}</code></h1>
  <div class="meta">共 ${rows.length} 人｜有路径 ${withPath.length} 人｜任务合计 ${totalTasks}｜故事合计 ${totalStories}｜生成于 ${esc(generated)}（只读快照）</div>
  <input id="filter" type="search" placeholder="按姓名/职业/概念过滤…（回车或输入即筛）">
  <div class="toc">${rows.map((r, i) => `<a href="#l${i}">${esc(r.name)}${r.path ? '' : ' · 无路径'}</a>`).join('')}</div>
</header>
<div class="wrap">
${rows.map((r, i) => `
  <details class="card" id="l${i}" data-hay="${esc([r.name, r.persona.occupation, r.persona.background, r.persona.struggleConcepts, r.path?.title, ...r.stories.map((s) => s.title)].flat().join(' '))}"${i < 2 ? ' open' : ''}>
    <summary>${esc(r.name)}
      <span class="pill">${esc(r.persona.age ? r.persona.age + '岁' : '')} ${esc(r.persona.occupation || '')}</span>
      <span class="pill">${esc(r.knowledgeLevel || '')}</span>
      <span class="pill ${r.path ? 'ok' : 'no'}">${r.path ? `${esc(r.path.title)}｜${r.stages.length} 阶段 / ${r.taskCount} 任务｜${r.path.estimatedHours ?? '-'} 小时｜${esc(r.path.status)}` : '尚无路径'}</span>
      <span class="pill">scope=${esc(r.hints?.scopeSize ?? '-')} target=${esc(r.hints?.targetMilestones ?? '-')} 每阶段任务=${esc(r.hints?.targetSubtasksPerStage ?? '-')}</span>
      <span class="pill">故事 ${r.stories.length}</span>
    </summary>

    <details class="sub"${i < 2 ? ' open' : ''}><summary>🧑 人设背景</summary>
      <dl>${personaRows(r.persona).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    </details>

    <details class="sub"><summary>📖 故事池（${r.stories.length}）</summary>
      ${r.stories.length === 0 ? '<p class="goal">（无故事）</p>' : r.stories.map((s, si) => `
        <div class="story"><h4>${si + 1}. ${esc(s.title || '(无标题)')}</h4>
          <dl>${storyRows(s).map(([k, v]) => `<dt class="${k === '隐藏细节' || k === '误判' ? 'hidden' : ''}">${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
        </div>`).join('')}
    </details>

    <details class="sub"${r.path && i < 2 ? ' open' : ''}><summary>🗺 路径${r.path ? '' : '（尚无）'}</summary>
      ${r.path ? r.stages.map((m) => `
        <h3>阶段 ${m.stageNumber} · ${esc(m.title)}</h3>
        <p class="goal">${esc(m.goal || m.description || '')}</p>
        ${m.tasks.map((t) => `<div class="task"><span class="tt">${esc(t.taskType || '')}</span><span>${esc(t.title)}</span><span class="tt" style="margin-left:auto">${t.estimatedMinutes ? t.estimatedMinutes + ' 分钟' : ''} ${esc(t.status || '')}</span></div>`).join('')}
      `).join('') : '<p class="goal">尚未生成路径</p>'}
    </details>
  </details>`).join('')}
</div>
<script>
 (function () {
   var box = document.getElementById('filter');
   var cards = Array.prototype.slice.call(document.querySelectorAll('details.card'));
   box.addEventListener('input', function () {
     var q = box.value.trim().toLowerCase();
     cards.forEach(function (c) {
       var hit = !q || (c.getAttribute('data-hay') || '').toLowerCase().indexOf(q) >= 0;
       c.classList.toggle('hide', !hit);
     });
   });
 })();
</script>
</body></html>`;

  const outDir = path.join(ROOT, 'backend', 'vlab-runs');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = String(arg('out') || path.join(outDir, `${TAG}-paths.html`));
  fs.writeFileSync(outFile, html, 'utf8');
  console.log(`报告已生成：${outFile}`);
  console.log(`人数 ${rows.length}｜有路径 ${withPath.length}｜任务合计 ${totalTasks}｜故事合计 ${totalStories}`);
  db.close();
}

// ── dataset ─────────────────────────────────────────────────────────────

function runDataset() {
  const TAG = String(arg('tag') || 'vl50');
  const { db, all } = openDb();

  const learners = all(
    `SELECT p.id AS profileId, p.userId, u.name, p.knowledgeLevel, p.simulationModel, p.createdAt
       FROM virtual_learner_profiles p JOIN users u ON u.id = p.userId
      WHERE p.notes LIKE ? OR p.tags LIKE ?`,
    [`%${TAG}%`, `%${TAG}%`],
  );

  const scope = new Map(), targetM = new Map(), hours = new Map(), levels = new Map(), models = new Map();
  let withPath = 0, msTotal = 0, stTotal = 0;
  const perLearner = [];

  for (const l of learners) {
    bucket(levels, l.knowledgeLevel || '(null)');
    bucket(models, l.simulationModel || '(platform default)');
    const lp = all('SELECT id, status, estimatedHours, aiPromptTemplate FROM learning_paths WHERE userId=? ORDER BY updatedAt DESC LIMIT 1', [l.userId])[0];
    if (!lp) { perLearner.push({ name: l.name, path: false }); continue; }
    withPath += 1;
    const ms = all('SELECT COUNT(*) c FROM milestones WHERE learningPathId=?', [lp.id])[0].c;
    const st = all('SELECT COUNT(*) c FROM subtasks s JOIN milestones m ON m.id = s.milestoneId WHERE m.learningPathId=?', [lp.id])[0].c;
    msTotal += ms; stTotal += st;
    let hint = null;
    try { hint = JSON.parse(lp.aiPromptTemplate || '{}')?.sceneFraming?.normalizedInput?.planningHints || null; } catch { /* ignore */ }
    bucket(scope, hint?.scopeSize ?? '(无)');
    bucket(targetM, hint?.targetMilestones ?? '(无)');
    bucket(hours, lp.estimatedHours ?? '(无)');
    perLearner.push({ name: l.name, path: true, status: lp.status, milestones: ms, subtasks: st, scopeSize: hint?.scopeSize ?? null, estimatedHours: lp.estimatedHours ?? null });
  }

  const ok = perLearner.filter((x) => x.path);
  const byM = [...ok].sort((a, b) => (b.milestones || 0) - (a.milestones || 0));

  console.log(`== 数据集汇总（tag=${TAG}）==`);
  console.log(`虚拟学习者：${learners.length}｜有路径：${withPath}（${learners.length ? Math.round((withPath / learners.length) * 100) : 0}%）`);
  console.log(`里程碑合计：${msTotal}（人均 ${ok.length ? (msTotal / ok.length).toFixed(1) : 0}）｜任务合计：${stTotal}（人均 ${ok.length ? (stTotal / ok.length).toFixed(1) : 0}）`);
  console.log(`知识水平分布：${dist(levels)}`);
  console.log(`模型分布：${dist(models)}`);
  console.log(`scope_size 落点：${dist(scope)}`);
  console.log(`targetMilestones 落点：${dist(targetM)}`);
  console.log(`预计投入(小时) 落点：${dist(hours)}`);
  console.log('');
  console.log('每人明细（按里程碑数降序，最多 15 条）：');
  for (const r of byM.slice(0, 15)) {
    console.log(`  ${String(r.name).padEnd(22)} M=${String(r.milestones).padStart(2)} S=${String(r.subtasks).padStart(2)} scope=${String(r.scopeSize || '-').padEnd(7)} ${r.estimatedHours ?? '-'}h`);
  }
  const missing = perLearner.filter((x) => !x.path);
  if (missing.length) console.log(`\n未产出路径 ${missing.length} 人：` + missing.slice(0, 10).map((x) => x.name).join('、'));
  db.close();
}

// ── blocktype ───────────────────────────────────────────────────────────

/** 五分类（源头标注 & AI 盲评共用同一套） */
const BLOCK_TYPES = ['capability', 'oneoff_operation', 'environment_tooling', 'permission_process', 'emotion_relationship'];
/** 能力缺口措辞（realProblem 句式体检，命中即视为"仍像能力不足"） */
const GAP_TERMS = ['缺乏', '缺少', '不足', '无法'];
const GAP_RE = new RegExp(GAP_TERMS.join('|'));

const norm = (v) => { if (v === null || v === undefined) return null; const s = String(v).trim(); return s ? s.toLowerCase() : null; };

/** primaryBlockType 优先取 goalSeed 内，其次兼容故事顶层；recurrence / blockTypeEvidence 同理。 */
function pickField(story, key) {
  const gs = story && story.goalSeed && typeof story.goalSeed === 'object' ? story.goalSeed : null;
  if (gs && gs[key] !== null && gs[key] !== undefined && String(gs[key]).trim()) return gs[key];
  if (story && story[key] !== null && story[key] !== undefined && String(story[key]).trim()) return story[key];
  return null;
}

/** 学习者级聚合：多故事时取众数（同票取故事顺序最先者） */
function majority(values) {
  const counts = new Map();
  for (const v of values) if (v) bucket(counts, v);
  let best = null, bestN = -1;
  for (const [k, n] of counts) if (n > bestN) { best = k; bestN = n; }
  return best;
}

function runBlocktype() {
  const TAG = String(arg('tag') || 'vl50');
  const AUDIT_DEFAULT = path.join(ROOT, 'backend', 'vlab-runs', `${TAG}-ai-audit-deepseek-v4-flash-x3.json`);
  const AUDIT = String(arg('audit') || AUDIT_DEFAULT);
  const OUT_RAW = arg('out');
  const OUT_FILE = OUT_RAW ? (OUT_RAW === true ? path.join(ROOT, 'backend', 'vlab-runs', `${TAG}-blocktype-report.json`) : String(OUT_RAW)) : null;

  const { db, all } = openDb();

  const learners = all(
    `SELECT p.id AS profileId, p.userId, u.name, p.profile
       FROM virtual_learner_profiles p JOIN users u ON u.id = p.userId
      WHERE p.notes LIKE ? OR p.tags LIKE ?
      ORDER BY u.name`,
    [`%${TAG}%`, `%${TAG}%`],
  );

  const rows = [];
  let storyTotal = 0;
  let storiesWithPrimary = 0, storiesWithRecurrence = 0, storiesWithEvidence = 0;
  let storiesWithRealProblem = 0, realProblemGapHit = 0;
  const gapTermCounts = new Map(GAP_TERMS.map((t) => [t, 0]));
  const primaryStoryDist = new Map();   // 故事级 primaryBlockType 分布
  const recurrenceStoryDist = new Map();

  for (const l of learners) {
    const prof = jparse(l.profile);
    const stories = Array.isArray(prof.storyPool) ? prof.storyPool : [];
    const primaries = [], recurrences = [], evidences = [];

    for (const s of stories) {
      storyTotal += 1;
      const p = pickField(s, 'primaryBlockType');
      const r = pickField(s, 'recurrence');
      const e = pickField(s, 'blockTypeEvidence');
      if (p) { primaries.push(p); storiesWithPrimary += 1; bucket(primaryStoryDist, norm(p)); }
      if (r) { recurrences.push(r); storiesWithRecurrence += 1; bucket(recurrenceStoryDist, norm(r)); }
      if (e) { evidences.push(e); storiesWithEvidence += 1; }

      const gs = s && s.goalSeed && typeof s.goalSeed === 'object' ? s.goalSeed : {};
      const rp = gs.realProblem ?? s?.realProblem ?? null;
      if (rp && String(rp).trim()) {
        storiesWithRealProblem += 1;
        const text = String(rp);
        if (GAP_RE.test(text)) realProblemGapHit += 1;
        for (const t of GAP_TERMS) if (text.includes(t)) gapTermCounts.set(t, gapTermCounts.get(t) + 1);
      }
    }

    // 学习者级聚合（多故事取众数）
    const primary = majority(primaries.map(norm));
    const recurrence = majority(recurrences.map(norm));

    // 最近一条学习路径的 任务数（用于 audit 同名兜底消歧）
    const lp = all('SELECT id FROM learning_paths WHERE userId=? ORDER BY updatedAt DESC LIMIT 1', [l.userId])[0];
    const taskCount = lp ? all('SELECT COUNT(*) c FROM subtasks s JOIN milestones m ON m.id = s.milestoneId WHERE m.learningPathId=?', [lp.id])[0].c : 0;

    rows.push({
      userId: l.userId, name: l.name, storyCount: stories.length,
      primary, recurrence,
      primaryAll: primaries.map(norm), recurrenceAll: recurrences.map(norm),
      hasEvidence: evidences.length > 0, taskCount,
    });
  }

  const sampleN = rows.length;
  const withStoryPool = rows.filter((r) => r.storyCount > 0).length;
  const learnersWithPrimary = rows.filter((r) => r.primary).length;
  const learnersWithRecurrence = rows.filter((r) => r.recurrence).length;
  const learnersWithEvidence = rows.filter((r) => r.hasEvidence).length;

  const primaryDist = new Map();
  const recurrenceDist = new Map();
  for (const r of rows) {
    bucket(primaryDist, r.primary || '(缺失)');
    bucket(recurrenceDist, r.recurrence || '(缺失)');
  }

  const snapshot = {
    tag: TAG, generatedAt: new Date().toISOString(),
    database: DB, audit: AUDIT,
    coverage: {
      learners: sampleN, withStoryPool, storiesTotal: storyTotal,
      storiesWithPrimary, learnersWithPrimary,
      storiesWithRecurrence, learnersWithRecurrence,
      storiesWithEvidence, learnersWithEvidence,
    },
    distribution: {
      primaryLearner: Object.fromEntries(primaryDist),
      primaryStory: Object.fromEntries(primaryStoryDist),
      recurrenceLearner: Object.fromEntries(recurrenceDist),
      recurrenceStory: Object.fromEntries(recurrenceStoryDist),
    },
    realProblem: {
      storiesWithRealProblem, gapHit: realProblemGapHit,
      gapRate: storiesWithRealProblem ? realProblemGapHit / storiesWithRealProblem : null,
      termCounts: Object.fromEntries(gapTermCounts),
    },
  };

  console.log(`== 源头问题类型标注报告（tag=${TAG}）==`);
  console.log(`数据库：${path.relative(ROOT, DB)}（只读）`);

  console.log('\n【1. 覆盖率】—— L1 提示词是否生效的主指标');
  console.log(`样本学习者：${sampleN}`);
  console.log(`storyPool 非空：${withStoryPool}（${pct(withStoryPool, sampleN)}）｜故事总数：${storyTotal}`);
  console.log(`primaryBlockType 有值：故事 ${storiesWithPrimary}/${storyTotal}（${pct(storiesWithPrimary, storyTotal)}）｜学习者 ${learnersWithPrimary}/${sampleN}（${pct(learnersWithPrimary, sampleN)}）`);
  console.log(`recurrence 有值：      故事 ${storiesWithRecurrence}/${storyTotal}（${pct(storiesWithRecurrence, storyTotal)}）｜学习者 ${learnersWithRecurrence}/${sampleN}（${pct(learnersWithRecurrence, sampleN)}）`);
  console.log(`blockTypeEvidence 有值：故事 ${storiesWithEvidence}/${storyTotal}（${pct(storiesWithEvidence, storyTotal)}）｜学习者 ${learnersWithEvidence}/${sampleN}（${pct(learnersWithEvidence, sampleN)}）`);

  console.log('\n【2. 分布】');
  console.log(`primaryBlockType（学习者级，多故事取众数）：${dist(primaryDist)}`);
  console.log(`primaryBlockType（故事级）：${dist(primaryStoryDist) || '(无)'}`);
  console.log(`recurrence（学习者级）：${dist(recurrenceDist)}`);
  console.log(`recurrence（故事级）：${dist(recurrenceStoryDist) || '(无)'}`);

  console.log('\n【3. 与 AI 盲评交叉核对】');
  console.log(`audit 文件：${path.relative(ROOT, AUDIT)}`);

  let audit = null, auditErr = null;
  try {
    if (fs.existsSync(AUDIT)) audit = JSON.parse(fs.readFileSync(AUDIT, 'utf8'));
    else auditErr = '文件不存在';
  } catch (e) { auditErr = `解析失败：${e.message}`; }

  if (!audit || !Array.isArray(audit.results)) {
    console.log(`  ⚠ 跳过交叉核对（${auditErr || 'results 结构不符'}）。覆盖率/分布/句式体检不受影响。`);
    snapshot.crossCheck = { skipped: true, reason: auditErr || 'results 结构不符' };
  } else {
    const byId = new Map(rows.map((r) => [r.userId, r]));
    const byName = new Map();
    for (const r of rows) { if (!byName.has(r.name)) byName.set(r.name, []); byName.get(r.name).push(r); }

    const used = new Set();
    const howCounts = new Map();
    const matchedPairs = [];     // {audit, db, how}
    const unmatched = [];
    const pending = [];          // 未能按 id/name 命中的 audit（顺序兜底用）

    for (const a of audit.results) {
      let hit = null, how = null;
      if (a.id && byId.has(a.id) && !used.has(a.id)) { hit = byId.get(a.id); how = 'id'; }
      if (!hit && a.name && byName.has(a.name)) {
        const cands = byName.get(a.name).filter((x) => !used.has(x.userId));
        if (cands.length === 1) { hit = cands[0]; how = 'name'; }
        else if (cands.length > 1) {
          const tc = cands.filter((x) => x.taskCount === a.taskCount);
          if (tc.length === 1) { hit = tc[0]; how = 'name+taskCount'; }
          else { hit = cands[0]; how = 'name(歧义取首个)'; }
        }
      }
      if (hit) {
        used.add(hit.userId); matchedPairs.push({ audit: a, db: hit, how }); bucket(howCounts, how);
      } else pending.push(a);
    }
    // 顺序兜底：剩余 audit 依次配尚未使用的学习者
    const remaining = rows.filter((r) => !used.has(r.userId));
    for (const a of pending) {
      const hit = remaining.shift();
      if (hit) { used.add(hit.userId); matchedPairs.push({ audit: a, db: hit, how: 'order' }); bucket(howCounts, 'order'); }
      else unmatched.push(a.name || a.id || '(无名)');
    }

    const matchedN = matchedPairs.length;
    const howStr = [...howCounts.entries()].map(([k, v]) => `${k}:${v}`).join('  ') || '(无)';
    console.log(`匹配方式：${howStr}｜已匹配 ${matchedN}/${audit.results.length}｜未匹配 ${unmatched.length}`);
    if (unmatched.length) console.log(`  未匹配：${unmatched.slice(0, 10).join('、')}${unmatched.length > 10 ? ` …等 ${unmatched.length} 人` : ''}`);

    // AI 侧分布（即便源头全缺失，也给出真实数字）
    const aiPrimaryDist = new Map(), aiNlpDist = new Map();
    for (const { audit: a } of matchedPairs) {
      bucket(aiPrimaryDist, norm(a.primary) || '(未判定)');
      bucket(aiNlpDist, a.needsLearningPath === true ? 'true' : a.needsLearningPath === false ? 'false' : '(缺失)');
    }
    console.log(`AI 盲评 primary 分布（已匹配）：${dist(aiPrimaryDist)}`);
    console.log(`AI 盲评 needsLearningPath 分布（已匹配）：${dist(aiNlpDist)}`);

    // 一致率（仅双方都有值才计入分母）
    const comparable = matchedPairs.filter(({ audit: a, db: d }) => norm(a.primary) && d.primary);
    const agree = comparable.filter(({ audit: a, db: d }) => norm(a.primary) === d.primary).length;

    // 交叉表：行=源头标注，列=AI 盲评
    const srcRows = [...new Set([...BLOCK_TYPES, ...comparable.map(({ db: d }) => d.primary), '(缺失)'])];
    const colKeys = [...BLOCK_TYPES, '(未判定)'];
    const tab = new Map(); // `${src}\t${col}` -> n
    for (const { audit: a, db: d } of matchedPairs) {
      const src = d.primary || '(缺失)';
      const col = norm(a.primary) || '(未判定)';
      const k = `${src}\t${col}`;
      tab.set(k, (tab.get(k) || 0) + 1);
    }
    const rowTotals = new Map();
    for (const { db: d } of matchedPairs) bucket(rowTotals, d.primary || '(缺失)');

    console.log(`\n一致率（源头标注 vs AI 盲评，双方有值）：${agree}/${comparable.length}（${pct(agree, comparable.length)}）`);
    console.log('交叉表（行=源头标注，列=AI 盲评）：');
    const COLW = 21;
    const head = `${pad('源头\\AI', 22)}${colKeys.map((c) => padL(c, COLW)).join('')}${padL('合计', 7)}`;
    console.log(`  ${head}`);
    for (const src of srcRows) {
      if ((rowTotals.get(src) || 0) === 0 && src !== '(缺失)' && !BLOCK_TYPES.includes(src)) continue;
      const cells = colKeys.map((c) => padL(tab.get(`${src}\t${c}`) || 0, COLW)).join('');
      console.log(`  ${pad(src, 20)}${cells}${padL(rowTotals.get(src) || 0, 7)}`);
    }

    // 不一致明细
    const mismatches = comparable.filter(({ audit: a, db: d }) => norm(a.primary) !== d.primary);
    console.log(`\n不一致明细（源头标注 ≠ AI 盲评）：${mismatches.length} 例`);
    for (const { audit: a, db: d } of mismatches.slice(0, 30)) {
      console.log(`  ${pad(d.name, 14)} 源头=${pad(d.primary, 20)} AI=${norm(a.primary)}`);
    }
    if (mismatches.length > 30) console.log(`  …等 ${mismatches.length} 例`);

    // 源头误判率：AI 判"不该做路径"的样本里，源头仍标成 capability 的比例
    const nlpFalse = matchedPairs.filter(({ audit: a }) => a.needsLearningPath === false);
    const nlpFalseWithSrc = nlpFalse.filter(({ db: d }) => d.primary);
    const nlpFalseCapability = nlpFalseWithSrc.filter(({ db: d }) => d.primary === 'capability').length;
    console.log(`\n源头误判率（AI needsLearningPath=false 中源头标成 capability 的比例）：${nlpFalseCapability}/${nlpFalseWithSrc.length}（${pct(nlpFalseCapability, nlpFalseWithSrc.length)}）`);
    console.log(`  分母：已匹配且源头有标注的 needsLP=false 样本 ${nlpFalseWithSrc.length} 个（needsLP=false 总数 ${nlpFalse.length}）`);
    // 辅助：AI 判 needsLP=false 的 AI primary 分布（真实数字，便于人工观察）
    const nlpFalseAi = new Map();
    for (const { audit: a } of nlpFalse) bucket(nlpFalseAi, norm(a.primary) || '(未判定)');
    console.log(`  其中 AI primary 分布：${dist(nlpFalseAi)}`);

    snapshot.crossCheck = {
      skipped: false, auditFile: AUDIT,
      auditTotal: audit.results.length, matched: matchedN, unmatched: unmatched.length,
      matchMethods: Object.fromEntries(howCounts),
      unmatchedNames: unmatched,
      aiPrimaryDist: Object.fromEntries(aiPrimaryDist),
      aiNeedsLearningPathDist: Object.fromEntries(aiNlpDist),
      comparable: comparable.length, agreement: agree,
      agreementRate: comparable.length ? agree / comparable.length : null,
      crossTab: Object.fromEntries(tab),
      mismatches: mismatches.map(({ audit: a, db: d }) => ({ name: d.name, source: d.primary, ai: norm(a.primary) })),
      misjudge: {
        needsLPFalseTotal: nlpFalse.length, denominator: nlpFalseWithSrc.length,
        capabilityCount: nlpFalseCapability,
        rate: nlpFalseWithSrc.length ? nlpFalseCapability / nlpFalseWithSrc.length : null,
        aiPrimaryDist: Object.fromEntries(nlpFalseAi),
      },
    };
  }

  console.log('\n【4. realProblem 句式体检】');
  console.log(`storyPool 中 realProblem 非空：${storiesWithRealProblem}/${storyTotal}（${pct(storiesWithRealProblem, storyTotal)}）`);
  console.log(`命中能力缺口措辞（${GAP_TERMS.join('|')}）：${realProblemGapHit}/${storiesWithRealProblem}（${pct(realProblemGapHit, storiesWithRealProblem)}）`);
  console.log(`各措辞命中次数：${dist(gapTermCounts)}`);
  console.log('（辅助指标：加新提示词后该比例应下降；本脚本只统计不判断）');

  if (OUT_FILE) {
    fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
    fs.writeFileSync(OUT_FILE, JSON.stringify(snapshot, null, 2), 'utf8');
    console.log(`\nJSON 快照已写入：${OUT_FILE}`);
  }

  db.close();
}

// ── dispatch ────────────────────────────────────────────────────────────

const MODES = ['paths', 'dataset', 'blocktype'];
const MODE = String(arg('mode') || '');
if (!MODES.includes(MODE)) {
  console.error(`用法：node scripts/vl-report.mjs --mode=${MODES.join('|')} --tag=<tag>`);
  console.error('  paths     人设 + 故事池 + 路径 全景 HTML');
  console.error('  dataset   数据集汇总（规模分布 / scope_size / targetMilestones 落点）');
  console.error('  blocktype 源头问题类型标注覆盖率与分布（可 --audit 交叉核对）');
  process.exitCode = 1;
} else if (MODE === 'paths') {
  runPaths();
} else if (MODE === 'dataset') {
  runDataset();
} else {
  runBlocktype();
}