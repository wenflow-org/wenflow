#!/usr/bin/env node
/**
 * WenFlow 跨平台环境初始化向导（支持 --auto 零交互补齐，Windows / macOS / Linux 通用）。
 *
 * 用法：
 *   node scripts/setup-env.mjs          # 交互式初始化（可一路回车跳过模型配置，进 /admin UI 再配）
 *   node scripts/setup-env.mjs --auto   # 仅自动创建 backend/.env 并补齐加密密钥与本地开发默认值
 *   node scripts/setup-env.mjs --edit   # 用系统编辑器打开 backend/.env
 */
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND_DIR = join(ROOT_DIR, 'backend');
const ENV_PATH = join(BACKEND_DIR, '.env');
const ENV_EXAMPLE_PATH = join(BACKEND_DIR, '.env.example');

const PLACEHOLDER_KEYS = new Set([
  '',
  'sk-your-api-key',
  'your-api-key',
  'replace-with-your-api-key',
]);

const DEFAULT_DEV_CORS = 'http://localhost:5173,http://localhost:3000,http://127.0.0.1:5173';

function isPlaceholderKey(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return PLACEHOLDER_KEYS.has(normalized) || /^(?:your[-_].*|changeme|sk-xxx|\$\{.*\})$/.test(normalized);
}

function generateJwtSecret() {
  return randomBytes(48).toString('base64');
}

function generateEncryptionKey() {
  return randomBytes(32).toString('base64');
}

function parseEnvLines(raw) {
  return String(raw || '').split(/\r?\n/);
}

