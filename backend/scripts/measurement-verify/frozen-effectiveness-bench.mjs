#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EXIT, roundTo } from './frozen-exam-core.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FIXTURE = path.join(__dirname, 'fixtures', 'frozen-effectiveness-v1.json');

export function sha256OfItems(items) {
  return crypto.createHash('sha256').update(JSON.stringify(items), 'utf8').digest('hex');
}

export function gradeFrozenItem(item, selectedOptionIds) {
  const expected = new Set((item.correctOptionIds || []).map(String));
  const actual = new Set((selectedOptionIds || []).map(String));
  if (expected.size === 0) return false;
  if (expected.size !== actual.size) return false;
  for (const id of expected) {
    if (!actual.has(id)) return false;
  }
  return true;
}

export function evaluateFrozenBenchmark(fixture, submissionsByItemId) {
  const items = Array.isArray(fixture?.items) ? fixture.items : [];
  let passed = 0;
  const details = items.map((item) => {
    const selected = submissionsByItemId[item.id] ?? [];
    const ok = gradeFrozenItem(item, selected);
    if (ok) passed += 1;
    return { id: item.id, kcName: item.kcName, passed: ok };
  });
  return {
    benchmarkId: fixture.benchmarkId,
    version: fixture.version,
    itemsSha256: sha256OfItems(items),
    total: items.length,
    passed,
    passRate: items.length > 0 ? roundTo(passed / items.length, 4) : 0,
    details,
  };
}

function runSelfTest() {
  const raw = fs.readFileSync(DEFAULT_FIXTURE, 'utf8');
  const fixture = JSON.parse(raw);
  if (!Array.isArray(fixture.items) || fixture.items.length < 3) {
    throw new Error('Fixture must contain at least 3 frozen items');
  }
  const perfect = evaluateFrozenBenchmark(fixture, {
    'psy-cond-01': ['A'],
    'psy-cog-02': ['B'],
    'psy-piaget-03': ['A', 'B'],
  });
  if (perfect.passed !== perfect.total || perfect.passRate !== 1) {
    throw new Error(`Expected 100% pass on oracle answers, got ${JSON.stringify(perfect)}`);
  }
  const partialFail = evaluateFrozenBenchmark(fixture, {
    'psy-cond-01': ['A'],
    'psy-cog-02': ['A'],
    'psy-piaget-03': ['A'],
  });
  if (partialFail.passed !== 1) {
    throw new Error(`Expected 1/3 pass on partial answers, got ${JSON.stringify(partialFail)}`);
  }
  console.log(JSON.stringify({
    ok: true,
    selftest: 'frozen-effectiveness-bench',
    benchmarkId: perfect.benchmarkId,
    itemsSha256: perfect.itemsSha256,
    totalItems: perfect.total,
  }));
}

if (process.argv.includes('--selftest')) {
  try {
    runSelfTest();
    process.exit(EXIT.OK);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(EXIT.FAIL);
  }
} else {
  const fixturePath = DEFAULT_FIXTURE;
  const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  console.log(JSON.stringify({
    benchmarkId: fixture.benchmarkId,
    version: fixture.version,
    totalItems: fixture.items.length,
    itemsSha256: sha256OfItems(fixture.items),
  }, null, 2));
}
