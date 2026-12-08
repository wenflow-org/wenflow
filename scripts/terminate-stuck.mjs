import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const sid = process.argv[2];
if (!sid) {
  console.error('Usage: node scripts/terminate-stuck.mjs <sessionId>');
  process.exit(1);
}

const dbPath = process.env.WENFLOW_DB_PATH || path.resolve(import.meta.dirname, '..', 'backend', 'prisma', 'dev.db');
const db = new DatabaseSync(dbPath);
const q = (s, ...a) => db.prepare(s).run(...a);

const now = Date.now();
q('UPDATE virtual_sessions SET status = ?, updatedAt = ? WHERE id = ?', 'abandoned', now, sid);
console.log('session terminated:', sid);
q('DELETE FROM virtual_experiment_leases WHERE sessionId = ?', sid);
console.log('lease cleaned');

for (const r of db.prepare('SELECT id, status, currentStage FROM virtual_sessions WHERE id = ?').all(sid))
  console.log('verify:', JSON.stringify(r));
db.close();