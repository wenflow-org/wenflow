/**
 * ⚠️ 应急强杀：直接写 SQLite（virtual_sessions / virtual_experiment_leases），
 * 绕过后端状态机与收束逻辑。
 *
 * 优先用 backend/src/scripts/wake-hanging-sessions.ts（走 SessionFinalizationService）；
 * 只有该会话卡死、正常收束反复失败时才用本脚本，且必须显式加 --force。
 *
 * 用法：node scripts/terminate-stuck.mjs <sessionId> --force
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const force = process.argv.includes('--force');
const sid = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
if (!sid) {
  console.error('Usage: node scripts/terminate-stuck.mjs <sessionId> --force');
  process.exit(1);
}

const dbPath = process.env.WENFLOW_DB_PATH || path.resolve(import.meta.dirname, '..', 'backend', 'prisma', 'dev.db');
const db = new DatabaseSync(dbPath);
const q = (s, ...a) => db.prepare(s).run(...a);

if (!force) {
  const rows = db.prepare('SELECT id, status, currentStage FROM virtual_sessions WHERE id = ?').all(sid);
  console.error('未加 --force：只查看、未修改。');
  console.error('优先改用 wake-hanging-sessions.ts 走应用收束；确需强杀请重跑并加 --force。');
  for (const row of rows) console.error('target:', JSON.stringify(row));
  db.close();
  process.exit(1);
}

const now = Date.now();
q('UPDATE virtual_sessions SET status = ?, updatedAt = ? WHERE id = ?', 'abandoned', now, sid);
console.log('session terminated:', sid);
q('DELETE FROM virtual_experiment_leases WHERE sessionId = ?', sid);
console.log('lease cleaned');

for (const r of db.prepare('SELECT id, status, currentStage FROM virtual_sessions WHERE id = ?').all(sid))
  console.log('verify:', JSON.stringify(r));
db.close();