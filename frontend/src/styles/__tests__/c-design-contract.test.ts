/**
 * B/C 共享设计语法契约守卫（2026-12-16 首批，doc/guides/DESIGN_SYSTEM_CONTRACT.md）。
 *
 * 现有两路域级契约（design-account-controls / design-learning-controls）锁具体页面；
 * 本文件锁“跨页共享”的四条硬规则：
 *   1) 圆角阶梯与控件档 8px / 徽章 4px / 分段器 12+8 的落点；
 *   2) C 端复选框只用 MkCheckbox（保留原生 input），页内导航用 MkSubTabs；全前端无裸 <select>；
 *   3) C 端文案红线：无 Lv./XP、无五个旧称号、无 🔥；
 *   4) 成就页卡片平面（1px 边框、0 阴影）。
 *
 * 说明：这是静态源码守卫（与其余设计测试同风格），渲染层由域级测试与 UI 走查承担；
 * CSS 拆分、--mk-* 退场、管理端表格 checkbox 迁移不在首批，未在此断言。
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cssPx } from '../../test-utils/cssPx';
import { readCssBundle } from '../../test-utils/cssBundle';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '../..');
const REPO = resolve(SRC, '../..');
const read = (rel: string) => {
  const abs = resolve(SRC, rel);
  // 2026-12-16 拆包后：三份大 CSS 的入口只有 @import，源码断言必须读展开后的整表
  if (rel.endsWith('.css')) return readCssBundle(abs);
  const source = readFileSync(abs, 'utf8');
  if (!rel.endsWith('.vue')) return source;
  // SFC 样式拆到外部文件（<style scoped src>）时，源码断言按原样展开
  return source.replace(/<style([^>]*?)\ssrc="([^"]+)"([^>]*)><\/style>/g, (_m, pre, src, post) => {
    const css = readCssBundle(resolve(dirname(abs), src));
    return `<style${pre}${post}>${css}</style>`;
  });
};

/** 剥注释（HTML 注释 / 块注释 / 行注释），避免把“说明里写的旧值”当违规。 */
function stripComments(source: string): string {
  return source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\/])\/\/[^\n\r]*/g, '$1')
    .replace(/^\s*\*.*$/gm, '');
}

/** 取一个选择器自己的声明块（行首精确匹配）。
 *  selector 可能同时出现在“共享列表规则”和“独立规则”里（如 .btn-primary--lg 先出现在
 *  高度共享块），传 mustDeclare 时跳过不含该声明的候选，继续找真正声明它的规则。 */
function ruleBody(source: string, selector: string, mustDeclare?: string): string {
  const css = stripComments(source);
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(?:^|\\n)[ \\t]*' + escaped + '\\s*\\{', 'gm');
  let match: RegExpExecArray | null;
  while ((match = re.exec(css))) {
    const open = css.indexOf('{', match.index);
    let depth = 0;
    for (let i = open; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          const body = css.slice(open + 1, i);
          if (!mustDeclare || decl(body, mustDeclare) !== null) return body;
          break;
        }
      }
    }
  }
  throw new Error('找不到规则 ' + selector + (mustDeclare ? '（含 ' + mustDeclare + '）' : ''));
}

function decl(rule: string, prop: string): string | null {
  for (const chunk of rule.split(';')) {
    const at = chunk.indexOf(':');
    if (at < 0) continue;
    if (chunk.slice(0, at).trim() === prop) return chunk.slice(at + 1).trim();
  }
  return null;
}

function radius(rel: string, selector: string): number | null {
  return cssPx(decl(ruleBody(read(rel), selector, 'border-radius'), 'border-radius'));
}

function walkCss(rel: string): string {
  const start = resolve(SRC, rel);
  const out: string[] = [];
  const visit = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        visit(full);
      } else if (/\.(vue|ts)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
        out.push(full);
      }
    }
  };
  visit(start);
  return out.map((f) => readFileSync(f, 'utf8')).join('\n');
}

