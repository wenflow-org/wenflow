/**
 * 2026-12-18 BC 视觉走查 · B 端弹层/总览移动细节回归（fix-b-dialogs）。
 * B-STATES-01：390 多按钮弹层页脚不得压缩按钮标签 / 截断缺项提示；
 * B-STATES-02：连接弹层与原始会话数据弹层按 .mk-modal 可用宽取 100%（不再 96vw 越界）；
 * B-STATES-03：放弃未保存公告改动的确认正文必须点到可编辑的「受众」；
 * B-MOBILE-04：≤720 隐藏悬浮回顶钮，避免滚动中压住总览读数/卡头按钮/事件行；
 * B-MOBILE-05：≤700 总览 Top5 数据行改两行网格，调用方名用满可用宽并可换行。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import Announcements from '../Announcements.vue';
import { liveAnnouncements } from '../live';

const { askConfirmMock } = vi.hoisted(() => ({
  askConfirmMock: vi.fn(async (_opts: { title?: string; message?: string }) => false)
}));

const { apiObject } = vi.hoisted(() => ({
  apiObject: (): Record<string, unknown> =>
    new Proxy({} as Record<string, unknown>, {
      get: (_t, prop) => {
        if (typeof prop !== 'string' || prop === 'then') return undefined;
        return vi.fn(async () => ({ data: {} }));
      }
    })
}));

vi.mock('../live', async () => {
  const { ref } = await import('vue');
  return {
    liveAnnouncements: ref<Record<string, unknown>[]>([]),
    liveLoading: ref(false),
    liveFailures: ref<Record<string, string>>({}),
    liveCreateAnnouncement: vi.fn(async () => {}),
    liveUpdateAnnouncement: vi.fn(async () => {}),
    livePublishAnnouncement: vi.fn(async () => {}),
    liveArchiveAnnouncement: vi.fn(async () => {}),
    liveDeleteAnnouncement: vi.fn(async () => {}),
    timeAgo: () => 'x',
    errMsg: (e: unknown) => String(e),
    totalPagesOf: (total: number, pageSize: number) => Math.max(1, Math.ceil(total / Math.max(1, pageSize)))
  };
});

vi.mock('../store', async () => {
  const { ref } = await import('vue');
  return { dataSource: ref('live'), isLive: ref(true), intent: { quickAction: '' } };
});

vi.mock('../useConfirm', () => ({
  askConfirm: askConfirmMock,
  doneConfirm: vi.fn(),
  failConfirm: vi.fn()
}));

vi.mock('@/api/adminApi', () => ({ adminAnnouncementsApi: apiObject() }));

const src = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');
const cssOnly = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');
const mediaBlock = (css: string, query: string) => {
  const start = css.indexOf(query);
  if (start < 0) return '';
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(start, i + 1);
    }
  }
  return '';
};

describe('B-STATES-03 放弃未保存公告改动确认 · 受众', () => {
  beforeEach(() => {
    liveAnnouncements.value = [];
    askConfirmMock.mockClear();
    askConfirmMock.mockResolvedValue(false);
  });

  it('只改受众后取消 → 确认正文枚举 标题/级别/受众/正文/过期时间', async () => {
    const w = mount(Announcements);
    await flushPromises();
    await nextTick();
    const openBtn = w.findAll('button').find((b) => b.text().includes('新建公告'));
    expect(openBtn).toBeTruthy();
    await openBtn!.trigger('click');
    await nextTick();
    const audienceBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[aria-label="公告受众"] button')]
      .find((b) => b.textContent?.includes('仅管理端'));
    expect(audienceBtn).toBeTruthy();
    audienceBtn!.click();
    await nextTick();
    const hint = document.body.querySelector('.an-modal .mk-field__hint');
    expect(hint?.textContent).toContain('仅管理端列表记录');
    expect(hint?.textContent).toContain('前台不展示');
    const cancel = [...document.body.querySelectorAll<HTMLButtonElement>('.an-modal .mk-modal__foot button')]
      .find((b) => b.textContent?.trim() === '取消');
    expect(cancel).toBeTruthy();
    cancel!.click();
    await flushPromises();
    expect(askConfirmMock).toHaveBeenCalledTimes(1);
    const msg = String(askConfirmMock.mock.calls[0]?.[0]?.message ?? '');
    for (const field of ['标题', '级别', '受众', '正文', '过期时间']) expect(msg).toContain(field);
    expect(msg).toContain('尚未保存');
    w.unmount();
  });
});

describe('B-STATES-01 弹层页脚 390 · 不压字、缺项提示不省略', () => {
  const css = cssOnly(src('src/styles/mk-primitives/part-04.css'));

  it('页脚允许换行、按钮不收缩不折行；≤560 缺项提示独占一行', () => {
    const foot = mediaBlock(css, '.mk-modal__foot {');
    expect(foot).toContain('flex-wrap: wrap');
    expect(css).toMatch(/\.mk-modal__foot > \.mk-btn \{ flex: none; white-space: nowrap; \}/);
    const narrow = mediaBlock(css, '@media (max-width: 560px)');
    expect(narrow).toContain('.mk-modal__foot > .mk-btn { flex: 1 1 auto; }');
    expect(narrow).toMatch(/\.mk-modal__need \{[^}]*flex: 1 0 100%[^}]*white-space: normal[^}]*overflow: visible[^}]*text-overflow: clip/);
  });
});

describe('B-STATES-02 宽弹层 390 · 宽度按可用 100% 取上限', () => {
  it('ApiConfig 连接弹层不再用 96vw', () => {
    const css = cssOnly(src('src/views/admin/ApiConfig.vue'));
    expect(css).toContain('.ac-conn-dlg { width: min(580px, 100%); }');
    expect(css).not.toContain('96vw');
  });

  it('SessionRawModal 原始会话数据弹层不再用 96vw / max-width:none', () => {
    const css = cssOnly(src('src/views/admin/session-cockpit/SessionRawModal.vue'));
    expect(css).toContain('.cp-rawview.mk-modal__panel { width: min(1120px, 100%); }');
    expect(css).not.toContain('96vw');
    expect(css).not.toContain('max-width: none');
  });
});

describe('B-MOBILE-04 悬浮回顶钮 · 窄屏隐藏', () => {
  it('part-05 ≤720 隐藏 .mk-backtop', () => {
    const css = cssOnly(src('src/styles/mk-primitives/part-05.css'));
    const narrow = mediaBlock(css, '@media (max-width: 720px)');
    expect(narrow).toContain('.mk-backtop { display: none; }');
  });
});

describe('B-MOBILE-05 总览 Top5 · 390 调用方名可读', () => {
  it('≤700 数据行改两行网格：名次+名称首行满宽可换行，三读数第二行右对齐', () => {
    const css = cssOnly(src('src/views/admin/Overview.vue'));
    const narrow = mediaBlock(css, '@media (max-width: 700px)');
    expect(narrow).toMatch(/\.rankrow:not\(\.rankrow--todo\) \{[^}]*display: grid[^}]*grid-template-columns: 20px minmax\(0, 1fr\) 68px 56px 56px/);
    expect(narrow).toMatch(/\.rankrow:not\(\.rankrow--todo\) \.rankrow__grow \{[^}]*grid-column: 2 \/ -1[^}]*white-space: normal[^}]*overflow: visible[^}]*text-overflow: clip/);
    expect(narrow).toContain('.rankrow:not(.rankrow--todo) .rankrow__calls { grid-column: 3; grid-row: 2; }');
    // 表头复用列头类（col-failed / col-rate），必须与数据列同列落位，避免表头错位。
    expect(narrow).toContain('.rankrow:not(.rankrow--todo) .rankrow__failed, .rankrow:not(.rankrow--todo) .rankrow__col-failed { grid-column: 4; grid-row: 2; }');
    expect(narrow).toContain('.rankrow:not(.rankrow--todo) .rankrow__rate, .rankrow:not(.rankrow--todo) .rankrow__col-rate { grid-column: 5; grid-row: 2; }');
    expect(narrow).toContain('.rankrow:not(.rankrow--todo) .rankrow__bar { display: none; }');
  });
});
