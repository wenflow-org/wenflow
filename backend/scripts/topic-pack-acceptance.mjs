#!/usr/bin/env node
/**
 * 开放专题包验收脚本（组织测试的载体）。
 *
 * 每个场景六步（能跑的步才跑，缺依赖明确跳过并写进报告）：
 *   1. 导入专题包（doc/topic-pack/fixtures/s*.json）
 *   2. 一键验课（两个不同起点画像，后台跑 Goal→Path）
 *   3. 轮询到完成，收路径结构 / 资料引用 / 边界命中 / 成本
 *   4. 按门限判定（G1 边界 0 命中 / G2 覆盖 / G3 路径就绪）
 *   5. 汇总成 report.md
 *
 * 只依赖管理面 HTTP API，不直连数据库——脚本测的正是运营实际点的那条路。
 *
 * 用法：
 *   node backend/scripts/topic-pack-acceptance.mjs --scenario=s1
 *   node backend/scripts/topic-pack-acceptance.mjs --all --report=out/topic-acceptance
 *   node backend/scripts/topic-pack-acceptance.mjs --all --dry      # 只导入，不跑模型
 *
 * 环境变量（与 golden-eval-run 同口径）：
 *   E2E_ADMIN_NAME / E2E_ADMIN_PASSWORD（或 INIT_ADMIN_NAME / INIT_ADMIN_PASSWORD）
 *   TOPIC_ACCEPTANCE_BASE_URL（默认 http://127.0.0.1:3001）
 *   TOPIC_ACCEPTANCE_TIMEOUT_MS（单场景验课等待上限，默认 30 分钟）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BASE = (process.env.TOPIC_ACCEPTANCE_BASE_URL || 'http://127.0.0.1:3001').replace(/\/$/, '');
const ORIGIN = 'http://localhost:5173';
const TIMEOUT_MS = Number(process.env.TOPIC_ACCEPTANCE_TIMEOUT_MS) || 30 * 60_000;
const POLL_MS = 8_000;

const args = new Map();
for (const raw of process.argv.slice(2)) {
  const [k, v] = raw.replace(/^--/, '').split('=');
  args.set(k, v ?? '');
}
const ALL = process.argv.includes('--all');
const DRY = process.argv.includes('--dry');
const SCENARIO = args.get('scenario') || '';
const REPORT_DIR = path.resolve(ROOT, args.get('report') || 'out/topic-acceptance');
const FIXTURE_DIR = path.resolve(ROOT, 'doc/topic-pack/fixtures');

let cookie = '';
const log = (s) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${s}`);

async function api(method, url, body, timeoutMs = 120_000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${BASE}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function unwrap(res) {
  const payload = res.json || {};
  const data = payload.data !== undefined ? payload.data : payload;
  return data && typeof data === 'object' && data.data !== undefined ? data.data : data;
}

async function login() {
  const name = process.env.E2E_ADMIN_NAME || process.env.INIT_ADMIN_NAME;
  const password = process.env.E2E_ADMIN_PASSWORD || process.env.INIT_ADMIN_PASSWORD;
  if (!name || !password) throw new Error('缺少 E2E_ADMIN_NAME / E2E_ADMIN_PASSWORD（或 INIT_*）');
  const res = await fetch(`${BASE}/api/admin-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
    body: JSON.stringify({ name, password, remember: true }),
  });
  const setCookie = res.headers.get('set-cookie') || '';
  cookie = setCookie.split(';')[0] || '';
  if (!res.ok || !cookie) throw new Error(`管理员登录失败 http=${res.status}`);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function importFixture(key) {
  const file = path.join(FIXTURE_DIR, `${key}.json`);
  if (!fs.existsSync(file)) throw new Error(`缺少 fixture：${path.relative(ROOT, file)}（先跑 build-topic-pack-fixtures.mjs）`);
  const bundle = JSON.parse(fs.readFileSync(file, 'utf-8'));
  const res = await api('POST', '/api/admin/topic-packs/import', bundle, 120_000);
  if (res.status !== 200) throw new Error(`导入失败 http=${res.status} ${JSON.stringify(res.json)?.slice(0, 300)}`);
  const data = unwrap(res);
  log(`导入 ${key}：${data.added?.length ?? 0} 份资料，packId=${data.packId}`);
  return data;
}

async function waitValidation(packId, runId) {
  const started = Date.now();
  while (Date.now() - started < TIMEOUT_MS) {
    await sleep(POLL_MS);
    const res = await api('GET', `/api/admin/topic-packs/${encodeURIComponent(packId)}/validate/${encodeURIComponent(runId)}`);
    if (res.status !== 200) continue;
    const run = unwrap(res);
    if (run.status !== 'running') return run;
    log(`  验课进行中…（${Math.round((Date.now() - started) / 1000)}s）`);
  }
  throw new Error(`验课等待超时（${TIMEOUT_MS}ms）`);
}

function gatesOf(run) {
  const results = Array.isArray(run.results) ? run.results : [];
  const summary = run.summary || {};
  const pathReady = Number(summary.pathReady) || 0;
  const canaryHits = Number(summary.canaryHits) || 0;
  const materialCount = results[0]?.materialCount || 0;
  const readyResults = results.filter((r) => r.status === 'path_ready');
  // 2026-12-13：门限曾按「过半即过」判定，S3 实测 1/2 路径就绪仍报 ✓，把
  // 「周敏（work）目标未确认」藏在通过结果里。验课的用途是判断这套包能不能开放，
  // 任一所选画像拿不到路径都必须暴露，不能由另一张画像代偿。
  const readyWithRefs = readyResults.filter((r) => Number(r.referencedMaterials) > 0).length;
  const coverage = readyResults.length
    ? Math.min(...readyResults.map((r) => (r.materialCount ? r.referencedMaterials / r.materialCount : 0)))
    : 0;
  return {
    G1_canary_zero: { pass: canaryHits === 0, value: canaryHits },
    G2_path_ready: {
      pass: results.length > 0 && pathReady === results.length,
      value: `${pathReady}/${results.length}`,
    },
    G3_material_coverage: {
      pass: readyResults.length > 0 && readyWithRefs === readyResults.length && coverage >= 0.6,
      value: `${Math.round(coverage * 100)}%`,
    },
    G4_cost_known: { pass: summary.totalUsd !== null, value: summary.totalUsd },
  };
}

function renderReport(rows) {
  const lines = [
    '# 开放专题包验收报告',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    `- 目标服务：${BASE}`,
    `- 模式：${DRY ? '只导入（dry）' : '导入 + 验课'}`,
    '',
    '| 场景 | 导入资料 | 路径就绪 | 边界命中 | 引用覆盖 | 成本 | 门限 |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const row of rows) {
    if (row.error) {
      lines.push(`| ${row.key} | ${row.materials ?? '-'} | - | - | - | - | ✗ ${row.error} |`);
      continue;
    }
    const g = row.gates || {};
    const gateText = Object.entries(g).map(([k, v]) => `${v.pass ? '✓' : '✗'} ${k}`).join('<br>');
    lines.push(
      `| ${row.key} | ${row.materials} | ${g.G2_path_ready?.value ?? '-'} | ${g.G1_canary_zero?.value ?? '-'} | `
      + `${g.G3_material_coverage?.value ?? '-'} | ${g.G4_cost_known?.value === null ? '单价未配置' : g.G4_cost_known?.value ?? '-'} | ${gateText} |`
    );
  }
  lines.push('', '## 逐画像明细', '');
  for (const row of rows) {
    if (!row.run) continue;
    lines.push(`### ${row.key}（run ${row.run.id}）`, '');
    for (const item of row.run.results || []) {
      const statusText = {
        path_ready: '路径就绪',
        goal_not_converged: '目标未确认',
        path_timeout: '路径超时',
        failed: '失败',
        pending: '排队',
      }[item.status] || item.status;
      lines.push(`- ${item.name}（${item.goalType}）：${statusText}`
        + `${item.pathTitle ? ` · ${item.pathTitle}` : ''}`
        + `${item.stageCount ? ` · ${item.stageCount} 段 / ${item.taskCount} 任务` : ''}`
        + `${item.referencedMaterials ? ` · 引用 ${item.referencedMaterials}/${item.materialCount} 份` : ''}`
        + `${item.canaryHits?.length ? ` · 边界命中 ${item.canaryHits.length} 处` : ''}`
        + `${item.error ? ` · ${item.error}` : ''}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

async function runScenario(key) {
  const imported = await importFixture(key);
  const packId = imported.packId;
  if (DRY) return { key, packId, materials: imported.added?.length ?? 0, gates: null, run: null };

  const startRes = await api('POST', `/api/admin/topic-packs/${encodeURIComponent(packId)}/validate`, { count: 2 }, 120_000);
  if (startRes.status !== 200) {
    return { key, packId, materials: imported.added?.length ?? 0, error: `启动验课失败 http=${startRes.status}` };
  }
  const started = unwrap(startRes);
  log(`启动验课 ${key}：runId=${started.runId}，画像 ${started.personae?.map((p) => p.name).join(' / ')}`);
  const run = await waitValidation(packId, started.runId);
  const gates = gatesOf(run);
  const gateSummary = Object.entries(gates).map(([k, v]) => `${k}=${v.pass ? 'pass' : 'fail'}(${v.value})`).join(' ');
  log(`验课完成 ${key}：${gateSummary}`);
  return { key, packId, materials: imported.added?.length ?? 0, gates, run };
}

async function main() {
  const keys = ALL ? ['s1', 's2', 's3', 's4'] : SCENARIO ? [SCENARIO] : [];
  if (!keys.length) {
    console.error('用法：--scenario=s1|s2|s3|s4 或 --all [--dry] [--report=dir]');
    process.exit(2);
  }
  await login();
  const rows = [];
  for (const key of keys) {
    try {
      rows.push(await runScenario(key));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`${key} 失败：${message}`);
      rows.push({ key, error: message });
    }
  }
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const reportPath = path.join(REPORT_DIR, `report-${Date.now()}.md`);
  fs.writeFileSync(reportPath, renderReport(rows), 'utf-8');
  log(`报告：${path.relative(ROOT, reportPath)}`);

  const failedGates = rows.filter((row) => row.error || (row.gates && Object.values(row.gates).some((g) => !g.pass)));
  if (failedGates.length) {
    console.error(`未通过 ${failedGates.length} 个场景：${failedGates.map((row) => row.key).join(', ')}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