describe('契约 1：圆角阶梯与 C 端控件落点', () => {
  it('tokens.css 是唯一真源：6 档圆角 4/6/8/12/16/999', () => {
    const tokens = read('styles/tokens.css');
    expect(tokens).toMatch(/--wf-radius-xs:\s*4px;/);
    expect(tokens).toMatch(/--wf-radius-sm:\s*6px;/);
    expect(tokens).toMatch(/--wf-radius-md:\s*8px;/);
    expect(tokens).toMatch(/--wf-radius-lg:\s*12px;/);
    expect(tokens).toMatch(/--wf-radius-xl:\s*16px;/);
    expect(tokens).toMatch(/--wf-radius-pill:\s*999px;/);
  });

  it('账户 / 认证 / 营销控件：按钮与输入 8px，徽章 4px，分段器外轨 12/项 8', () => {
    expect(radius('components/user/uc.css', '.uc-btn')).toBe(8);
    expect(radius('components/user/uc.css', '.uc-btn--sm')).toBe(8);
    expect(radius('components/user/uc.css', '.uc-field__input')).toBe(8);
    expect(radius('components/user/uc.css', '.uc-badge')).toBe(4);
    expect(radius('components/user/CapabilityShell.vue', '.uc__seg')).toBe(12);
    expect(radius('components/user/CapabilityShell.vue', '.uc__seg__btn')).toBe(8);
    expect(radius('views/learner/V2Login.vue', '.field__input')).toBe(8);
    expect(radius('views/learner/V2Register.vue', '.field__input')).toBe(8);
    expect(radius('views/learner/V2ResetPassword.vue', '.field__input')).toBe(8);
    expect(radius('views/learner/v2.css', ':is(.v2-page, .v2-portal) .btn-primary--block')).toBe(8);
    expect(radius('views/learner/v2.css', ':is(.v2-page, .v2-portal) .btn-primary--lg')).toBe(8);
    expect(radius('views/HomeNext.vue', '.hn-btn')).toBe(8);
    expect(radius('views/HomeNext.vue', '.hn-stage__go')).toBe(8);
    expect(radius('views/learner/V2Onboarding.vue', '.ob__cta')).toBe(8);
    expect(radius('components/MarketingNav.vue', '.mknav__btn')).toBe(8);
    expect(radius('components/MarketingNav.vue', '.mknav__link')).toBe(8);
    expect(radius('components/MarketingNav.vue', '.mknav__links')).toBe(12);
  });

  it('学习页 / 目标对话 / 资料库 / 路径 / 课后控件的按钮 8px，学习页分段器 12+8', () => {
    expect(radius('views/learner/learning/V2LearningPage.css', '.learn .kp__views')).toBe(12);
    expect(radius('views/learner/learning/V2LearningPage.css', '.learn .kp__view')).toBe(8);
    for (const sel of [
      '.learn .kp-btn',
      '.learn .gate__go',
      '.learn .tutor__resume-go',
      '.learn .tutor__jump-bottom',
      '.learn .composer__send',
      '.learn .peerdock__send',
    ]) {
      expect(radius('views/learner/learning/V2LearningPage.css', sel), sel).toBe(8);
    }
    expect(radius('views/learner/V2Library.vue', '.library__upload')).toBe(8);
    expect(radius('views/learner/V2Library.vue', '.library__search')).toBe(8);
    expect(radius('views/learner/V2LearningState.vue', '.seg__item')).toBe(8);
    expect(radius('views/learner/goal-conversation/goal-conversation.css', '.goal .scene-card')).toBe(8);
    expect(radius('views/learner/goal-conversation/goal-conversation.css', '.goal .chat__jump')).toBe(8);
    expect(radius('views/learner/V2LearningPaths.vue', '.filter')).toBe(8);
    expect(radius('views/learner/V2LearningPaths.vue', '.paths__filter-opt')).toBe(8);
    expect(radius('views/learner/learning/GapsDrawer.vue', '.gaps-drawer__btn')).toBe(8);
    expect(radius('components/learning/SessionFeedbackPanel.vue', '.feedback-btn')).toBe(8);
    expect(radius('components/CompletionCard.vue', '.completion-btn')).toBe(8);
    expect(radius('views/LearningEvaluationPage.vue', '.evaluation-transcript-card .evaluation-transcript-toggle')).toBe(8);
    expect(radius('views/learner/V2NotifCenter.vue', '.nc__retry')).toBe(8);
  });

  it('禁止主操作 / 输入 / 分段器项再落回 999px 胶囊', () => {
    const mustNotBePill: Array<[string, string]> = [
      ['components/user/uc.css', '.uc-btn'],
      ['components/user/uc.css', '.uc-field__input'],
      ['views/learner/V2Login.vue', '.field__input'],
      ['views/HomeNext.vue', '.hn-btn'],
      ['components/MarketingNav.vue', '.mknav__btn'],
      ['views/learner/learning/V2LearningPage.css', '.learn .kp-btn'],
      ['views/learner/learning/V2LearningPage.css', '.learn .kp__views'],
      ['views/learner/learning/V2LearningPage.css', '.learn .composer__send'],
      ['views/learner/V2LearningPaths.vue', '.filter'],
    ];
    for (const [file, sel] of mustNotBePill) {
      const raw = decl(ruleBody(read(file), sel, 'border-radius'), 'border-radius');
      expect(raw, file + ' ' + sel).not.toMatch(/pill|999px/);
    }
  });
});

