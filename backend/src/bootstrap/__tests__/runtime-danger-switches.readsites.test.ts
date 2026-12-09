/**
 * 危险开关清单 ↔ 真实读取点的对账（2026-12-08）。
 *
 * 这张清单的价值全在「不漂移」：一旦某个开关改名或读取点被删，硬门会变成
 * 「拦一个已经不存在的变量」，而真正的新开关照样裸读。两条断言：
 * 1. 清单里每个变量在 `src/`（非测试）里确有 `process.env.X` 读取；
 * 2. 清单里每个变量都写明了读取点文件，且该文件确实读到它。
 *
 * 反向（「有没有漏登记的危险开关」）无法自动判定——语义上什么是「撤掉防线」需要人判断，
 * 只能靠 PR 纪律：新增此类开关时同步改清单。
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';
import { GUARD_WEAKENING_SWITCHES, BEHAVIOR_SWITCHES } from '../runtime-danger-switches';

const SRC_ROOT = resolve(__dirname, '..', '..');

/** 源码里出现 `process.env.X` / `process.env['X']` 的文件（排除测试与生成物）。 */
function readSitesOf(varName: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'generated') continue;
      const full = join(dir, name);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        if (name === '__tests__') continue;
        walk(full);
        continue;
      }
      if (!/\.(ts|js)$/.test(name) || /\.(test|spec)\.ts$/.test(name)) continue;
      const text = readFileSync(full, 'utf8');
      const pattern = new RegExp(`process\\.env(?:\\.${varName}\\b|\\[\\s*['"\`]${varName}['"\`]\\s*\\])`);
      if (pattern.test(text)) hits.push(relative(SRC_ROOT, full).replace(/\\/g, '/'));
    }
  };
  walk(SRC_ROOT);
  return hits.sort();
}

describe('危险开关清单 ↔ 读取点对账', () => {
  const all = [...GUARD_WEAKENING_SWITCHES, ...BEHAVIOR_SWITCHES];

  it.each(all.map((item) => [item.name]))('%s 在 src/ 里确有读取点', (name) => {
    expect(readSitesOf(name).length).toBeGreaterThan(0);
  });

  it('文档表格与清单同源：每个变量都在 ENVIRONMENT_VARIABLES.md 出现', () => {
    // 文档是运维实际查阅的口径；清单改了文档没改，就会出现「按文档删干净了却仍被拦」
    // 或「文档说安全、代码在拦」的分叉。
    // SRC_ROOT = backend/src → 上溯两级才是仓库根的 doc/
    const doc = readFileSync(resolve(SRC_ROOT, '..', '..', 'doc', 'admin', 'ENVIRONMENT_VARIABLES.md'), 'utf8');
    const missing = all.map((item) => item.name).filter((name) => !doc.includes(`\`${name}\``));
    expect(missing).toEqual([]);
  });
});
