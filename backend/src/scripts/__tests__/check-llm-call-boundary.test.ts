import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { findDirectGatewayCallViolations } from '../check-llm-call-boundary';

describe('LLM 调用边界', () => {
  // 全源码树扫描是 I/O 重操作：全量并行跑时单次可达 11s+，超过 jest 默认 10s
  // （单跑 650ms）——显式给 120s，防满载抖动假红（2026-12-01 全量并行实测 79s）。
  it('生产业务代码不绕过 callPrompt 直接调用 APIGateway', async () => {
    await expect(findDirectGatewayCallViolations()).resolves.toEqual([]);
  }, 120_000);

  it('报告未授权的直接 Gateway 调用位置', async () => {
    const fixtureDir = path.join(os.tmpdir(), '.tmp-llm-call-boundary-test');
    await fs.mkdir(fixtureDir, { recursive: true });
    const fixturePath = path.join(fixtureDir, 'caller.ts');
    try {
      await fs.writeFile(fixturePath, 'const output = await gateway.execute({});\n', 'utf-8');
      await expect(findDirectGatewayCallViolations(fixtureDir)).resolves.toEqual([
        expect.objectContaining({ filePath: 'caller.ts', line: 1 }),
      ]);
    } finally {
      await fs.rm(fixtureDir, { recursive: true, force: true });
    }
  });

  // 2026-11-07 回归：守卫正则原为 `\bgateway\.execute\s*\(`，抓不到 `getAPIGateway().execute(`
  // ——于是「直连被禁止」这条规则被违反时守卫仍是绿的。这条自测钉住两种接收者形态都抓得到。
  it('报告 getAPIGateway().execute( 形态（守卫漏匹配回归）', async () => {
    const fixtureDir = path.join(os.tmpdir(), '.tmp-llm-call-boundary-test-getapigateway');
    await fs.mkdir(fixtureDir, { recursive: true });
    const fixturePath = path.join(fixtureDir, 'caller.ts');
    try {
      await fs.writeFile(fixturePath, 'const output = await getAPIGateway().execute({});\n', 'utf-8');
      await expect(findDirectGatewayCallViolations(fixtureDir)).resolves.toEqual([
        expect.objectContaining({ filePath: 'caller.ts', line: 1 }),
      ]);
    } finally {
      await fs.rm(fixtureDir, { recursive: true, force: true });
    }
  });
});
