#!/usr/bin/env node
/**
 * apply-f3-materials.mjs — 把 F3 私有材料卡的模拟材料摘录贴进故事开场与背景（幂等）。
 *
 * 为什么不做上传链路：这 100 张卡的用途是观察提示词在真实题材上的表现；材料没进上下文时，
 * 模型只会反复追问「把文档发我」，看到的是空转而不是教学能力。把 3–5 行核心摘录直接写进
 * 学习者开场（老师可见）与 persona 背景（模拟学习者可见），跑出来的对话才不失真。
 *
 * 用法：
 *   node scripts/vlab-eval/apply-f3-materials.mjs --dry
 *   node scripts/vlab-eval/apply-f3-materials.mjs --apply --db=D:/test/wenflow/.tmp-preview-db/dev.db
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const arg = (k, d) => {
  const hit = process.argv.find((a) => a.startsWith(`--${k}=`));
  return hit ? hit.split('=').slice(1).join('=') : (process.argv.includes(`--${k}`) ? true : d);
};
const DB_FILE = path.resolve(ROOT, arg('db', 'D:/test/wenflow/.tmp-preview-db/dev.db'));
const APPLY = process.argv.includes('--apply');
const CARDS_FILE = path.join(ROOT, 'virtual-learners/cards/virtual-learners-200.json');
const EXCERPTS_FILE = path.join(ROOT, 'scripts/paradigm-eval/f3-material-excerpts.json');
const RUN_DATE = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const BACKUP_FILE = path.join(ROOT, 'doc/local/runs', RUN_DATE, 'f3-materials-backup.json');

const MARK = '材料摘录';
const excerpts = JSON.parse(fs.readFileSync(EXCERPTS_FILE, 'utf8')).excerpts;
const cardsDoc = JSON.parse(fs.readFileSync(CARDS_FILE, 'utf8'));
const cards = Array.isArray(cardsDoc) ? cardsDoc : cardsDoc.cards;

function withExcerpt(text, excerpt) {
  const base = String(text || '').trim();
  if (base.includes(MARK)) return base;
  return `${base}\n\n（我把手头材料的关键几段贴上来，省得来回传文件）${excerpt}`;
}

async function main() {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(DB_FILE, { readOnly: !APPLY });
  const rows = db.prepare('select id, learningGoal, tags, profile from virtual_learner_profiles').all();
  const byTitle = new Map(rows.map((r) => [String(r.learningGoal || '').trim(), r]));
  const backup = [];
  const pending = [];

  for (const card of cards) {
    const excerpt = excerpts[card.cardKey];
    if (!excerpt) continue;
    const title = String(card.story?.title || '').trim();
    const row = byTitle.get(title);
    if (!row) {
      console.log(`MISSING ${card.cardKey} (${title})`);
      continue;
    }
    let profile = {};
    try {
      profile = JSON.parse(row.profile || '{}');
    } catch {
      profile = {};
    }
    const pool = Array.isArray(profile.storyPool) ? [...profile.storyPool] : [];
    const seed = { ...(profile.personaSeed || {}) };
    backup.push({ id: row.id, profile: row.profile });
    if (pool[0]) {
      pool[0] = { ...pool[0], visibleOpening: withExcerpt(pool[0].visibleOpening, excerpt) };
    }
    seed.background = withExcerpt(seed.background, excerpt, 'background');
    // 卡墙与开课入口读的是 personaSeed.scenarioCard.opening（卡面开场白），必须同步，
    // 否则只有 storyPool 带材料、实际对话仍从旧开场开始。
    seed.scenarioCard = {
      ...(seed.scenarioCard || {}),
      opening: withExcerpt(seed.scenarioCard?.opening || pool[0]?.visibleOpening, excerpt),
    };
    const nextProfile = { ...profile, personaSeed: seed, storyPool: pool };
    pending.push({ id: row.id, cardKey: card.cardKey, profile: nextProfile });
  }

  if (!APPLY) {
    console.log(`dry-run: ${pending.length} 张 F3 卡将写入材料摘录`);
    for (const p of pending.slice(0, 3)) {
      const first = p.profile.storyPool?.[0]?.visibleOpening || '';
      console.log(`  ${p.cardKey}: opening ${first.length} chars → ${first.slice(-90)}`);
    }
    console.log('加 --apply 才会写库。');
    db.close?.();
    return;
  }

  fs.mkdirSync(path.dirname(BACKUP_FILE), { recursive: true });
  fs.writeFileSync(BACKUP_FILE, JSON.stringify({ db: DB_FILE, at: new Date().toISOString(), rows: backup }, null, 2));

  const update = db.prepare('update virtual_learner_profiles set profile=?, updatedAt=? where id=?');
  const now = new Date().toISOString();
  db.exec('begin');
  try {
    for (const p of pending) update.run(JSON.stringify(p.profile), now, p.id);
    db.exec('commit');
  } catch (error) {
    db.exec('rollback');
    throw error;
  }
  db.close?.();
  console.log(`applied ${pending.length} cards; backup ${BACKUP_FILE}`);

  // 同步回卡源文件（未来重新导入时材料不丢）
  for (const card of cards) {
    const excerpt = excerpts[card.cardKey];
    if (!excerpt) continue;
    if (!card.story) continue;
    card.story.visibleOpening = withExcerpt(card.story.visibleOpening, excerpt);
    if (card.persona) card.persona.background = withExcerpt(card.persona.background, excerpt, 'background');
  }
  fs.writeFileSync(CARDS_FILE, JSON.stringify(cardsDoc, null, 2) + '\n');
  console.log(`synced ${CARDS_FILE}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
