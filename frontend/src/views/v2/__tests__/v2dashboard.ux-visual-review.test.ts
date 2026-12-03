/**
 * 学习台视觉走查回归（2026-10-08 用户侧走查 #53 / #54 / #56 / #73 / #74 / #75）
 *
 * #53 页脚上方「内容由 AI 生成…」12px 灰字原来又叠了 opacity:.75，--faint(#5f6f8c)
 *     被抬成有效色 rgb(133,145,168)，对页面底 #f7f8fa 只有 2.99:1（深色档 3.93:1），
 *     低于 AA 4.5:1。去掉透明度即回到 --faint 原色（浅色档 ≈4.77:1）。
 * #54 次入口 .link-muted 桌面档可点热区约 117×30，低于 36px；手机档靠 ≤1100 的
 *     min-height:40 兜底，两档标准不一。把 min-height:36 + inline-flex 提进基础样式。
 * #56 页头右侧曾是「连续记录 / 状态」两颗彩色胶囊，与整页灰白+主蓝配色相比反而抢眼；
 *     2026-11-29 定稿撤掉胶囊：连续天数并进周节奏汇总行，状态收成卡底浅灰文字链。
 * #73 .dash__grid-main 等高双列把路径卡拉到与左卡同高，中部留出 130–158px 空白；
 *     给 .path 加 align-self:start 按内容定高。
 * #74 「今日安排」独立卡曾把左右两栏撑得不等高，正文还自己写着「不用额外安排」；
 *     2026-11-29 并入行动卡一行复习提示，卡片整体删除。
 * #75 成就提示曾直出内部缩写 KTL；2026-10-23 掌握类成就改用知识点数后，直接展示服务端中文描述。
 *
 * 沿用仓库既有的「源码锁」写法：读 SFC 源码、花括号配平取规则、断言声明/文案。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../V2Dashboard.vue'), 'utf8');
// CSS/JS 注释里会引用旧值（如「原来叠了 opacity」），去掉后再断言，避免误命中
const css = source.replace(/\/\*[\s\S]*?\*\//g, '');
// 模板注释同理（#56 的说明里写了旧文案「点亮连续记录」）
const html = source.slice(0, source.indexOf('<script')).replace(/<!--[\s\S]*?-->/g, '');

/** 从 start 处起取花括号配平的声明块 */
function ruleAt(start: number): string {
  let depth = 0;
  for (let i = css.indexOf('{', start); i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  throw new Error('声明块不配平');
}

/** 取选择器后的声明块（花括号配平），不依赖换行符（工作区是 CRLF） */
function ruleAfter(selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `样式里没有 ${selector}`).toBeGreaterThan(-1);
  return ruleAt(start);
}