describe('契约 2：控件原语单一化（checkbox / 页签 / 下拉）', () => {
  it('MkCheckbox 保留真实原生 input，并统一 18px / 4px 方框', () => {
    const source = read('components/mk/MkCheckbox.vue');
    expect(source).toContain('type="checkbox"');
    expect(source).toContain('class="mk-checkbox"');
    expect(radius('components/mk/MkCheckbox.vue', '.mk-checkbox__box')).toBe(4);
    expect(source).toContain('input:focus-visible + .mk-checkbox__box');
    expect(source).not.toContain('role="checkbox"');
  });

  it('C 端登录 / 资料挂载 / 孤立概念勾选全部用 MkCheckbox，不再手写原生 checkbox', () => {
    for (const file of [
      'views/learner/V2Login.vue',
      'components/learning/MaterialUploadArea.vue',
      'components/mk/MkGraphExplorer.vue',
    ]) {
      const stripped = stripComments(read(file));
      expect(stripped, file).toContain('MkCheckbox');
      expect(stripped, file + ' 仍有裸 checkbox').not.toMatch(/<input[^>]*type=["']checkbox["']/);
    }
  });

  it('资料库页签改用 MkSubTabs 下划线原语，不再自绘胶囊 tab', () => {
    const source = read('views/learner/V2Library.vue');
    expect(source).toContain("import MkSubTabs from '@/components/mk/MkSubTabs.vue'");
    expect(source).toMatch(/<MkSubTabs[\s\S]*?:tabs="tabs"[\s\S]*?id-base="library-filter"/);
    expect(stripComments(source)).not.toContain('library__tab');
  });

  it('全前端生产源码无裸 <select>（MkSelect 为唯一下拉原语）', () => {
    const hits: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          visit(full);
        } else if (/\.vue$/.test(entry.name)) {
          const stripped = stripComments(readFileSync(full, 'utf8'));
          if (/<select[\s>]/.test(stripped)) hits.push(relative(SRC, full));
        }
      }
    };
    visit(resolve(SRC, 'views'));
    visit(resolve(SRC, 'components'));
    expect(hits, '发现裸 <select>: ' + hits.join(', ')).toEqual([]);
  });
});

describe('契约 3：C 端文案红线', () => {
  const cEndSource = walkCss('views/learner')
    + '\n' + walkCss('components/learning')
    + '\n' + walkCss('components/user')
    + '\n' + walkCss('components/ui')
    + '\n' + ['views/Profile.vue', 'views/HomeNext.vue', 'views/VisionNext.vue', 'components/CompletionCard.vue', 'components/MarketingNav.vue', 'views/LearningEvaluationPage.vue']
      .map((f) => read(f))
      .join('\n');
  const visible = stripComments(cEndSource);

  it('无等级 / XP / 经验值奖励等游戏化展示', () => {
    expect(visible).not.toMatch(/\bLv\.\s*\d/);
    expect(visible).not.toMatch(/\bXP\b/);
    expect(visible).not.toMatch(/经验值/);
  });

  it('无五个旧成就称号与火焰催办', () => {
    for (const word of ['知识小成', '知识大成', '知识宗师', '学习达人', '月度冠军', '🔥']) {
      expect(visible, word).not.toContain(word);
    }
    expect(visible).not.toMatch(/点亮\s*第?\s*\d*\s*天?\s*连续记录/);
  });

  it('账户身份行改用严肃的个人档案口径，学习台用「连续学习」而非「连续记录」', () => {
    expect(read('views/Profile.vue')).toContain('学习者 · 个人学习档案');
    expect(stripComments(read('views/learner/V2Dashboard.vue'))).not.toContain('连续记录');
  });
});

