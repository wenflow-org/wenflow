/**
 * 课堂页视觉复核回归守卫（2026-12-05 第三批）。
 *
 * 这批三条问题都是「静态读代码看不出来、真在几个具体宽度下打开页面才暴露」的，
 * 而且互相掩盖：输入区被推出视口时，伴学球看起来像压在发送键上；等输入区回到
 * 视口内，才看见真正被压住的是最后一条消息的复制键。所以三条要一起锁。
 *
 *  ① ≤900 档的 `.learn` 锁高只读 --vvh，没扣 --wf-anb-h（≥1024 基档是扣了的）。
 *     公告条一出现（41px），整页比视口高 41px，整条输入区滚到屏幕外。
 *  ② 641–1100 档伴学球沿用桌面档 bottom:22px，正好扣在通栏输入区的发送键上
 *     （641/700/768/820 命中测试实测返回 peerfab）。≤640 早就抬到 104px，这一档漏了。
 *  ③ `.tutor__scroll` 的 78px 底部留白与 ≤900 档的 `padding: 14px …` 同权重，
 *     后者文件位置更靠后，整条覆盖 —— 78px 预留从来没生效，复制键一直压在球下面。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'vue/compiler-sfc';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const page = read('../V2LearningPage.vue');
const { descriptor, errors } = parse(page);
const css = descriptor.styles.map((s) => s.content).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');

/** 取一个 @media 块的整段内容（按大括号配平）。 */
function mediaBlock(query: string, fromIndex = 0): string {
  const at = css.indexOf(query, fromIndex);
  expect(at, `没找到 @media ${query}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = css.indexOf('{', at); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(at, i + 1);
    }
  }
  throw new Error(`@media ${query} 不配平`);
}

/** 有些断点在文件里出现多次（每次追加一批规则），要连起来看才准。 */
function allMediaBlocks(query: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const at = css.indexOf(query, from);
    if (at < 0) return out;
    const block = mediaBlock(query, at);
    out.push(block);
    from = at + block.length;
  }
}

describe('课堂页视觉复核（2026-12-05 第三批）', () => {
  it('模板与样式可解析', () => {
    expect(errors).toEqual([]);
  });

  it('≤900 档锁 ─ 视口高度时要扣掉公告条高度（否则输入区被推出屏幕）', () => {
    /* 2026-12-13 起 ≤900 有两个块（靠前的只抬回到底部浮标），锁高规则在后面的块里；
       逐个块找 .learn，而不是假定第一个块就带着它。 */
    const blocks = allMediaBlocks('@media (max-width: 900px)');
    const learnRule = blocks
      .map((block) => /\.learn \{([^}]*)\}/.exec(block))
      .find((hit) => hit !== null);
    expect(learnRule, '≤900 档没有 .learn 锁高规则').toBeTruthy();
    const body = learnRule![1].replace(/\s+/g, ' ');
    expect(body, '≤900 档的 .learn 只减了 --vvh，没扣 --wf-anb-h：公告条一出现整页就超高').toContain(
      'var(--vvh, 100dvh) - var(--wf-anb-h, 0px)',
    );
  });

  it('641–1100 档伴学球要抬离通栏输入区（否则扣在发送键上）', () => {
    const block = mediaBlock('@media (min-width: 641px) and (max-width: 1100px)');
    const fab = /\.peerfab \{([^}]*)\}/.exec(block);
    expect(fab, '641–1100 档没有给 .peerfab 定 bottom：会沿用桌面 22px 扣在发送键上').toBeTruthy();
    const bottom = /bottom:\s*([^;]+)/.exec(fab![1]);
    expect(bottom, '.peerfab 没有 bottom').toBeTruthy();
    const px = Number(/calc\((\d+)px/.exec(bottom![1])?.[1] ?? 0);
    expect(px, `伴学球 bottom 只有 ${px}px，够不到输入区之上（输入盒约 97px 高）`).toBeGreaterThanOrEqual(100);
  });

  it('底部留白 78px 必须落在真正生效的那条 .tutor__scroll 上（同权重后者胜）', () => {
    /* ≤900 档在文件里出现多次（每次追加一批规则），最后一条写 padding 简写的会整条
       覆盖前面的 padding-bottom。这里把「所有写了 padding 简写的 .tutor__scroll 规则」
       都收集起来，最后一条必须仍然带 78px 底部留白。 */
    const blocks = allMediaBlocks('@media (max-width: 900px)');
    expect(blocks.length, '没找到 ≤900 档').toBeGreaterThan(0);
    const shorthands: string[] = [];
    for (const block of blocks) {
      for (const m of block.matchAll(/\.tutor__scroll \{([^}]*)\}/g)) {
        const shorthand = /padding:\s*([^;]+)/.exec(m[1]);
        if (shorthand) shorthands.push(shorthand[1].replace(/\s+/g, ' ').trim());
      }
    }
    expect(shorthands.length, '≤900 档里没有 .tutor__scroll 的 padding 简写').toBeGreaterThan(0);
    const last = shorthands[shorthands.length - 1];
    expect(
      last,
      `≤900 档最后一条 padding 简写是「${last}」，把 78px 底部留白抹掉了：最后一条消息会被伴学球压住`,
    ).toMatch(/78px/);
  });
});