const decl = (rule: string, prop: string): string | null =>
  new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`).exec(rule)?.[1]?.trim() ?? null;

// 2026-12-03：正文字号统一走 calc(Npx * var(--mk-fs-scale))（字级档位倍率，基准档 = 1）。
// 这里取 N 作为「基准字号」比较——档位只会往上放大，不会掉到下限以下。
const px = (v: string | null): number => {
  const scaled = /calc\(\s*(-?[\d.]+)px\s*\*/.exec(v ?? '');
  return Number(scaled?.[1] ?? (v ?? '').replace('px', ''));
};

describe('学习台页脚 AI 免责声明对比度（走查 2026-10-08 #53）', () => {
  const aiNote = () => ruleAfter('.dash__ai-note :deep(.ai-note)');

  it('不再叠 opacity（否则 --faint 有效色对比度掉到 2.99:1，低于 AA 4.5:1）', () => {
    expect(decl(aiNote(), 'opacity'), 'AI 提示又叠了透明度，对比度会重新掉到 AA 以下').toBeNull();
    expect(decl(aiNote(), 'filter'), '不要用 filter 换个方式压淡同一行字').toBeNull();
  });

  it('字号维持 12px 门禁下限（不靠缩小字号换对比度）', () => {
    expect(px(decl(aiNote(), 'font-size'))).toBeGreaterThanOrEqual(12);
  });
});

describe('学习台次入口 .link-muted 触控热区（走查 2026-10-08 #54）', () => {
  it('基础样式就有 36px 下限，桌面档不再靠手机档兜底', () => {
    const base = ruleAfter('.link-muted {');
    expect(px(decl(base, 'min-height')), '桌面档又矮回 30px，触控打不中').toBeGreaterThanOrEqual(36);
    expect(decl(base, 'display')).toBe('inline-flex');
    expect(decl(base, 'align-items')).toBe('center');
  });

  it('手机档的 40px 覆盖仍存在（不因基础样式补齐而放宽）', () => {
    // 手机档的 .link-muted 覆盖写在最后一个 <style> 块的 ≤1100 媒体查询里
    const idx = css.lastIndexOf('.link-muted {');
    expect(idx).toBeGreaterThan(css.indexOf('.link-muted {'));
    expect(px(decl(ruleAt(idx), 'min-height')), '手机档 40px 被基础样式顶掉').toBeGreaterThanOrEqual(40);
  });
});

describe('学习台页头降噪（2026-11-29 定稿）', () => {
  it('页头不再挂状态/连续天数两颗彩色胶囊', () => {
    expect(html).not.toContain('class="streak"');
    expect(html).not.toContain('state-tag');
    expect(css, '.streak 药丸样式应整块退役').not.toContain('.streak {');
    expect(css, '.state-tag 药丸样式应整块退役').not.toContain('.state-tag {');
  });

  it('连续天数并进周节奏汇总行，状态收成卡底浅灰文字链接', () => {
    expect(html).toContain('连续 <b>{{ streakDays }}</b> 天');
    expect(html).toContain('class="week__state"');
    expect(px(decl(ruleAfter('.week__state {'), 'min-height')), '文字链触控高度不达标').toBe(36);
  });
});

describe('学习台双列对齐（2026-10-29 外部评审覆盖 #73）', () => {
  it('.path 与左卡等高，空白由 space-between 吸收', () => {
    const rule = ruleAfter('.path {');
    expect(decl(rule, 'align-self')).toBe('stretch');
    expect(decl(rule, 'justify-content')).toBe('space-between');
  });
});

describe('学习台到期/复习口径（2026-11-29 并入行动卡）', () => {
  it('复习只保留一行「本节开头含 N 个旧知识点复习」', () => {
    expect(source).toContain('本节开头含 ${planned} 个旧知识点复习');
    expect(html).toContain('class="action__review"');
  });

  it('独立「今日安排」卡与排队/额度文案退役', () => {
    expect(source).not.toContain('class="card agenda"');
    expect(source).not.toContain('按今日额度排队');
    expect(source).not.toContain('今日温故额度已用完');
  });
});

describe('学习台成就提示口径（走查 2026-10-08 #75）', () => {
  it('直接展示服务端中文描述，不再二次展开 KTL', () => {
    /* 2026-11-24：目标与进度拆成两个 span（320 下整句曾在「·」后断行），
       服务端中文描述仍然原样展示；2026-11-25：分隔点在换行后起行，标点撤掉，
       两段只靠 8px 间距分家。 */
    expect(source).toContain("goal: nearest.description || ''");
    expect(source).toContain('progress: `进度 ${prog}`');
    expect(source).toContain('week__note-progress');
    expect(source).not.toMatch(/progress: `·\s*进度/);
    expect(source).not.toContain("replace(/KTL/g");
  });
});

/**
 * 学习台新手态（2026-11-07 用户走查 图3/图4）
 *
 * 用户原话：「右卡『本周节奏』在 0 记录时，把 7 天日历藏起来换成了虚线空框……哪怕今天还没学，
 * 今天依然是 11月7日周六！把日历藏起来会让首页像没数据的毛坯房，还导致 PC 端左卡高、右卡矮，
 * 底边根本不齐」；「左上角 56×56 的灰色大方块独占 64px 高」「3 个示例用了虚线边框，像填空题
 * 不像按钮」。
 *
 * 四条修法逐条锁死：① 7 天打卡条常驻（今日 0 分钟显示「今天」）；② 图标盘 40px 与标题同行；
 * ③ 示例芯片实线细边 + 36px + ↗；④ 空态双栏两卡等高。
 */
