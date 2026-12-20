/**
 * 知识图谱常显标签避让护栏（2026-10-08 用户侧视觉检查 #24 / 2026-11-29 高清实拍）。
 *
 * 病根：ECharts 的 `labelLayout.hideOverlap` 只比较**标签↔标签**，看不到节点圆/方块。
 * 密集图里某个节点的两行标签会落在相邻节点的符号上，判定为「值得常显」的枢纽标签
 * 因此互相压字（手机浅色档实测：把标签区放大 3 倍能看到「定唯」压在另一个节点方块上）。
 *
 * 2026-11-29：旧修法是铺一层与画布同色的**不透明底衬**，高清实拍发现它会把相邻节点
 * 「切掉一大块」（10 个节点里 4 个被削平/只剩底边）。现改为同色的**文字描边**
 * （textBorder）：只避让字形边缘，不再产生整块矩形遮罩。
 *
 * 本文件锁三件事，任一条挂了就意味着「标签又压在节点上 / 又切节点」会复发：
 *  1) label 上有 textBorderWidth，且没有 backgroundColor；
 *  2) 描边色来自 token，不是写死的颜色字面量；
 *  3) 描边有 ≥2px 的厚度。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../MkGraph.vue'), 'utf8');

/** 花括号配平：从 `open` 的 `{` 取到配平的 `}` */
function balanced(open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error('花括号没有配平');
}

/** 包住某个「唯一声明」的那个 `{...}` 块（往前找到最近的 `{` 再配平） */
function blockContaining(needle: string): string {
  const at = source.indexOf(needle);
  expect(at, `源码里找不到 ${needle}`).toBeGreaterThanOrEqual(0);
  return balanced(source.lastIndexOf('{', at));
}

/** 函数体：从 needle 之后的第一个 `{` 配平 */
function fnBody(needle: string): string {
  const at = source.indexOf(needle);
  expect(at, `源码里找不到 ${needle}`).toBeGreaterThanOrEqual(0);
  return balanced(source.indexOf('{', at));
}

/** 系列级 label 规则：`label:` 在源码里出现三次（graphRoam 回填 show、系列 label、
 *  data.map 里逐节点的 `label: { show }`）。用系列 label 独有的 `textBorderColor`
 *  反查它所在的 `{...}`，避开另外两处。 */
function seriesLabelBlock(): string {
  return blockContaining('textBorderColor');
}

describe('知识图谱：常显标签的避让方式（hideOverlap 管不到节点符号）', () => {
  it('label 用同色不透明底衬 + 文字描边挡住穿字虚线（P2 2026-12-20）', () => {
    const label = seriesLabelBlock();
    expect(label, 'label 上没有 textBorder：字会直接压在连线/节点上').toMatch(
      /textBorderWidth\s*:/
    );
    // 2026-12-20 P2：ECharts 6.1 把连线画在标签之上，只有 textBorder 遮不住字缝里的虚线，
    // 恢复与画布同色的不透明底衬（padding 收窄到 2/4px）；连线层序同时由 lowerLinkLayer 下压。
    expect(label, 'label 缺少不透明 backgroundColor：虚线仍会从字缝里穿过').toMatch(
      /backgroundColor\s*:\s*labelSurface\(dark\)/
    );
  });

  it('描边色取自 --mk-surface token，不是写死的色值', () => {
    const fn = fnBody('function labelSurface');
    expect(fn, '描边色没有读 --mk-surface，主题切换后会与画布不同色').toMatch(
      /--mk-surface/
    );
    // token 取值行（非兜底行）不得是颜色字面量
    const tokenLine = fn.split('\n').find((l) => l.includes('--mk-surface'))
    expect(tokenLine, '读不到取 token 的那一行').toBeTruthy()
    expect(tokenLine!, '描边色应当来自 token，不是色值字面量').not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/)
  })

  it('描边有厚度（≥2px，只描字形边缘、不吃节点）', () => {
    const label = seriesLabelBlock();
    const m = /textBorderWidth\s*:\s*(\d+)/.exec(label);
    expect(Number(m?.[1] ?? 0), '描边太细会被连线穿过字心').toBeGreaterThanOrEqual(2);
  });
});
