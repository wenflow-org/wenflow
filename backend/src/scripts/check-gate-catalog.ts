/**
 * gates:catalog:check —— 门控目录 ↔ 遥测发射点的静态门禁（纯静态、零 DB）。
 *
 * 背景见 services/gates/gate-catalog-guard.ts。一句话：`GATE_CATALOG` 是健康面的唯一数据源，
 * 但此前没有任何断言能拦住「目录里登记的门根本没人发射」或「代码在发射的门目录里没有」——
 * 这两类错位都会让健康面显示出一片虚假的 idle。
 *
 * 本门禁扫源码里的字面量 `gate: '<id>'`（只扫非测试、非 generated），与目录对账：
 *   ① 目录 id 不得重复；
 *   ② 每个 decision-gate 必须有发射点（code-gate 豁免，确定性路径可以不记遥测）；
 *   ③ 每个发射点必须已登记在目录里。
 *
 * 用法：npm run gates:catalog:check（挂入 check:quality）
 */
import fs from 'fs';
import path from 'path';
import { GATE_CATALOG } from '../services/gates/gate-catalog';
import {
  collectGateCatalogGaps,
  formatGateCatalogReport,
  type GateEmitter,
} from '../services/gates/gate-catalog-guard';

const TAG = '[gates:catalog]';
const SRC_DIR = path.resolve(__dirname, '..');

/** 只认字面量 gate id：动态拼接的 id 无法静态对账，扫不到就由「发射点未登记」兜住漏网者。 */
const GATE_ID_PATTERN = /gate:\s*'([A-Za-z0-9_-]+)'/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      // generated/ 是 Prisma 产物；__tests__ 里的示例 gate 不是生产发射点
      if (entry.name === 'node_modules' || entry.name === 'generated' || entry.name === '__tests__') continue;
      walk(full, out);
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

function collectEmitters(): GateEmitter[] {
  const emitters: GateEmitter[] = [];
  for (const file of walk(SRC_DIR)) {
    const source = fs.readFileSync(file, 'utf8');
    GATE_ID_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = GATE_ID_PATTERN.exec(source)) !== null) {
      emitters.push({
        gateId: match[1],
        file: path.relative(SRC_DIR, file).split(path.sep).join('/'),
      });
    }
  }
  return emitters;
}

function main(): void {
  const report = collectGateCatalogGaps(GATE_CATALOG, collectEmitters());
  const total = report.violations.length;

  for (const line of formatGateCatalogReport(report).split('\n')) {
    if (total > 0) console.error(`${TAG} ${line}`);
    else console.log(`${TAG} ${line}`);
  }

  if (total > 0) {
    console.error(
      `${TAG} FAIL：${total} 处错位`
      + `（无发射点 ${report.byKind['decision-gate-without-emitter']}、`
      + `未登记 ${report.byKind['emitted-not-in-catalog']}、`
      + `重复 ${report.byKind['catalog-id-duplicate']}）`,
    );
    process.exitCode = 1;
    return;
  }

  console.log(`${TAG} OK：目录 ${report.catalogSize} 条与 ${report.emittedSize} 个发射点一致`);
}

if (require.main === module) {
  main();
}