describe('契约 4：成就卡片平面化与共享规范文档', () => {
  it('成就页卡片 1px 边框、显式清零全局卡片阴影', () => {
    const card = ruleBody(read('views/learner/V2Achievements.vue'), '.card');
    expect(card).toContain('border: 1px solid var(--line);');
    // 只写「本页规则里没有 box-shadow」不够：v2 的 .v2-page .card 带 --shadow-sm，
    // 必须在同权重后载的本地规则里显式 box-shadow: none 才真的平面。
    expect(card).toContain('box-shadow: none;');
  });

  it('共享设计契约文档存在并登记测试守卫路径', () => {
    const doc = resolve(REPO, 'doc/guides/DESIGN_SYSTEM_CONTRACT.md');
    expect(existsSync(doc)).toBe(true);
    const content = readFileSync(doc, 'utf8');
    expect(content).toContain('frontend/src/styles/__tests__/c-design-contract.test.ts');
    expect(content).toContain('--wf-radius-md');
    expect(content).toContain('MkCheckbox');
  });
});

describe('契约 5：大 CSS 拆包与旧令牌退场（2026-12-16 后续批）', () => {
  const SPLITS = [
    { entry: 'views/learner/learning/V2LearningPage.css', dir: 'views/learner/learning/styles', parts: 6, marker: '.learn .kp-btn' },
    { entry: 'views/learner/goal-conversation/goal-conversation.css', dir: 'views/learner/goal-conversation/styles', parts: 4, marker: '.goal .chat__jump' },
    { entry: 'styles/mk-primitives.css', dir: 'styles/mk-primitives', parts: 5, marker: '.mk-pillselect__txt' },
    { entry: 'views/admin/learner-detail/learner-detail.css', dir: 'views/admin/learner-detail/styles', parts: 3, marker: '.ld-ev__dot.is-bad' },
    { entry: 'views/learner/path-detail/path-detail.css', dir: 'views/learner/path-detail/styles', parts: 4, marker: '.adjust-form__hint-group' },
    { entry: 'views/learner/v2.css', dir: 'views/learner/styles', parts: 2, marker: '.btn-primary--block' },
  ];

  it('超长 CSS 改为「入口仅 @import + 按原顺序拆片」，入口不再承载规则', () => {
    for (const split of SPLITS) {
      const raw = readFileSync(resolve(SRC, split.entry), 'utf8');
      expect(raw.length, split.entry + ' 入口应只保留拆包说明与 @import').toBeLessThan(4096);
      const body = stripComments(raw)
        .replace(/^[ \t]*@import[^\n]*\n?/gm, '')
        .trim();
      expect(body, split.entry + ' 入口不应再写规则').toBe('');
      const imports = [...raw.matchAll(/^[ \t]*@import\s+['"]([^'"]+)['"]\s*;/gm)].map((m) => m[1]);
      expect(imports.length, split.entry + ' 的 @import 数').toBe(split.parts);
      const partNames = readdirSync(resolve(SRC, split.dir)).filter((n) => n.endsWith('.css')).sort();
      expect(partNames.length, split.dir + ' 分片数').toBe(split.parts);
      for (const imp of imports) {
        expect(partNames, split.entry + ' 引用了不存在的分片 ' + imp).toContain(imp.split('/').pop());
      }
      for (const name of partNames) {
        const bytes = readFileSync(resolve(SRC, split.dir, name)).length;
        expect(bytes, name + ' 单片仍过大').toBeLessThan(50 * 1024);
      }
      // 整表（展开 @import）仍能看到原分片里的选择器；直接读入口文件则会丢
      expect(read(split.entry), split.entry + ' 整表缺规则').toContain(split.marker);
      expect(raw, split.entry + ' 入口直读不应含规则体').not.toContain(split.marker + ' {');
    }
  });

  it('共享整表读取点统一走 readCssBundle（避免拆包后源码断言空转）', () => {
    for (const rel of [
      'test-utils/learningPageSource.ts',
      'test-utils/goalConversationBundle.ts',
      'test-utils/pathDetailBundle.ts',
      'components/mk/__tests__/mkSelect.user-cascade.test.ts',
      'views/learner/__tests__/crosspage-polish.test.ts',
      'views/learner/__tests__/design-account-controls.test.ts',
      'views/learner/__tests__/v2learning-path-detail.walkthrough-1205.test.ts',
      'views/learner/__tests__/design-learning-controls.test.ts',
      'styles/__tests__/c-design-contract.test.ts',
      'views/admin/__tests__/admin.contrast-guards.test.ts',
      'views/admin/__tests__/admin.layout-4k.test.ts',
      'views/admin/__tests__/admin.font-scale.test.ts',
      'components/mk/__tests__/MkPillSelect.test.ts',
      'styles/__tests__/reduced-motion-guard.test.ts',
    ]) {
      expect(readFileSync(resolve(SRC, rel), 'utf8'), rel).toContain('readCssBundle');
    }
  });

  it('旧令牌退场：62 个零引用旧定义不再回流到 main.css / design-system.css', () => {
    const retired = ["--color-primary-light","--mk-badge-virtual-bg","--mk-badge-virtual-fg","--mk-batchbar-danger-fg","--mk-batchbar-danger-hover-bg","--mk-graph-attempt-bg","--mk-graph-attempt-fail-bg","--mk-graph-bar-err-a","--mk-graph-bar-err-b","--mk-graph-bar-ok-a","--mk-graph-bar-ok-b","--mk-graph-bar-warn-a","--mk-graph-bar-warn-b","--mk-graph-blue-kind-ink","--mk-graph-chip-blue-bg","--mk-graph-down","--mk-graph-end-b","--mk-graph-err-ink","--mk-graph-err-strong-ink","--mk-graph-fact-bg","--mk-graph-journey-b","--mk-graph-line-soft","--mk-graph-notice-bg","--mk-graph-notice-ink","--mk-graph-notice-line","--mk-graph-pill-on-bg","--mk-graph-pills-bg","--mk-graph-pipe-bg","--mk-graph-row-hover-bg","--mk-graph-row-line","--mk-graph-row-open-bg","--mk-graph-start-b","--mk-graph-summary-bg","--mk-graph-track-bg","--mk-graph-verdict-bg","--mk-pre-fg","--mk-rec-core","--mk-rec-draft","--mk-rec-handler","--mk-rec-live","--mk-rec-synced","--mk-role-base-bg","--mk-role-base-line","--mk-role-bypass-bg","--mk-role-bypass-line","--mk-role-trigger-bg","--mk-role-trigger-line","--mk-role-trunk-bg","--mk-space-5","--mk-space-6","--mk-surface-deep","--mk-toast-error-bg","--mk-toast-error-fg","--mk-vl-avatar-0","--mk-vl-avatar-1","--mk-vl-avatar-2","--mk-vl-avatar-3","--mk-vl-avatar-4","--mk-vl-avatar-5","--mk-vl-avatar-6","--mk-vl-avatar-7","--text-disabled"];
    const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const main = stripComments(read('styles/main.css'));
    const design = stripComments(readFileSync(resolve(SRC, 'styles/design-system.css'), 'utf8'));
    for (const t of retired) {
      const re = new RegExp('^[ \\t]*' + esc(t) + '\\s*:', 'm');
      expect(re.test(main) || re.test(design), t + ' 已退场却重新定义').toBe(false);
    }
    expect(main).toContain('--mk-space-4');
  });

  it('半径族旧令牌全量退场：--mk-radius-* 不再定义，前端源码/测试不再引用', () => {
    const main = stripComments(read('styles/main.css'));
    expect(main, 'main.css 仍定义 --mk-radius-* 别名').not.toMatch(/^[ \t]*--mk-radius-/m);
    const hits: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') visit(full);
        } else if (/\.(vue|css|ts)$/.test(entry.name)) {
          // 注释里可以写「原 var(--mk-radius-*) 已迁移」这类历史说明；只查真实引用
          if (/var\(--mk-radius-/.test(stripComments(readFileSync(full, 'utf8')))) hits.push(full.slice(SRC.length + 1));
        }
      }
    };
    visit(SRC);
    expect(hits, '仍在引用 --mk-radius-*：' + hits.slice(0, 6).join(', ')).toEqual([]);
    // 规范名确有真实使用，不是把圆角删光
    expect(readFileSync(resolve(SRC, 'components/user/uc.css'), 'utf8')).toContain('var(--wf-radius-md)');
  });

  it('阴影/动效族旧令牌全量退场：--mk-shadow-* / --mk-dur-* / --mk-ease-out 不再定义，前端不再引用', () => {
    const main = stripComments(read('styles/main.css'));
    expect(main, 'main.css 仍定义阴影/动效旧别名').not.toMatch(/^[ \t]*--mk-(?:shadow|dur|ease)[-\w]*\s*:/m);
    const hits: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') visit(full);
        } else if (/\.(vue|css|ts)$/.test(entry.name)) {
          if (/var\(--mk-(?:shadow|dur|ease)/.test(stripComments(readFileSync(full, 'utf8')))) hits.push(full.slice(SRC.length + 1));
        }
      }
    };
    visit(SRC);
    expect(hits, '仍在引用阴影/动效旧令牌：' + hits.slice(0, 6).join(', ')).toEqual([]);
    expect(readFileSync(resolve(SRC, 'components/AnnouncementBanner.vue'), 'utf8')).toContain('var(--wf-shadow-raised)');
  });

  it('历史过渡样式文件退场：admin-surface / admin-theme 已吸收进 main.css，不再单独 import', () => {
    expect(existsSync(resolve(SRC, 'styles/admin-surface.css')), 'admin-surface.css 应已删除').toBe(false);
    expect(existsSync(resolve(SRC, 'styles/admin-theme.css')), 'admin-theme.css 应已删除').toBe(false);
    const main = read('styles/main.css');
    expect(main, 'main.css 仍 @import admin-surface').not.toContain("@import './admin-surface.css'");
    expect(main, '体系 B 兼容映射未吸收').toContain('--bg-hover: #f6f9ff');
    expect(main, '暗色别名未成对吸收').toContain('--brand-soft: rgba(91, 141, 239, 0.16)');
    expect(main, 'admin 壳层杂项未吸收').toContain('.admin-session-validation-card');
    expect(main, 'body.admin-route 横向裁切未吸收').toContain('body.admin-route { overflow-x: clip; }');
    const mainTs = readFileSync(resolve(SRC, 'main.ts'), 'utf8');
    expect(mainTs, 'main.ts 仍单独 import admin-theme.css').not.toContain('admin-theme.css');
    const probe = readFileSync(resolve(REPO, 'frontend/scripts/wf-token-probe.mjs'), 'utf8');
    expect(probe, 'token probe 级联模型未同步').not.toContain("file: 'admin-surface.css'");
    expect(probe).not.toContain("file: 'admin-theme.css'");
  });
});

