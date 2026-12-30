// 运维 CLI 入口：实现已迁 services/prompt-manifest/（审计 #8：scripts 只留纯运维 CLI，运行时依赖归位 service）
// --readonly 必须在加载 service/config 之前设置只读开关，避免 DB 客户端初始化时执行 PRAGMA 改写 SQLite 文件头。
const readonly = process.argv.includes('--readonly');
if (readonly) process.env.WENFLOW_DB_READONLY = '1';

async function run(): Promise<void> {
  const { main } = await import('../services/prompt-manifest/check-prompt-runtime-contract-metadata-parity');
  const { default: systemPrisma } = await import('../config/system-database');
  try {
    await main();
  } finally {
    await systemPrisma.$disconnect();
  }
}

run().catch((error) => {
  console.log(JSON.stringify({
    hasErrors: true,
    error: error instanceof Error ? error.message : String(error),
  }, null, 2));
  process.exitCode = 1;
});

export {};
