/**
 * 前端渲染层审计（单入口，只读）：admin 桌面 / v4 设计体系 / 移动密度 / 学习端对齐。
 *
 * 四个视角都是**打开真实页面读渲染结果**（playwright + getComputedStyle），不是源码扫描：
 * - `--mode=admin`：Admin 桌面端全量巡检（槽位字号档、行高、paddin/radius 混档、横向溢出、
 *   裁切文本、可点尺寸、仅 hover 交互、跨宽度档单调性）；
 * - `--mode=v4-ui`：v4 硬规则逐条判（圆角阶梯 / 阴影 / 材质 / 禁止渐变主按钮 / 悬停不位移 /
 *   文本三档 / 行高 / 对比度 / 溢出）；
 * - `--mode=mobile-density`：移动端字号绝对值 / 控件热区 / 溢出；
 * - `--mode=learner-align`：学习端对齐（同一行内的字号与热区是否同档）。
 *
 * 纪律：只做导航与 DOM/样式采集，不点任何会写数据的按钮。产出到 `scripts/*-results/`
 * 与 `.ui-audit/`（均 gitignore），不进库。
 *
 * 每个模式都接受它原本的 argv（`--only` / `--viewport` / `--theme` / `--side` 等），本入口
 * 只负责剥掉 `--mode=…` 再转发，判断与输出格式与拆分前完全一致。
 *
 * 用法：
 *   node scripts/ui-audit.mjs --mode=admin [--only overview,audit-logs] [--no-shots]
 *   node scripts/ui-audit.mjs --mode=v4-ui [--theme dark] [--side admin|user] [--only ...]
 *   node scripts/ui-audit.mjs --mode=mobile-density [--viewport 390] [--routes /dashboard] [--with-learn] [--verbose]
 *   node scripts/ui-audit.mjs --mode=learner-align [--viewport 390] [--with-learn] [--with-goal] [--interactive-only]
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODES = {
  admin: 'ui-audit/admin.mjs',
  'v4-ui': 'ui-audit/v4-ui.mjs',
  'mobile-density': 'ui-audit/mobile-density.mjs',
  'learner-align': 'ui-audit/learner-align.mjs',
};

const argv = process.argv.slice(2);
const modeArg = argv.find((item) => item.startsWith('--mode='))?.slice('--mode='.length);
const rest = argv.filter((item) => !item.startsWith('--mode='));

if (!modeArg || !Object.hasOwn(MODES, modeArg)) {
  console.error(`用法：node scripts/ui-audit.mjs --mode=${Object.keys(MODES).join('|')} [脚本原参数…]`);
  console.error('  admin           Admin 桌面端全量巡检');
  console.error('  v4-ui           v4 设计体系渲染层检查');
  console.error('  mobile-density  移动端字号/热区/溢出');
  console.error('  learner-align   学习端对齐');
  process.exit(1);
}

// 子进程与拆分前完全同 argv：只是把实现文件搬进了 scripts/ui-audit/。
const child = spawn(process.execPath, [join(HERE, MODES[modeArg]), ...rest], { stdio: 'inherit' });
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});