describe('契约 1.2/1.3：控件单一化与数字排版（2026-12-16 核对）', () => {
  it('统计数字统一等宽：body 继承 tabular-nums，样式不用 normal/proportional 关回', () => {
    const body = ruleBody(read('styles/main.css'), 'body', 'font-variant-numeric');
    expect(decl(body, 'font-variant-numeric')).toBe('tabular-nums');
    const hits: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') visit(full);
        } else if (/\.(vue|css)$/.test(entry.name)) {
          if (/font-variant-numeric\s*:\s*(?:normal|proportional)/.test(stripComments(readFileSync(full, 'utf8')))) {
            hits.push(full.slice(SRC.length + 1));
          }
        }
      }
    };
    visit(SRC);
    expect(hits, '仍有 normal/proportional 覆写：' + hits.slice(0, 6).join(', ')).toEqual([]);
  });

  it('提示/错误条走平面 1px 边，不用粗彩色左竖条（1.2）', () => {
    const cases = [
      ['views/LearningEvaluationPage.vue', '.evaluation-degraded'],
      ['views/LearningEvaluationPage.vue', '.evaluation-transcript-peer'],
      ['components/learning/SessionFeedbackPanel.vue', '.session-feedback__error'],
    ];
    for (const [rel, sel] of cases) {
      const rule = ruleBody(read(rel), sel, 'border');
      expect(rule, sel + ' 又出现左竖条').not.toMatch(/border-left\s*:/);
      expect(rule, sel + ' 应为 1px 平面边').toMatch(/border:\s*1px solid/);
    }
  });
});

