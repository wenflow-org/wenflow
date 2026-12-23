import 'dotenv/config';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';
import { databaseSpaceStatus, VacuumScope, vacuumDatabases } from './database-vacuum';
import { resolveLockFilePath } from '../utils/instance-lock';

if (process.platform !== 'win32') process.umask(0o077);

function argumentValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function resolveRoots() {
  const backendRoot = resolve(__dirname, '..', '..');
  const parent = resolve(backendRoot, '..');
  const projectRoot = existsSync(resolve(parent, 'frontend')) || existsSync(resolve(parent, '.git'))
    ? parent
    : undefined;
  return { backendRoot, projectRoot };
}

/** 单实例锁存在且 pid 仍活着 → 拒绝 VACUUM（无法保证已停机）。 */
function assertNoLiveInstance(): void {
  const databaseUrl = process.env.DATABASE_URL || '';
  if (!databaseUrl) return;
  let lockPath: string;
  try {
    lockPath = resolveLockFilePath(databaseUrl);
  } catch {
    return;
  }
  if (!existsSync(lockPath)) return;
  let pid: number | null = null;
  try {
    const parsed = JSON.parse(readFileSync(lockPath, 'utf-8')) as { pid?: unknown };
    pid = typeof parsed.pid === 'number' ? parsed.pid : null;
  } catch {
    return;
  }
  if (pid === null) return;
  try {
    process.kill(pid, 0);
  } catch {
    return; // 进程已不存在：陈旧锁，放行
  }
  throw new Error(`检测到后端仍在运行（pid=${pid}，锁文件 ${lockPath}）。请先停止服务再加 --confirm-quiesced 执行 VACUUM`);
}

function parseScope(): VacuumScope {
  const value = argumentValue('--db');
  if (!value || value === 'both') return 'both';
  if (value === 'main' || value === 'system' || value === 'telemetry') return value;
  throw new Error(`--db 仅支持 main | system | telemetry | both，收到: ${value}`);
}

async function main() {
  const command = process.argv[2];
  const { backendRoot } = resolveRoots();
  const urls = {
    databaseUrl: process.env.DATABASE_URL,
    systemDatabaseUrl: process.env.SYSTEM_DATABASE_URL,
    telemetryDatabaseUrl: process.env.TELEMETRY_DATABASE_URL
  };

  if (command === 'status') {
    const reports = await databaseSpaceStatus({ backendRoot, ...urls });
    console.log(JSON.stringify({ success: true, databases: reports }, null, 2));
    return;
  }
  if (command === 'vacuum') {
    // VACUUM 会拿写锁并整库重写。npm 脚本不再替你带 --confirm-quiesced，
    // 这里再补一道「单实例锁指向活着的进程」预检：运维忘了停后端时直接拒绝，
    // 而不是在服务运行中重写整库。
    assertNoLiveInstance();
    const results = await vacuumDatabases({
      backendRoot,
      ...urls,
      confirmQuiesced: process.argv.includes('--confirm-quiesced'),
      scope: parseScope()
    });
    console.log(JSON.stringify({ success: true, results }, null, 2));
    return;
  }
  throw new Error('用法: database-vacuum.cli status | vacuum --confirm-quiesced [--db main|system|telemetry|both]');
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
