/**
 * 进程环境装配（架构审计 §5 行动 #3：index.ts 拆分）
 *
 * 职责：加载 .env、强制安全配置检查（JWT_SECRET 强校验）、
 * 密钥加密 / 安全 HTTP / 运行时数据库路径校验。
 * 必须在任何业务初始化之前执行；校验失败直接终止进程（fail-fast）。
 */
import * as fs from 'fs';
import * as path from 'path';
import dotenv from 'dotenv';
import { logger } from '../utils/logger';
import {
  getSecretKeyringFingerprint,
  validateSecretEncryptionConfig,
  type SecretKeyringFingerprint,
} from '../utils/secret-crypto';
import { validateSafeHttpConfig } from '../utils/safe-http';
import { validateRuntimeDatabaseUrls } from '../utils/runtime-paths';
import { assertDangerSwitchesSafe } from './runtime-danger-switches';


/**
 * T9-03：Keyring 连续性标记。
 *
 * 背景：启动只校验 SECRET_ENCRYPTION_KEYS 格式；若 .env 丢失被重新生成（docker-start.sh 会生成全新
 * v1 Key）或轮换时删掉了仍需解密的旧 Key，进程照样启动，只在真正读密文时失败，/readyz 还会
 * 误报成「AI 未配置」。这里在运行目录（默认 backend/.runtime，容器为 WENFLOW_RUNTIME_DIR 所在数据卷）
 * 记下**曾经用过的 Key 指纹**；下次启动若当前 Keyring 缺了任何历史 Key，就带着 keyId 与修复命令
 * fail-fast（可用 WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1 在完成 secrets:migrate 并确认无旧密文后放行一次）。
 * 只记录指纹（不可逆），不写任何密钥原文。
 */
export const KEYRING_MARKER_FILENAME = 'keyring-fingerprint.json';

export interface KeyringContinuityResult {
  markerPath: string;
  /** 标记里记录过的历史 keyId（首次启动为空） */
  recordedKeyIds: string[];
  /** 标记记录过、但当前 SECRET_ENCRYPTION_KEYS 里缺失或指纹不同的 keyId */
  missingKeyIds: string[];
  created: boolean;
  updated: boolean;
}

/** 与 instance-lock 同锚点：默认 backend 包根；WENFLOW_RUNTIME_DIR 在容器里指到可写数据卷。 */
export function resolveKeyringMarkerPath(env: NodeJS.ProcessEnv = process.env): string {
  const configured = String(env.WENFLOW_RUNTIME_DIR || '').trim();
  const base = configured ? path.resolve(configured) : path.resolve(__dirname, '..', '..');
  return path.join(base, '.runtime', KEYRING_MARKER_FILENAME);
}

/**
 * 读取/更新 Keyring 连续性标记并返回当前缺了哪些历史 Key。纯文件副作用（不含 process.exit），便于单测。
 * 标记损坏/不可读不阻断启动：告警后按当前 Keyring 重写（否则没有恢复路径）。
 */
