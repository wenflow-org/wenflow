#!/usr/bin/env node
/**
 * WenFlow 多栈现场一览：端口 / 进程 / DSH 会话归属 / Vite 代理目标 / 当前 DB / 残留锁。
 *
 * 为什么需要它：同一个 checkout 可以同时被多个 DSH 会话使用（各自起后端/Vite），
 * 只看端口号或 `.env` 分不清 3001 与 3012 分别是谁、指向哪个库。本脚本只读，不改进程/DB。
 *
 * 用法：node scripts/stack-status.mjs [--json]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND = path.join(ROOT, 'backend');
const WATCH_PORTS = new Set([3001, 3012, 5173, 5174, 52632]);
const asJson = process.argv.includes('--json');

function psJson(command) {
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)',
    "$procs=@(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{pid=$_.ProcessId;ppid=$_.ParentProcessId;name=$_.Name;cmd=[string]$_.CommandLine;started=if($_.CreationDate){$_.CreationDate.ToString('s')}else{''}} })",
    "$listeners=@(Get-NetTCPConnection -State Listen | Where-Object { @(3001,3012,5173,5174,52632) -contains $_.LocalPort } | ForEach-Object { [pscustomobject]@{port=[int]$_.LocalPort;pid=[int]$_.OwningProcess} })",
    '$out=[pscustomobject]@{procs=$procs;listeners=$listeners}',
    '$out | ConvertTo-Json -Depth 4 -Compress',
  ].join('; ');
  return JSON.parse(execFileSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).replace(/^\uFEFF/, ''));
}

let snapshot;
try {
  snapshot = psJson();
} catch (error) {
  console.error('无法读取本机进程/端口：', error?.message || error);
  process.exit(1);
}

const procs = new Map((Array.isArray(snapshot.procs) ? snapshot.procs : [snapshot.procs]).map((p) => [Number(p.pid), p]));
const listeners = (Array.isArray(snapshot.listeners) ? snapshot.listeners : [snapshot.listeners]).filter(Boolean).sort((a, b) => a.port - b.port);

function ancestors(pid) {
  const out = [];
  let cur = procs.get(Number(pid));
  for (let i = 0; cur && i < 16; i += 1) {
    out.push(cur);
    if (!cur.ppid || Number(cur.ppid) === Number(cur.pid)) break;
    cur = procs.get(Number(cur.ppid));
  }
  return out;
}

const ptcRuntimes = [...procs.values()].filter((p) => p.name === 'DeepSeek Harness.exe' && /dsh-ptc-runtime-node[\\/]lib[\\/]process\.js/.test(p.cmd || ''));
const currentRuntime = ancestors(process.pid).find((p) => ptcRuntimes.some((r) => r.pid === p.pid));

function ownerOf(pid) {
  // 端口子进程的父链会经过 DSH subprocess runner；PTC runtime 是 runner 的兄弟，不是祖先。
  const runner = ancestors(pid).find((p) => /dsh-subprocess-local[\\/]lib[\\/]runner\.js/.test(String(p.cmd || '')));
  if (runner) return { label: `DSH runner ${runner.pid}`, ptcPid: null, runnerPid: runner.pid };
  const self = procs.get(Number(pid));
  return { label: self ? `${self.name} ${self.pid}` : 'unknown', ptcPid: null, runnerPid: null };
}

function viteTarget(pid) {
  for (const p of ancestors(pid)) {
    const m = String(p.cmd || '').match(/VITE_DEV_API_TARGET\s*=\s*['"]?([^'"\s;]+)/);
    if (m) return m[1];
  }
  return null;
}

const locks = [];
const runtimeDir = path.join(BACKEND, '.runtime');
if (existsSync(runtimeDir)) {
  for (const name of readdirSync(runtimeDir)) {
    if (!/^instance-.*\.lock$/.test(name)) continue;
    try {
      const lock = JSON.parse(readFileSync(path.join(runtimeDir, name), 'utf8'));
      locks.push({ name, ...lock });
    } catch { /* 损坏锁文件不读 */ }
  }
}
const lockByPid = new Map(locks.map((l) => [Number(l.pid), l]));

function normalizeDbPath(key) {
  const raw = String(key || '').replace(/^file:/, '').split('?')[0];
  if (!raw) return null;
  // 旧锁键把 file:./dev.db 错锚在 backend/ 下；实际 Prisma 相对 backend/prisma 解析（instance-lock 待修）。
  // 绝对路径也要 fallback：3001 的旧锁键是 backend\dev.db，但实际文件在 backend\prisma\dev.db。
  const candidates = [];
  if (path.isAbsolute(raw)) {
    candidates.push(raw);
    const rel = path.relative(BACKEND, raw);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) candidates.push(path.join(BACKEND, 'prisma', rel));
  } else {
    const rel = raw.replace(/^\.?[\\/]?/, '');
    candidates.push(path.resolve(BACKEND, 'prisma', rel), path.resolve(BACKEND, raw));
  }
  return candidates.find((p) => existsSync(p)) || candidates[candidates.length - 1];
}