describe('学习台新手态：日历常驻 / 图标同行 / 芯片实线 / 双栏等高（走查 2026-11-07）', () => {
  it('① 7 天打卡条常驻（不再被 hasAnyMinutes 换成虚线空框）', () => {
    expect(html, '.cal 又被 hasAnyMinutes 门槛挡住：0 分钟的新用户看不到日历').not.toMatch(/v-else-if="hasAnyMinutes"\s*\n?\s*class="cal"/);
    expect(html, '日历条不在模板里').toContain('class="cal"');
    expect(source, '虚线空态 .week__empty 应整块退役').not.toContain('week__empty');
    expect(html, '今日 0 分钟应给「今天」，否则又是一个没有任何提示的空格').toContain("d.isToday ? '今天' : '—'");
  });

  it('② 空态图标盘 40px，且与标题同行（不再独占一行）', () => {
    expect(html, '图标盘又独占一整行了').toContain('class="action__head"');
    const art = ruleAfter('.action__art {');
    expect(px(decl(art, 'width')), '图标盘没收到 40px').toBe(40);
    expect(px(decl(art, 'height'))).toBe(40);
    expect(decl(art, 'flex'), '不给 flex:none，标题长了会把图标压扁').toBe('none');
    /* 圆角必须落在阶梯内（规则 14 棘轮只认 4/6/8/12/16/999）：用户指令里的 10px 会当场记违规 */
    expect(decl(art, 'border-radius'), '图标盘圆角跑到阶梯外').not.toContain('10px');
  });

  it('③ 示例芯片实线细边 + 36px + 行尾 ↗（不再像填空题）', () => {
    const chip = ruleAfter('.example {');
    const border = decl(chip, 'border') ?? '';
    expect(border, '又是 dashed：虚线在 UI 语言里是「拖拽上传占位」不是「可点入口」').not.toContain('dashed');
    expect(border).toContain('solid');
    expect(px(decl(chip, 'height')), '芯片高度回到 32：lt36 预算恒为 0，会越阈').toBe(36);
    expect(decl(chip, 'border-radius')).toBe('var(--mk-radius-md)');
    expect(html, '芯片行尾没有 ↗').toContain('<ArrowUpRight');
  });

  it('④ PC 双栏两卡等高（空态与有数据同一规则）', () => {
    expect(html).toContain("'dash--empty': pageState === 'empty'");
    expect(css, '左卡没填满行高，行动卡底边仍早收').toContain('.dash__left { grid-column: 1; grid-row: 3; align-self: stretch; align-items: stretch; }');
    expect(css, '周节奏没拉伸，两卡底边对不齐').toContain('.week { grid-column: 2; grid-row: 3; align-self: stretch; align-content: space-between; }');
  });

  it('移动端今日格文字不被省略号切掉（列间距收到 3px）', () => {
    expect(css, '窄屏列间距没收，今日格文字会溢出成省略号').toContain('.cal__grid { column-gap: 3px; }');
  });
});

/**
 * 2026-11-29 用户走查最终版：页头收成「学习台」、删掉自成一张卡的今日安排与最近学习，
 * 顶层只留「今日行动 + 本周节奏」1 对 1 等高双栏；进行中路径最多 3 列。
 */
describe('学习台 2026-11-29 排版收口', () => {
  it('日期行只留日期，页头固定「学习台」', () => {
    expect(html).toContain('<span class="greet__date">{{ dateText }}</span>');
    expect(html).toContain('<h1 class="greet__headline">学习台</h1>');
    expect(source, 'greetSub / headline 分层应整块退役').not.toContain('greetSub');
    expect(source).not.toContain('greetHeadlineParts');
    expect(source).not.toContain('greet__headline-lead');
  });

  it('顶层只留行动 + 周节奏两张卡，今日安排/最近学习整块退役', () => {
    expect(html, '「今日安排」卡又回来了').not.toContain('class="card agenda"');
    expect(html, '「最近学习」卡又回来了').not.toContain('class="card recent"');
    expect(css, '右栏中间层应一并退役').not.toContain('.dash__right');
    expect(css).toContain('.dash__left { grid-column: 1; grid-row: 3; align-self: stretch; align-items: stretch; }');
    expect(html).toContain('class="action__review"');
  });

  it('进行中路径宽屏最多 3 列（2 条时各占一半），窄屏按 190px 自动减列', () => {
    const list = ruleAfter('.pathrail__list {');
    expect(decl(list, 'grid-template-columns')).toBe('repeat(var(--rail-cols, 3), minmax(0, 1fr))');
    expect(html, '列数没按条数取 1–3，2 条路径会空掉三分之一').toContain("String(Math.min(pathRail.length, 3))");
    const mobile = css.slice(css.indexOf('@media (max-width: 1023px)'));
    expect(mobile, '窄屏若仍固定 3 列，390 下每张卡只剩 110px').toContain('repeat(auto-fit, minmax(190px, 1fr))');
  });
});
