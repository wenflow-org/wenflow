/**
 * SIM 区域（B 端仿真评测/引擎编排）2027-01-01 修复回归。
 * 覆盖纯逻辑（故事池学校锚点解析、会话 ID 复制）+ 源码契约（视图写 URL、移动端 CSS 规则存在），
 * 防止后续重构把 14 条修复回退。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(join(here, rel), 'utf8');

vi.mock('@/utils/clipboard', () => ({ copyText: vi.fn(async () => true) }));
vi.mock('@/utils/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { storyAnchorFields } from '../cardStoryAnchor';
import { copySessionId } from '../sessionAuditCopy';
import { copyText } from '@/utils/clipboard';
import { toast } from '@/utils/toast';

describe('SIM-13 · 故事池学校锚点结构化', () => {
  it('对象形态（textbook/examScope/schoolPace）拆成可读键值，不再暴露原始 JSON', () => {
    const fields = storyAnchorFields({
      schoolAnchor: {
        textbook: '同济大学《工程数学·线性代数》第7版',
        examScope: '前四章（行列式、矩阵、向量组、线性方程组）及后续特征值衔接',
        schoolPace: '已讲完前四章，下周进入第五章特征值'
      }
    });
    expect(fields).toEqual([
      { label: '教材', value: '同济大学《工程数学·线性代数》第7版' },
      { label: '考试范围', value: '前四章（行列式、矩阵、向量组、线性方程组）及后续特征值衔接' },
      { label: '学校进度', value: '已讲完前四章，下周进入第五章特征值' }
    ]);
  });

  it('历史 JSON 字符串同样解析为键值；纯文本保留原文；空值返回空数组', () => {
    const fromJson = storyAnchorFields({ schoolAnchor: '{"textbook":"高数上","examScope":"前三章"}' });
    expect(fromJson).toEqual([
      { label: '教材', value: '高数上' },
      { label: '考试范围', value: '前三章' }
    ]);
    expect(storyAnchorFields({ schoolAnchor: '本校自编讲义' })).toEqual([{ label: '学校锚点', value: '本校自编讲义' }]);
    expect(storyAnchorFields({})).toEqual([]);
    expect(storyAnchorFields({ schoolAnchor: '   ' })).toEqual([]);
  });

  it('CardDetailPage 不再把 schoolAnchor 直接塞进 meta 胶囊，而是走结构化区块', () => {
    const src = read('../CardDetailPage.vue');
    expect(src).not.toContain('if (s.schoolAnchor) out.push({ text: s.schoolAnchor');
    expect(src).toContain('storyAnchorFields(s)');
    expect(src).toContain('cd-story__anchor');
  });
});

describe('SIM-14 · 会话 ID 复制', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('复制成功给出明确反馈', async () => {
    await copySessionId('c0a856c0-559d-4f43-8183-4f02ae045a93');
    expect(copyText).toHaveBeenCalledWith('c0a856c0-559d-4f43-8183-4f02ae045a93');
    expect(toast.success).toHaveBeenCalled();
  });

  it('剪贴板不可用时明确报错，不静默失败', async () => {
    vi.mocked(copyText).mockResolvedValueOnce(false);
    await copySessionId('abc');
    expect(toast.error).toHaveBeenCalled();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('SessionAudit 列表展示完整 ID 并带复制入口（不嵌套按钮）', () => {
    const src = read('../SessionAudit.vue');
    expect(src).toContain('{{ s.id }}');
    expect(src).not.toContain('shortId(s.id)');
    expect(src).toContain('sa-recent__copy');
    expect(src).toContain('copySessionId(s.id)');
  });
});

describe('SIM-07 · 学习者卡库视图状态写入 URL', () => {
  it('视图读写 cardView query，切表格用 replace 不压历史', () => {
    const src = read('../VirtualLearnerCards.vue');
    expect(src).toContain("query?.cardView === 'table'");
    expect(src).toContain('q.cardView = ');
    expect(src).toContain('router.replace');
    expect(src).toContain('watch(() => router.currentRoute?.value?.query?.cardView');
  });
});

describe('SIM-06 · 会话评审确认态保留列表并可显式返回', () => {
  it('确认态不再把最近会话列表 v-else-if 掉，并提供「返回列表」', () => {
    const src = read('../SessionAudit.vue');
    expect(src).toContain('v-else-if="!hasReport && !generating" class="mk-card sa-recent"');
    expect(src).not.toContain('v-else-if="!hasReport && !generating && !pendingAudit"');
    expect(src).toContain('@click="backToRecent">返回列表</button>');
  });
});

describe('SIM-03 · 管线画布横向滚动提示', () => {
  it('OrchCanvasNav 初始滚到最左并只在真实溢出时提示', () => {
    const src = read('../orchestrator/OrchCanvasNav.vue');
    expect(src).toContain('el.scrollLeft = 0');
    expect(src).toContain('el.scrollWidth > el.clientWidth + 4');
    expect(src).toContain('左右滑动查看完整管线');
  });
  it('Orchestrator 挂载提示条并把画布交给它', () => {
    const src = read('../Orchestrator.vue');
    expect(src).toContain('<OrchCanvasNav :canvas-el="canvasRef"');
    expect(src).toContain('ref="canvasRef" class="orch-canvas"');
  });
});

describe('SIM-01/02/04/05/08/09/10/11/12 · 移动端与大屏样式契约', () => {
  const css = read('../sim-responsive.css');

  it('Skills 移动端卡片化且重置 64px 行高，默认收筛选、KPI 单行横滑', () => {
    expect(css).toContain('.mk-page.skills-host .sk-catalog thead { display: none; }');
    expect(css).toContain('height: auto;');
    expect(css).toContain('.mk-page.skills-host .mk-kpi-grid {');
    expect(css).toContain('.mk-page.skills-host .mk-filter--open { display: flex; }');
  });

  it('学习者卡表格视图移动端改为紧凑列表，卡片墙角标独占一行', () => {
    expect(css).toContain('.mk-page.vlc-page .vlc-table thead { display: none; }');
    // 2027-01-02：状态徽章组（故事生成中/失败 + 已派生）一起移到标题上方，
    // 不再只提「已派生」而把「故事生成中…」留在标题下面悬着。
    expect(css).toContain('.mk-page.vlc-page .vlc-card__status { order: -1; flex: 0 0 100%; }');
    expect(css).not.toContain('.mk-page.vlc-page .vlc-derived-soft { order: -1; flex: 0 0 100%; }');
    expect(css).toContain('.mk-page.vlc-page .vlc-filter-body { display: none; }');
  });

  it('虚拟学习者列配置浮层铺满卡头、列表三列收进 390', () => {
    expect(css).toContain('.mk-page.vl-host .vl-card .mk-cols__menu {');
    expect(css).toContain('left: 12px;');
    expect(css).toContain('.mk-page.vl-host .vl-table .vl-c-running { width: 70px; }');
  });

  it('会话批量条左右等距且 390 单行收口', () => {
    expect(css).toContain('.mk-page.sa > .mk-batchbar {');
    expect(css).toContain('left: 12px;');
    expect(css).toContain('gap: 6px;');
  });

  it('2560 大屏卡片墙升 5 列；一级页不再各自限宽（2027-01-02 用户反馈）', () => {
    expect(css).toContain('@media (min-width: 2000px)');
    expect(css).toContain('.mk-page.vlc-page .vlc-wall { grid-template-columns: repeat(5, minmax(0, 1fr)); }');
    /* 根因：SIM-08 曾给 skills/vl/vlc/sa/orch 五个一级页各自 max-width（1520~2000）并居中；
       2851 宽下主内容区 2615，学习者卡库只有 1960，而总览/用户/会话/设置是 2615 通栏。
       锁死：不许再按一级页写 max-width 或 margin-inline:auto，统一走 .mk-page 通栏。 */
    expect(css, '一级页各自限宽会让同一后台出现多个版心款式').not.toMatch(/max-width:\s*(1520|1720|1960|2000)px/);
    expect(css).not.toContain('margin-inline: auto;');
  });

  it('人设表改 flex 换行、故事锚点键值允许换行', () => {
    expect(css).toContain('.mk-page.cd .cd-basic {');
    expect(css).toContain('flex-wrap: wrap;');
    expect(css).toContain('.mk-page.cd .cd-story__anchor-v { color: var(--mk-ink); overflow-wrap: anywhere; }');
  });

  it('VirtualLearners 窄屏强制收起列在列菜单如实置灰', () => {
    const src = read('../VirtualLearners.vue');
    expect(src).toContain('VL_NARROW_UNAVAILABLE');
    expect(src).toContain(':unavailable="isNarrow ? VL_NARROW_UNAVAILABLE : []"');
  });
});