const rows = listeners.map(({ port, pid }) => {
  const p = procs.get(Number(pid));
  const owner = ownerOf(pid);
  const lock = lockByPid.get(Number(pid));
  const db = lock ? normalizeDbPath(lock.key) : null;
  const proxy = port === 5173 || port === 5174 ? viteTarget(pid) : null;
  return {
    port, pid: Number(pid), service: port === 5173 || port === 5174 ? 'frontend' : port === 3001 || port === 3012 ? 'backend' : 'gui',
    started: p?.started || '', command: p?.cmd || '', owner: owner.label, ownerPid: owner.runnerPid,
    proxy, db, dbExists: db ? existsSync(db) : null, lockKey: lock?.key || null,
  };
});

const staleLocks = locks.filter((l) => !procs.has(Number(l.pid))).map((l) => `${l.name} (pid ${l.pid})`);
const chromeByOwner = new Map();
for (const p of procs.values()) {
  if (p.name !== 'chrome-headless-shell.exe') continue;
  const owner = ownerOf(p.pid);
  if (owner.ptcPid) chromeByOwner.set(owner.ptcPid, (chromeByOwner.get(owner.ptcPid) || 0) + 1);
}
const runtimes = ptcRuntimes.map((r) => ({
  pid: r.pid, started: r.started, isCurrent: currentRuntime ? r.pid === currentRuntime.pid : false,
  listeners: [],
  chromeRoots: [...procs.values()].filter((p) => p.name === 'chrome-headless-shell.exe' && Number(p.ppid) === r.pid).length,
}));
const runners = [...procs.values()]
  .filter((p) => /dsh-subprocess-local[\\/]lib[\\/]runner\.js/.test(String(p.cmd || '')))
  .map((r) => ({ pid: r.pid, started: r.started, listeners: rows.filter((x) => x.ownerPid === r.pid).map((x) => x.port) }))
  .filter((r) => r.listeners.length > 0);

const backends = rows.filter((r) => r.service === 'backend');
const frontends = rows.filter((r) => r.service === 'frontend');
const report = { createdAt: new Date().toISOString(), root: ROOT, rows, dshRuntimes: runtimes, staleLocks, warnings: [] };
if (backends.length > 1) report.warnings.push(`有 ${backends.length} 个后端同时在跑：${backends.map((b) => `${b.port}(${b.ownerPid || '?'})`).join(', ')}`);
if (frontends.length > 1) report.warnings.push(`有 ${frontends.length} 个 Vite 同时在跑：${frontends.map((f) => f.port).join(', ')}`);
if (staleLocks.length) report.warnings.push(`有 ${staleLocks.length} 个已退出进程的残留锁文件`);

if (asJson) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exit(0);
}

function hourMinute(iso) {
  if (!iso) return '-';
  const m = String(iso).match(/^(?:\d{4}-)?(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  return m ? `${m[1]}-${m[2]} ${m[3]}:${m[4]}` : iso.slice(0, 16);
}

console.log(`WenFlow stack status  ${new Date().toLocaleString()}`);
console.log(`checkout: ${ROOT}`);
console.log('');
console.log('PORT  SERVICE   PID    STARTED  OWNER                          DESTINATION');
for (const r of rows) {
  let dest = '-';
  if (r.proxy) dest = `proxy → ${r.proxy}`;
  else if (r.db) dest = `${r.db}${r.dbExists ? '' : ' (missing!)'}`;
  console.log(`${String(r.port).padEnd(5)} ${r.service.padEnd(9)} ${String(r.pid).padEnd(6)} ${hourMinute(r.started).padEnd(8)} ${r.owner.padEnd(30)} ${dest}`);
}
console.log('');
for (const r of rows) {
  if (r.db && r.lockKey && path.resolve(String(r.lockKey).replace(/^file:/, '')) !== path.resolve(r.db)) {
    console.log(`  note: :${r.port} runtime lock key 是 ${r.lockKey}，实际解析到 ${r.db}`);
  }
}
console.log('DSH subprocess runners owning ports:');
for (const r of runners) console.log(`  runner ${r.pid}  started ${hourMinute(r.started)}  ports ${r.listeners.join(',')}`);
const activeRuntimes = runtimes.filter((r) => r.isCurrent || r.chromeRoots > 0);
if (activeRuntimes.length) {
  console.log('DSH PTC runtimes with browsers:');
  for (const r of activeRuntimes) console.log(`  ${r.pid}${r.isCurrent ? ' [this session]' : ''}  chrome-root-processes: ${r.chromeRoots}`);
}
if (report.warnings.length) {
  console.log('');
  for (const w of report.warnings) console.log(`WARN ${w}`);
}
if (staleLocks.length) console.log(`stale locks (pid 已退出): ${staleLocks.join(', ')}`);
console.log('');
console.log('只读检查；不会停止任何服务。看某个库的文件大小/修改时间：');
for (const db of [...new Set(rows.map((r) => r.db).filter(Boolean))]) {
  if (existsSync(db)) {
    const st = statSync(db);
    console.log(`  ${db}  ${(st.size / 1024 / 1024).toFixed(1)} MB  mtime ${st.mtime.toISOString()}`);
  }
}
