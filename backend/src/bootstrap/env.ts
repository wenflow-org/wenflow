/**
 * 进程环境装配（架构审计 §5 行动 #3：index.ts 拆分）
 *
 * 职责：加载 .env、强制安全配置检查（JWT_SECRET 强校验）、
 * 密钥加密 / 安全 HTTP / 运行时数据库路径校验。
 * 必须在任何业务初始化之前执行；校验失败直接终止进程（fail-fast）。
 */
import dotenv from 'dotenv';
import { logger } from '../utils/logger';
import { validateSecretEncryptionConfig } from '../utils/secret-crypto';
import { validateSafeHttpConfig } from '../utils/safe-http';
import { validateRuntimeDatabaseUrls } from '../utils/runtime-paths';
import { assertDangerSwitchesSafe } from './runtime-danger-switches';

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
  validateSafeHttpConfig();
  validateRuntimeDatabaseUrls(process.env.DATABASE_URL, process.env.SYSTEM_DATABASE_URL);
}
