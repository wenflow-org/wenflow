require('E:/wenflow/backend/node_modules/ts-node/register/transpile-only');
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const lib = require('./lib.cjs');
const snapshot = lib.loadSnapshot();
const units = lib.deriveUnits(snapshot);
const outPath = path.join(lib.EVAL_DIR, 'units.json');
fs.writeFileSync(outPath, JSON.stringify({ schema: 'overnight-semantic-eval-units/v1', derivedAt: new Date().toISOString(), snapshotSha256: crypto.createHash('sha256').update(fs.readFileSync(lib.SNAP_PATH)).digest('hex'), units }, null, 1));
console.log('units', units.length);
for (const u of units) {
  console.log(u.unitId, '| pool', u.pool.length, '| field', u.fieldFeed.length, '| dropped', JSON.stringify(u.dropped.map(d=>d.reason)), '| maxKeep', u.maxKeep, '| target', JSON.stringify(u.target).slice(0, 180));
  console.log('   field labels:', u.fieldFeed.map(c => c.label.slice(0, 24)).join(' / ') || '(empty)');
  console.log('   pool labels:', u.pool.map(c => '[' + c.relation + '/' + c.novelty + '/' + c.relevance + '] ' + c.label.slice(0, 26)).join(' | '));
}
const skipped = units.filter(u => u.pool.length < 2);
console.log('gate-eligible units (pool>=2):', units.length - skipped.length, '; pool<2 skipped:', skipped.map(u => u.unitId));
process.exit(0);
