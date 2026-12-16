#!/usr/bin/env node
/**
 * 全新部署健康中心自检：空库 → 三库迁移（主/系统/遥测）→ 冷启动 → 管理员登录 → 注册设置首启回退断言 → 断言健康中心全绿。
 *
 * 为什么要有它：本地健康中心是绿的，可能只是因为我们这台机器的库攒了历史状态。
 * 别人 git clone 后 `npm run dev`，健康中心必须同样全绿——这只能靠「从空库真起一次」
 * 来证明，而不是靠读代码推断。CI 每次 push 跑一遍，防止种子/对账/契约漂移把新部署变红。
 *
 * 用法：node scripts/check-fresh-health.mjs [--keep]
 *   --keep 保留临时库、日志与进程目录，便于排查（默认结束时清理）。
 * 退出码：0 = 全绿；1 = 有异常项 / 健康中心不可达 / 启动或迁移失败。
 *
 * 注意：脚本只碰自己的临时目录（backend/prisma/.fresh-health-*，其中含独立 WENFLOW_RUNTIME_DIR），
 * 不改 backend/.env，也不碰 dev.db / system.db 与 backend/.runtime 的钥匙环标记；所有路径与端口均由本次运行生成。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, openSync, closeSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = join(root, 'backend');
const prismaBin = join(backendDir, 'node_modules', 'prisma', 'build', 'index.js');
const tsNodeBin = join(backendDir, 'node_modules', 'ts-node', 'dist', 'bin.js');
const contractsRequire = createRequire(join(root, 'packages', 'contracts', 'package.json'));
const keep = process.argv.includes('--keep');

const ADMIN_NAME = 'admin';
const ADMIN_PASSWORD = 'FreshHealth2026x';
const READY_TIMEOUT_MS = 180_000;

function log(message) {
  console.log(`[fresh-health] ${message}`);
}

function fail(message, detail = '') {
  console.error(`[fresh-health] ✗ ${message}${detail ? `：${detail}` : ''}`);
  /* CI 里把失败原因抬成 annotation：job 页面摘要可直接看到，不必翻原始日志。 */
  if (process.env.GITHUB_ACTIONS) {
    const oneLine = `${message}${detail ? `：${detail}` : ''}`.replace(/\r?\n/g, ' ').slice(0, 800);
    console.error(`::error::fresh-health ${oneLine}`);
  }
  process.exitCode = 1;
}

function run(command, args, env) {
  const result = spawnSync(command, args, {
    cwd: backendDir,
    env,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} 失败（exit=${result.status}）\n${result.stdout || ''}${result.stderr || ''}`,
    );
  }
  return result;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForReady(baseUrl, deadline) {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/readyz`);
      if (res.ok) return true;
    } catch {
      /* 还没监听，继续等 */
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return false;
}