describe('契约 1.2：卡片材质统一（2026-12-16 一致性）', () => {
  it('学习端旧材质令牌退场：--wf-shadow-learn / --wf-card-border-soft 不再定义或引用', () => {
    const tokens = stripComments(readFileSync(resolve(SRC, 'styles/tokens.css'), 'utf8'));
    expect(tokens).not.toMatch(/^[ \t]*--wf-shadow-learn\s*:/m);
    expect(tokens).not.toMatch(/^[ \t]*--wf-card-border-soft\s*:/m);
    const hits: string[] = [];
    const visit = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') visit(full);
        } else if (/\.(vue|css|ts)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
          if (/var\(--wf-(?:shadow-learn|card-border-soft)\)/.test(stripComments(readFileSync(full, 'utf8')))) {
            hits.push(full.slice(SRC.length + 1));
          }
        }
      }
    };
    visit(SRC);
    expect(hits, '仍在引用已退役学习端材质令牌：' + hits.slice(0, 6).join(', ')).toEqual([]);
  });

  it('C 端卡片统一：1px solid var(--line) + 0 阴影（学习台/状态/路径/详情/首页/认证/引导/目标对话/学习页）', () => {
    const cards: Array<[string, string]> = [
      ['views/learner/styles/v2.part-01.css', '.v2-page .card'],
      ['views/learner/V2Dashboard.vue', '.card'],
      ['views/learner/V2LearningState.vue', '.card'],
      ['views/learner/V2LearningPaths.vue', '.pcard'],
      ['views/learner/path-detail/styles/path-detail.part-01.css', ':is(.detail, .detail-portal) .card'],
      ['views/HomeNext.vue', '.hn-stage'],
      ['views/HomeNext.vue', '.hn-panel'],
      ['views/learner/V2AuthLayout.vue', '.auth__card'],
      ['views/learner/V2Onboarding.vue', '.ob__card'],
      ['views/learner/goal-conversation/styles/goal-conversation.part-02.css', '.goal .panel'],
      ['views/learner/goal-conversation/styles/goal-conversation.part-02.css', '.goal .chat'],
      ['views/learner/learning/styles/V2LearningPage.part-02.css', '.learn .oscene'],
      ['views/learner/learning/styles/V2LearningPage.part-05.css', '.learn .stage-card'],
    ];
    for (const [rel, sel] of cards) {
      const rule = ruleBody(read(rel), sel, 'border');
      const shadow = decl(rule, 'box-shadow');
      expect(shadow === null || shadow === 'none', rel + ' ' + sel + ' 仍有卡片阴影: ' + shadow).toBe(true);
      expect(decl(rule, 'border'), rel + ' ' + sel + ' 应为 1px solid var(--line)').toBe('1px solid var(--line)');
    }
    // 终态/手机档阶段卡、用户中心面板、设置状态条
    for (const [rel, sel] of [
      ['views/learner/learning/styles/V2LearningPage.part-06.css', '.learn .stage-card--terminal'],
      ['views/learner/learning/styles/V2LearningPage.part-06.css', '.learn .stage-card'],
    ]) {
      const rule = ruleBody(read(rel), sel, 'box-shadow');
      expect(decl(rule, 'box-shadow'), rel + ' ' + sel).toBe('none');
    }
    expect(read('components/user/CapabilityShell.vue')).not.toContain('box-shadow: var(--wf-shadow-xs)');
    const status = ruleBody(read('views/user/Settings.vue'), '.settings-status');
    expect(decl(status, 'box-shadow'), 'Settings .settings-status').toBeNull();
  });

  it('暗色模式不再为卡片补投影（卡片与浮层阴影分离）', () => {
    const dark1 = stripComments(read('views/learner/styles/v2.part-01.css'));
    expect(dark1).not.toContain("[data-theme='dark'] .v2-page .card");
    expect(dark1).not.toContain("[data-theme='dark'] .stage-card");
    const dark2 = stripComments(read('views/learner/styles/v2.part-02.css'));
    for (const sel of ['ach-card:hover {', 'auth__card {', 'history__stat {', 'oscene {', 'pcard {']) {
      expect(dark2, sel + ' 仍有暗色卡片投影').not.toContain("html[data-theme='dark'] ." + sel);
    }
  });

  it('路径详情的两个弹层模态卡不被 .card 平面化吞掉阴影（调路径/路径说明）', () => {
    const css = read('views/learner/path-detail/styles/path-detail.part-01.css');
    for (const sel of ['.detail-portal .side-modal.card', '.detail-portal .adjust-dialog.card']) {
      const rule = ruleBody(css, sel, 'box-shadow');
      expect(decl(rule, 'box-shadow'), sel + ' 应保留模态阴影').toBe('var(--wf-shadow-modal)');
    }
  });
});