export function verifyKeyringContinuity(options: { env?: NodeJS.ProcessEnv; markerPath?: string } = {}): KeyringContinuityResult {
  const env = options.env ?? process.env;
  const markerPath = options.markerPath ?? resolveKeyringMarkerPath(env);
  const current = getSecretKeyringFingerprint();
  const result: KeyringContinuityResult = {
    markerPath, recordedKeyIds: [], missingKeyIds: [], created: false, updated: false
  };
  // 未配置 Keyring（非生产/本地）不启用：validateSecretEncryptionConfig(true) 已在生产强制要求。
  if (current.keys.length === 0) return result;
  const persist = () => {
    fs.mkdirSync(path.dirname(markerPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(markerPath, JSON.stringify({ schema: 'wenflow-keyring-marker/v1', keyring: current }, null, 2), { mode: 0o600 });
  };
  let recorded: SecretKeyringFingerprint | null = null;
  try {
    if (!fs.existsSync(markerPath)) {
      persist();
      result.created = true;
      return result;
    }
    const parsed = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as { keyring?: SecretKeyringFingerprint } | null;
    recorded = parsed && parsed.keyring && Array.isArray(parsed.keyring.keys) ? parsed.keyring : null;
  } catch (error) {
    logger.warn('[keyring] 连续性标记损坏或不可读，按当前 Keyring 重写（不阻断启动）', {
      markerPath,
      error: error instanceof Error ? error.message : String(error),
    });
    try { persist(); result.updated = true; } catch { /* 只读运行目录：放弃记录，不阻断 */ }
    return result;
  }
  if (!recorded || recorded.keys.length === 0) {
    try { persist(); result.updated = true; } catch { /* ignore */ }
    return result;
  }
  result.recordedKeyIds = recorded.keys.map((key) => key.keyId);
  const currentByKeyId = new Map(current.keys.map((key) => [key.keyId, key.fingerprint]));
  result.missingKeyIds = recorded.keys
    .filter((key) => currentByKeyId.get(key.keyId) !== key.fingerprint)
    .map((key) => key.keyId);
  // 没有缺失（包括加了新 Key / 切了 currentKeyId）：把新 Key 集合记入标记，下次继续校验它们。
  if (result.missingKeyIds.length === 0) {
    try { persist(); result.updated = true; } catch (error) {
      logger.warn('[keyring] 连续性标记更新失败（不阻断启动）', {
        markerPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } else if (String(env.WENFLOW_ALLOW_KEYRING_KEY_REMOVAL || '').trim() === '1') {
    // 显式放行一次：把标记更新为当前 Keyring（下次启动不再缺这两个 keyId）。
    logger.warn('[keyring] 按 WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1 放行历史密钥缺失并重写标记', {
      missingKeyIds: result.missingKeyIds,
    });
    try { persist(); result.updated = true; } catch { /* ignore */ }
  }
  return result;
}

/**
 * 一次性放行开关的残留提醒：当前 Keyring 已无历史密钥缺失，但 WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1
 * 仍留在环境里。该开关只应在 secrets:migrate 后启动一次用于重写标记，完成后必须移除；
 * 否则它会长期放行未来再次出现的密钥缺失，且不会被启动硬门拦截（它属于行为开关而非撤防开关）。
 */
export function warnUnusedKeyringRemovalOverride(
  result: Pick<KeyringContinuityResult, 'missingKeyIds'>,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (result.missingKeyIds.length > 0) return false;
  if (String(env.WENFLOW_ALLOW_KEYRING_KEY_REMOVAL || '').trim() !== '1') return false;
  logger.warn('[keyring] WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1 仍在环境中，但当前 Keyring 无历史密钥缺失；该一次性放行开关已无作用，请从 .env / 环境变量中移除');
  return true;
}

export function bootstrapEnvironment(): void {
  // 加载环境变量
  dotenv.config();

  // 第一道闸：危险开关硬门。放在 JWT 校验之前——生产环境带着「已关防线」的开关启动，
  // 后面的检查全都没意义（例如 SKIP_PERMISSIONS_AUDIT=1 时权限审计本就不会跑）。
  // 抛错→打印→exit 1，而不是让异常冒到模块顶层：容器里 exec node dist/index.js 时
  // 未捕获异常会打一屏堆栈，运维看不到「到底哪个开关该删」。
  let dangerScan;
  try {
    dangerScan = assertDangerSwitchesSafe();
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  if (dangerScan.blocking.length > 0) {
    // 仅非生产会走到这里（生产已在上面 exit）：本地调试明确告知防线已关。
    logger.warn('检测到已关闭安全/质量防线的调试开关（仅限本地）', {
      switches: dangerScan.blocking.map((item) => item.name),
    });
  }
  if (dangerScan.behavioral.length > 0) {
    // 行为开关不阻断，但必须可见：否则「以为在跑默认实现」会变成长期误判。
    logger.info('非默认行为开关已启用', {
      switches: dangerScan.behavioral.map((item) => `${item.name}（${item.risk}）`),
    });
  }

  // 强制安全配置检查
  const requiredEnvVars = ['JWT_SECRET'];

  requiredEnvVars.forEach(envVar => {
    if (!process.env[envVar]) {
      console.error(`❌ 缺少必要的环境变量: ${envVar}`);
      console.error('请在 .env 文件中配置该变量');
      process.exit(1);
    }
  });

  // JWT_SECRET 安全性检查
  if (process.env.JWT_SECRET === 'your-secret-key-change-in-production' ||
      (process.env.JWT_SECRET?.length ?? 0) < 32) {
    console.error('❌ JWT_SECRET 不安全：');
    console.error('  - 请勿使用默认值');
    console.error('  - 密钥长度至少32位');
    console.error('  - 建议使用随机生成：openssl rand -base64 32');
    process.exit(1);
  }

  logger.info('✅ 安全配置检查通过');
  validateSecretEncryptionConfig(true);
  // T9-03：Keyring 连续性 —— 缺少历史 Key 时明确报出 keyId 并终止，而不是启动后密文全解不开。
  let keyringContinuity;
  try {
    keyringContinuity = verifyKeyringContinuity();
  } catch (error) {
    console.error(`❌ Keyring 连续性检查失败: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  if (keyringContinuity.missingKeyIds.length > 0) {
    const missing = keyringContinuity.missingKeyIds.join(', ');
    if (String(process.env.WENFLOW_ALLOW_KEYRING_KEY_REMOVAL || '').trim() === '1') {
      logger.warn('[keyring] 当前 Keyring 缺少历史密钥，已按 WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1 放行（仅应在 secrets:migrate 完成且确认无旧密文后使用一次）', {
        missingKeyIds: keyringContinuity.missingKeyIds,
      });
    } else {
      console.error(`❌ SECRET_ENCRYPTION_KEYS 缺少历史密钥: ${missing}`);
      console.error('  数据库里用这些 Key 加密的 Secret（平台/用户 API Key、MCP 凭据）将无法解密；进程拒绝启动。');
      console.error('  修复：把旧 Key 重新加回 SECRET_ENCRYPTION_KEYS（格式 keyId:Base64，逗号分隔），再重启。');
      console.error('  若已完成 npm run secrets:migrate 且确认无旧密文：用 WENFLOW_ALLOW_KEYRING_KEY_REMOVAL=1 启动一次完成标记更新。');
      console.error(`  标记文件: ${keyringContinuity.markerPath}`);
      process.exit(1);
    }
  } else {
    warnUnusedKeyringRemovalOverride(keyringContinuity, process.env);
  }
  validateSafeHttpConfig();
  validateRuntimeDatabaseUrls(process.env.DATABASE_URL, process.env.SYSTEM_DATABASE_URL);
}