async function login(baseUrl) {
  const res = await fetch(`${baseUrl}/api/admin-auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: ADMIN_NAME, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) {
    throw new Error(`管理员登录失败：HTTP ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  const cookies = typeof res.headers.getSetCookie === 'function'
    ? res.headers.getSetCookie()
    : [res.headers.get('set-cookie') || ''];
  return cookies.map((cookie) => cookie.split(';')[0]).filter(Boolean).join('; ');
}

/** R-03：全新空库首启时，平台注册设置必须可读（DB 无行 → 回退 backend/config/platform-settings.json 并回写）。 */
async function assertRegistrationSettings(baseUrl, cookie) {
  const publicRes = await fetch(`${baseUrl}/api/auth/registration-status`);
  let publicPayload = null;
  try { publicPayload = await publicRes.json(); } catch { /* 非 JSON 响应按失败处理 */ }
  const publicOk = publicRes.ok
    && publicPayload?.success === true
    && publicPayload?.data?.registrationEnabled === true
    && publicPayload?.data?.temporaryUnavailable !== true;
  if (!publicOk) {
    fail('空库注册设置读取失败（GET /api/auth/registration-status）', `HTTP ${publicRes.status} ${JSON.stringify(publicPayload).slice(0, 300)}`);
  }

  const adminRes = await fetch(`${baseUrl}/api/admin/settings/registration`, { headers: { Cookie: cookie } });
  let adminPayload = null;
  try { adminPayload = await adminRes.json(); } catch { /* 非 JSON 响应按失败处理 */ }
  const adminOk = adminRes.ok && adminPayload?.success === true && adminPayload?.data?.registrationEnabled === true;
  if (!adminOk) {
    fail('空库管理端注册设置读取失败（GET /api/admin/settings/registration）', `HTTP ${adminRes.status} ${JSON.stringify(adminPayload).slice(0, 300)}`);
  }
  if (publicOk && adminOk) {
    log('注册设置首启回退 OK：GET /api/auth/registration-status=200(registrationEnabled=true) · GET /api/admin/settings/registration=200');
  }
}

async function main() {
  if (!existsSync(prismaBin) || !existsSync(tsNodeBin)) {
    fail('依赖未安装', `先执行 cd backend && npm ci（缺 ${existsSync(prismaBin) ? 'ts-node' : 'prisma'}）`);
    return;
  }
  try {
    contractsRequire.resolve('zod');
  } catch {
    fail('契约包依赖未安装', '先在仓库根执行 npm --prefix packages/contracts ci（缺 zod；后端启动会失败）');
    return;
  }

  /* 临时目录必须落在 backend/prisma 下：Prisma 的 file: URL 相对 schema 目录解析，
     SYSTEM 用 ../ 回到 prisma 根，两个库能在同一目录里并被 --keep 一起带走。 */
  const workDir = mkdtempSync(join(backendDir, 'prisma', '.fresh-health-'));
  const base = basename(workDir);
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const logPath = join(workDir, 'backend.log');
  // 独立遥测库：必须用绝对 file URL（telemetry CLI 按 prisma/telemetry 解析相对路径，
  // 运行期遥测客户端按 backend/prisma 解析——两侧锚点不同，相对路径会分裂成两个文件）。
  const telemetryDbPath = join(workDir, 'telemetry.db').replace(/\\/g, '/');
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(port),
    DATABASE_URL: `file:./${base}/main.db`,
    SYSTEM_DATABASE_URL: `file:../${base}/system.db`,
    TELEMETRY_DATABASE_URL: `file:${telemetryDbPath}`,
    /* R-02：独立 runtime 目录（钥匙环指纹标记 + 实例锁）放进本次 workDir，
       避免与仓库既有 backend/.runtime/keyring-fingerprint.json（v1 钥匙环）冲突，
       也避免本次 fresh-health 的 fresh-health 钥匙环反向污染 backend/.runtime。 */
    WENFLOW_RUNTIME_DIR: join(workDir, 'runtime'),
    JWT_SECRET: process.env.JWT_SECRET || randomBytes(48).toString('base64'),
    SECRET_ENCRYPTION_CURRENT_KEY_ID: 'fresh-health',
    SECRET_ENCRYPTION_KEYS: `fresh-health:${randomBytes(32).toString('base64')}`,
    INIT_ADMIN_NAME: ADMIN_NAME,
    INIT_ADMIN_PASSWORD: ADMIN_PASSWORD,
    INIT_ADMIN_EMAIL: 'fresh-health@wenflow.local',
    ADMIN_ACCESS_MODE: 'private',
    FRONTEND_URL: 'http://localhost:5173',
    CORS_ORIGIN: 'http://localhost:5173',
    TRUST_PROXY: '127.0.0.1,::1',
    /* 与 setup-env.mjs 的最小模板一致：无 AI Key 也要能起来（/readyz 报 warning 即可）。 */
    AI_API_URL: '',
    AI_API_KEY: '',
    AI_MODEL: '',
    PROMPT_HOT_RELOAD: '0',
  };

  let child = null;
  let logFd = null;
  try {
    log(`空库三库迁移（${base}）`);
    run(process.execPath, [prismaBin, 'migrate', 'deploy', '--schema', 'prisma/schema.prisma'], env);
    run(process.execPath, [prismaBin, 'migrate', 'deploy', '--schema', 'prisma/system/schema.prisma'], env);
    run(process.execPath, [prismaBin, 'migrate', 'deploy', '--schema', 'prisma/telemetry/schema.prisma'], env);

    log(`冷启动（port ${port}）`);
    logFd = openSync(logPath, 'a');
    child = spawn(process.execPath, [tsNodeBin, '--transpile-only', 'src/index.ts'], {
      cwd: backendDir,
      env,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
    });

    const ready = await waitForReady(baseUrl, Date.now() + READY_TIMEOUT_MS);
    if (!ready) {
      fail('后端未在 180s 内就绪', keep ? `日志 ${logPath}` : '加 --keep 保留日志');
      return;
    }

    const cookie = await login(baseUrl);
    await assertRegistrationSettings(baseUrl, cookie);
    const res = await fetch(`${baseUrl}/api/admin/health-center/summary?refresh=1`, {
      headers: { Cookie: cookie },
    });
    const payload = await res.json();
    if (!res.ok || !payload?.success) {
      fail('健康中心接口失败', `HTTP ${res.status} ${JSON.stringify(payload).slice(0, 300)}`);
      return;
    }

    const report = payload.data;
    const items = report?.health?.items || [];
    const badItems = items.filter((item) => item.severity === 'error' || item.severity === 'warn');
    const recon = report?.reconciliation || {};
    const reconKeys = [
      'missingRegistration', 'zombieRegistration', 'missingActive', 'zombieActive',
      'zombieSkillActive', 'unwired',
    ];
    const reconIssues = reconKeys.reduce((sum, key) => sum + (Number(recon[key]) || 0), 0);
    const live = Number(report?.completion?.live) || 0;

    log(`健康项 ${items.length}（异常 ${report?.health?.abnormal ?? '?'}）· 对账问题 ${reconIssues} · 已就绪技能 ${live}`);

    if (Number(report?.health?.abnormal) !== 0 || badItems.length > 0) {
      for (const item of badItems) {
        console.error(`[fresh-health]   ✗ ${item.id} ${item.severity} count=${item.count} ${item.status}`);
        for (const line of (item.detail || []).slice(0, 5)) console.error(`[fresh-health]       ${line}`);
      }
      fail('健康中心不是全绿');
    }
    if (reconIssues > 0) {
      fail('技能四向对账有缺口', reconKeys.map((key) => `${key}=${recon[key] ?? 0}`).join(' '));
    }
    if (live <= 0) {
      fail('没有技能达到 live 完成度', '空库种子/ACTIVE prompt 同步可能没跑');
    }

    if (!process.exitCode) log('✓ 空库首次部署健康中心全绿');
  } catch (error) {
    fail('自检异常', error instanceof Error ? error.message : String(error));
  } finally {
    if (child) {
      try {
        child.kill();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (child.exitCode === null) child.kill('SIGKILL');
      } catch {
        /* 进程可能已退出 */
      }
    }
    if (logFd !== null) closeSync(logFd);
    if (!keep) {
      try {
        rmSync(workDir, { recursive: true, force: true });
      } catch {
        /* Windows 上句柄尚未释放时留给系统清理，不影响结论 */
      }
    } else {
      log(`保留现场：${workDir}（日志 backend.log）`);
    }
  }
}

main().catch((error) => {
  fail('自检异常', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