describe('契约 1.2 收口：卡片式行动行/AI 气泡去投影与登录演示面板首屏可见（2026-12-16 P3）', () => {
  it('卡片式行动行 .kp-act hover 与静态 AI 气泡不再投影（阴影只留浮层/控件/Toast）', () => {
    const lp = read('views/learner/learning/styles/V2LearningPage.part-03.css');
    const kpAct = ruleBody(lp, '.learn .kp-act', 'transition');
    expect(decl(kpAct, 'transition'), '.kp-act 过渡仍含 box-shadow').not.toContain('box-shadow');
    const kpHover = ruleBody(lp, '.learn .kp-act:hover', 'border-color');
    expect(decl(kpHover, 'box-shadow'), '.kp-act:hover 仍有投影').toBeNull();

    const obBubble = ruleBody(read('views/learner/V2Onboarding.vue'), '.ob__bubble--ai', 'box-shadow');
    expect(decl(obBubble, 'box-shadow'), '.ob__bubble--ai 应去投影').toBe('none');
    const goalBubble = ruleBody(
      read('views/learner/goal-conversation/styles/goal-conversation.part-02.css'),
      '.goal .msg--ai .msg__bubble',
      'border'
    );
    expect(decl(goalBubble, 'box-shadow'), '.goal .msg--ai .msg__bubble 应去投影').toBe('none');
  });

  it('登录/注册右侧「目标信息」演示字段首屏即可见，不再 opacity:0 等 1.3–2.6s 才显形（U-03）', () => {
    const demo = read('components/ui/AuthGoalDemo.vue');
    const field = ruleBody(demo, '.anim-field', 'opacity');
    expect(decl(field, 'opacity'), '字段规则初始 opacity 不应为 0（否则面板先空白）').toBe('1');
    // 面板内容是真实演示字段（5 条：3 已完成 + 1 正在问 + 1 待补充），不是空占位；
    // R13：改为 fields 数组 v-for 渲染，计数/进度由同一数组算出，不再手写 3 / 6。
    const fieldRows = demo.match(/\{ key: '[a-z_]+', label:/g) ?? [];
    expect(fieldRows.length, '演示字段应保持 5 条').toBe(5);
    expect(demo).toContain("label: '想解决的问题'");
    expect(demo).toContain("label: '期望周期'");
    expect(demo).toContain('已收集 {{ doneCount }} / {{ totalCount }}');
    // 入场动画仍保留，但起始可见度不低于 0.7
    expect(demo).toMatch(/@keyframes auth-field-in \{[\s\S]*?opacity: 0\.72;/);
  });
});