function getEnvValue(lines, key) {
  const re = new RegExp(`^\\s*${key}\\s*=(.*)$`);
  for (const line of lines) {
    const match = line.match(re);
    if (match) {
      return match[1].trim().replace(/^["']|["']$/g, '');
    }
  }
  return '';
}

function setEnvValue(lines, key, value) {
  const re = new RegExp(`^\\s*${key}\\s*=`);
  const nextLine = `${key}=${value}`;
  const out = [];
  let replaced = false;
  for (const line of lines) {
    if (re.test(line)) {
      if (!replaced) {
        out.push(nextLine);
        replaced = true;
      }
      continue;
    }
    out.push(line);
  }
  if (!replaced) {
    if (out.length > 0 && out[out.length - 1] !== '') {
      out.push('');
    }
    out.push(nextLine);
  }
  return out;
}

function setFilePermissions(filePath) {
  if (process.platform !== 'win32') {
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // ignore chmod failures on filesystems that don't support POSIX mode bits
    }
  }
}

function createInitialLines() {
  if (existsSync(ENV_EXAMPLE_PATH)) {
    let lines = parseEnvLines(readFileSync(ENV_EXAMPLE_PATH, 'utf8'));
    // 全新初始化默认允许「无 Key 启动 → 进 /admin 可视化配置」，清理示例占位与旧硬编码模型
    lines = setEnvValue(lines, 'AI_API_URL', '');
    lines = setEnvValue(lines, 'AI_API_KEY', '');
    lines = setEnvValue(lines, 'AI_MODEL', '');
    lines = setEnvValue(lines, 'CORS_ORIGIN', DEFAULT_DEV_CORS);
    return lines;
  }

  return [
    'NODE_ENV=development',
    'PORT=3001',
    'DATABASE_URL=file:./dev.db',
    'SYSTEM_DATABASE_URL=file:../system.db',
    'FRONTEND_URL=http://localhost:5173',
    `CORS_ORIGIN=${DEFAULT_DEV_CORS}`,
    'TRUST_PROXY=127.0.0.1,::1',
    'ADMIN_ACCESS_MODE=private',
    'JWT_SECRET=',
    'SECRET_ENCRYPTION_CURRENT_KEY_ID=v1',
    'SECRET_ENCRYPTION_KEYS=',
    'AI_API_URL=',
    'AI_API_KEY=',
    'AI_MODEL=',
    'INIT_ADMIN_NAME=admin',
    'INIT_ADMIN_EMAIL=admin@wenflow.local',
    'INIT_ADMIN_PASSWORD=',
  ];
}

export function ensureBootstrapEnv({ quiet = false } = {}) {
  if (!existsSync(BACKEND_DIR)) {
    throw new Error(`未找到后端目录: ${BACKEND_DIR}`);
  }

  const created = !existsSync(ENV_PATH);
  let lines = created ? createInitialLines() : parseEnvLines(readFileSync(ENV_PATH, 'utf8'));
  const changes = [];

  if (created) changes.push('创建 backend/.env');

  const requiredDefaults = [
    ['NODE_ENV', 'development'],
    ['PORT', '3001'],
    ['DATABASE_URL', 'file:./dev.db'],
    ['SYSTEM_DATABASE_URL', 'file:../system.db'],
    ['FRONTEND_URL', 'http://localhost:5173'],
    ['CORS_ORIGIN', DEFAULT_DEV_CORS],
    ['TRUST_PROXY', '127.0.0.1,::1'],
    ['INIT_ADMIN_NAME', 'admin'],
    ['INIT_ADMIN_EMAIL', 'admin@wenflow.local'],
  ];

  for (const [key, fallback] of requiredDefaults) {
    if (!getEnvValue(lines, key)) {
      lines = setEnvValue(lines, key, fallback);
    }
  }

  const jwtSecret = getEnvValue(lines, 'JWT_SECRET');
  if (!jwtSecret || jwtSecret.length < 32) {
    lines = setEnvValue(lines, 'JWT_SECRET', generateJwtSecret());
    changes.push('自动生成 JWT_SECRET');
  }

  const keyId = getEnvValue(lines, 'SECRET_ENCRYPTION_CURRENT_KEY_ID') || 'v1';
  lines = setEnvValue(lines, 'SECRET_ENCRYPTION_CURRENT_KEY_ID', keyId);

  const encKeys = getEnvValue(lines, 'SECRET_ENCRYPTION_KEYS');
  if (!encKeys || /^v\d+:$/i.test(encKeys)) {
    lines = setEnvValue(lines, 'SECRET_ENCRYPTION_KEYS', `${keyId}:${generateEncryptionKey()}`);
    changes.push('自动生成数据库加密密钥环');
  }

  if (created || changes.length > 0) {
    mkdirSync(BACKEND_DIR, { recursive: true });
    writeFileSync(ENV_PATH, `${lines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
    setFilePermissions(ENV_PATH);
    if (!quiet) {
      console.log(`[env] 已就绪（${changes.join('、')}）: ${ENV_PATH}`);
    }
  }

  const aiKeyConfigured = !isPlaceholderKey(getEnvValue(lines, 'AI_API_KEY'));
  return { envPath: ENV_PATH, created, changes, aiKeyConfigured, lines };
}

function openEnvEditor() {
  ensureBootstrapEnv({ quiet: true });
  if (process.platform === 'win32') {
    const res = spawnSync('notepad.exe', [ENV_PATH], { stdio: 'inherit' });
    process.exit(res.status ?? 0);
  }
  const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === 'darwin' ? 'open' : 'xdg-open');
  const res = spawnSync(editor, [ENV_PATH], { stdio: 'inherit' });
  if (res.error) {
    console.log(`请使用任意文本编辑器打开：${ENV_PATH}`);
  }
  process.exit(res.status ?? 0);
}

async function runInteractive() {
  const state = ensureBootstrapEnv();
  let lines = state.lines;

  console.log('');
  console.log('WenFlow 环境配置向导');
  console.log('说明：加密密钥已自动生成；模型与向量/重排配置推荐启动后在 /admin 管理后台界面完成。');
  console.log('      下方所有提问均可直接按回车跳过（不阻塞无 Key 启动）。');
  console.log('');

  const rl = createInterface({ input, output });
  try {
    const ask = async (label, current = '', { mask = false } = {}) => {
      const hint = current ? (mask ? '已配置，回车保留' : current) : '回车跳过 / 进后台再配';
      const answer = await rl.question(`${label} [${hint}]: `);
      return answer.trim();
    };

    const currentUrl = getEnvValue(lines, 'AI_API_URL');
    const nextUrl = await ask('AI_API_URL（OpenAI 兼容接口地址，可选）', currentUrl);
    if (nextUrl) lines = setEnvValue(lines, 'AI_API_URL', nextUrl);

    const hasAiKey = !isPlaceholderKey(getEnvValue(lines, 'AI_API_KEY'));
    const nextKey = await ask('AI_API_KEY（主对话密钥，可选）', hasAiKey ? 'set' : '', { mask: true });
    if (nextKey) lines = setEnvValue(lines, 'AI_API_KEY', nextKey);

    const finalHasAiKey = !isPlaceholderKey(getEnvValue(lines, 'AI_API_KEY'));
    if (finalHasAiKey) {
      const currentModel = getEnvValue(lines, 'AI_MODEL');
      const nextModel = await ask('AI_MODEL（默认模型 ID，可选）', currentModel);
      if (nextModel) lines = setEnvValue(lines, 'AI_MODEL', nextModel);
    }

    const currentAdmin = getEnvValue(lines, 'INIT_ADMIN_NAME') || 'admin';
    const nextAdmin = await ask('INIT_ADMIN_NAME（初始管理员用户名）', currentAdmin);
    if (nextAdmin) lines = setEnvValue(lines, 'INIT_ADMIN_NAME', nextAdmin);

    const hasAdminPwd = Boolean(getEnvValue(lines, 'INIT_ADMIN_PASSWORD'));
    const nextPwd = await ask(
      'INIT_ADMIN_PASSWORD（开发环境留空用默认口令；生产需 >=12 位含大小写+数字）',
      hasAdminPwd ? 'set' : '',
      { mask: true }
    );
    if (nextPwd) lines = setEnvValue(lines, 'INIT_ADMIN_PASSWORD', nextPwd);

    writeFileSync(ENV_PATH, `${lines.join('\n').replace(/\n+$/, '')}\n`, 'utf8');
    setFilePermissions(ENV_PATH);
  } finally {
    rl.close();
  }

  console.log('');
  console.log('配置完成：');
  console.log(`  文件:       ${ENV_PATH}`);
  console.log(`  JWT_SECRET: 已配置`);
  console.log(`  加密密钥环: 已配置`);
  console.log(`  AI_API_KEY: ${!isPlaceholderKey(getEnvValue(lines, 'AI_API_KEY')) ? '已配置' : '未配置（启动后可在 /admin 后台界面配置）'}`);
  console.log('下一步：运行 npm run dev 启动前后端服务。');
}

const isDirectEntry = Boolean(process.argv[1])
  && resolve(process.argv[1]).toLowerCase() === resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (isDirectEntry) {
  const args = new Set(process.argv.slice(2));
  if (args.has('--edit')) {
    openEnvEditor();
  } else if (args.has('--auto')) {
    ensureBootstrapEnv({ quiet: args.has('--quiet') });
  } else if (args.has('--help') || args.has('-h')) {
    console.log('用法: node scripts/setup-env.mjs [--auto [--quiet] | --edit]');
  } else {
    await runInteractive();
  }
}
