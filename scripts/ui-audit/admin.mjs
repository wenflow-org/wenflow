/**
 * Admin 桌面端全量巡检（只读）
 *
 * 仿照用户侧移动端走查的方法：先量真实渲染，再谈结论。这里量的是桌面端的
 * 「客观缺陷 + 规范偏差 + 跨档单调性」，判据对齐 doc/admin/ADMIN_VISUAL_LAYER_SPEC.md
 * （同一视口 ≤3 个字号档、表格行高 ≥40px、卡片 padding/radius 不混档、
 *  页面级 scoped style 只允许布局），并额外检测：
 *   - 横向溢出 / 元素越界
 *   - 被裁切文本（排除有意为之的 ellipsis）
 *   - 可点元素尺寸（桌面阈值 <24px）
 *   - 仅 hover 才出现的交互（键盘/触屏不可达）
 *   - cursor:pointer 但无 tabindex/role 的行（键盘不可达）
 *   - 跨宽度档位的字号单调性（1920 档 > 2000 档这类「越大屏字越小」）
 *
 * 纪律：只做导航与 DOM/样式采集，不点任何会写数据的按钮。表格行点击只用于
 * 进入二级详情（纯导航），且遇到含变更语义的行会跳过。
 *
 * 用法：
 *   node scripts/ui-audit.mjs --mode=admin                 # 全量（默认宽度集）
 *   node scripts/ui-audit.mjs --mode=admin --only overview,audit-logs
 *   node scripts/ui-audit.mjs --mode=admin --no-shots      # 不截图（快）
 *   node scripts/ui-audit.mjs --mode=admin --dpr=2         # HiDPI：DPR 2x（布局不变，栅格化按 2x）
 *   node scripts/ui-audit.mjs --mode=admin --dpr=1.5 --shots-all  # 每个档位都截图（看 2560/3400）
 *   node scripts/ui-audit.mjs --mode=admin --dpr=1.5 --viewports=2560x1440,3072x1728  # 系统缩放口径：CSS 视口 + DPR
 *   node scripts/ui-audit.mjs --mode=admin --detail=session --stage=learning --dpr=1.5 --shots-all  # 详情页矩阵
 * 产出：
 *   scripts/admin-audit-results/audit-<date>@<dpr>x.json   原始数据 + 派生结论
 *   .ui-audit/admin-audit-<date>@<dpr>x/*.jpg              页面截图（1440 全量、3840 档位子集）
 */

import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'fs';
import { auditPages } from '../lib/audit-route-matrix.mjs';

const BASE = 'http://localhost:5173';
const CREDS = {
  name: process.env.E2E_ADMIN_NAME || process.env.INIT_ADMIN_NAME || 'admin',
  password: process.env.E2E_ADMIN_PASSWORD || process.env.INIT_ADMIN_PASSWORD || 'ChangeMe_2026_Admin',
};
const DATE = new Date().toISOString().slice(0, 10);
/**
 * 设备像素比：DPR 只影响栅格化（1px 发丝线、小数像素取整、文字抗锯齿），
 * 不改变 CSS 视口宽度决定的布局断点。审查 HiDPI / 系统缩放时必须显式跑多档：
 *   node scripts/ui-audit.mjs --mode=admin --dpr=2
 */
const DPR = (() => {
  const args = process.argv.slice(2);
  const inline = args.find((a) => a.startsWith('--dpr='));
  const separate = args.indexOf('--dpr');
  const raw = inline
    ? Number(inline.slice('--dpr='.length))
    : separate >= 0
      ? Number(args[separate + 1])
      : 1;
  if (!Number.isFinite(raw) || raw < 1 || raw > 4) {
    console.error('--dpr 需要 1–4 之间的数字，例如 --dpr=1.5');
    process.exit(1);
  }
  return raw;
})();
/**
 * 自定义 CSS 视口（可带高度）：--viewports=2560x1440,3072x1728,3840x2160,1920x1080
 * 用于「系统缩放」口径：4K@150% 是 2560×1440 的 CSS 视口，而不是 3840 宽。
 * 设置后所有页面（含详情页）都跑这一组视口，忽略 tier / 非 tier 的宽度差异。
 */
const CUSTOM_VPS = (() => {
  const argv = process.argv.slice(2);
  const inline = argv.find((a) => a.startsWith('--viewports='));
  const separate = argv.indexOf('--viewports');
  const raw = inline ? inline.slice('--viewports='.length) : separate >= 0 ? argv[separate + 1] : '';
  if (!raw) return null;
  const list = String(raw).split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^(\d+)x(\d+)$/.exec(s);
    if (!m) {
      console.error(`--viewports 项需要 WIDTHxHEIGHT，例如 2560x1440；收到 ${s}`);
      process.exit(1);
    }
    return { w: Number(m[1]), h: Number(m[2]) };
  });
  return list.length ? list : null;
})();
const vpsFor = (widths) => CUSTOM_VPS ?? widths.map((w) => ({ w, h: w >= 2560 ? 1440 : 900 }));
const SHOT_DIR = `.ui-audit/admin-audit-${DATE}@${DPR}x`;
const RESULT_DIR = 'scripts/admin-audit-results';

/** 全部场景 × 页签：scripts/audit-route-matrix.json（重定向别名不再入表；无详情节 ID 时自动跳过详情页） */
const PAGES = auditPages('admin', {}).map(([name, url, , tier]) => ({ name, url, tier }));

/** 宽度集：1440/3840 覆盖两端（窄屏溢出 + 4K 过宽），档位子集跑全部五档 */
const WIDTHS = [1440, 3840];
const TIER_WIDTHS = [1440, 1920, 2000, 2560, 2800, 3400, 3840];

/** 跨档单调性要盯的选择器（mk 原语 + 壳层 + 状态条） */
const TIER_SELECTORS = [
  '.mk-page', '.mk-status__title', '.mk-status__meta', '.mk-status__action',
  '.mk-table th', '.mk-table td', '.mk-cell-sub', '.mk-card__title', '.mk-card__meta',
  '.mk-menu__item', '.mk-pill', '.mk-num', '.mk-btn', '.mk-btn--sm', '.mk-badge',
  '.mk-filter__input', '.mk-empty strong', '.mshell__item', '.mshell__brand',
];

const args = process.argv.slice(2);
/** 详情页矩阵：先从列表页点进 ?view=… 深链，再按档位跑；不传则保持原全量列表巡检 */
const DETAIL = (() => {
  const inline = args.find((a) => a.startsWith('--detail='));
  if (inline) return inline.slice('--detail='.length);
  const i = args.indexOf('--detail');
  return i >= 0 ? args[i + 1] : null;
})();
const DETAIL_LISTS = {
  session: ['/admin/teaching-sessions', 'detail-session'],
  learner: ['/admin/people', 'detail-learner'],
  virtual: ['/admin/virtual-learners', 'detail-virtual'],
};
/** 座舱页签：goal|path|learning|wrapup；默认沿用列表点进去时的 stage */
const STAGE = (() => {
  const inline = args.find((a) => a.startsWith('--stage='));
  if (inline) return inline.slice('--stage='.length);
  const i = args.indexOf('--stage');
  return i >= 0 ? args[i + 1] : null;
})();
const ONLY = DETAIL ? new Set() : (() => {
  const i = args.indexOf('--only');
  return i >= 0 ? new Set(args[i + 1].split(',').map((s) => s.trim())) : null;
})();
const NO_SHOTS = args.includes('--no-shots');
/** 档位子集每档都截图：审查 HiDPI / 4K 缩放时需要 2560/3400 的实际渲染，而不只是 1440/3840 两端 */
const SHOTS_ALL = args.includes('--shots-all');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ── 页面侧测量：一次 evaluate 取回整页结论 ── */
const MEASURE = `(() => {
  const MAX = 8;
  const txt = (el) => (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 24);
  const cls = (el) => (el.className || '').toString().slice(0, 40);
  const rect = (el) => el.getBoundingClientRect();
  const out = { vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio };

  // 1) 横向溢出
  out.doc = { scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth };
  out.doc.over = out.doc.scrollW - out.doc.clientW;
  const overflowEls = [];
  document.querySelectorAll('.mk-page *, .mshell__main *, .auth *').forEach((el) => {
    const r = rect(el);
    if (r.width === 0 || r.height === 0) return;
    if (r.right > innerWidth + 1 || r.left < -1) {
      overflowEls.push({ tag: el.tagName, cls: cls(el), text: txt(el), left: Math.round(r.left), right: Math.round(r.right) });
    }
  });
  out.overflowEls = overflowEls.slice(0, MAX);
  out.overflowCount = overflowEls.length;

  // 2) 被裁切文本（排除 ellipsis 的有意截断、装饰性单字符、<6px 的取整误差）
  const clipped = [];
  document.querySelectorAll('.mk-page *, .mshell__main *').forEach((el) => {
    if (el.children.length) return;              // 只看叶子节点
    const cs = getComputedStyle(el);
    if (cs.overflow !== 'hidden' && cs.overflowX !== 'hidden') return;
    if (cs.textOverflow === 'ellipsis') return;  // 有意为之
    const t = txt(el);
    if (t.length <= 2) return;                   // 箭头/图标类装饰字符
    if (el.scrollWidth - Math.ceil(rect(el).width) < 6) return;
    clipped.push({ tag: el.tagName, cls: cls(el), text: t, scrollW: el.scrollWidth, clientW: Math.ceil(rect(el).width), overflow: cs.overflow, ws: cs.whiteSpace });
  });
  out.clipped = clipped.slice(0, MAX);
  out.clippedCount = clipped.length;

  // 3) 可点元素尺寸（复选框等若包在 <label> 里，按 label 的实际热区算）
  const clickables = [];
  document.querySelectorAll('button, a[href], input, select, summary, [role="button"], [role="tab"]').forEach((el) => {
    const label = el.tagName === 'INPUT' ? el.closest('label') : null;
    const r = rect(label || el);
    if (r.width === 0 || r.height === 0) return;
    clickables.push({ tag: el.tagName, type: el.tagName === 'INPUT' ? el.type : null, cls: cls(el), text: txt(el), w: Math.round(r.width), h: Math.round(r.height), via: label ? 'label' : 'self' });
  });
  out.clickTotal = clickables.length;
  /* 原生 checkbox/radio 的 16px 盒子是 mk-primitives 已登记的平台惯例例外
     （13–16px，四周留白充足，不适用 24px 鼠标下限）；不并入可点热区告警。 */
  const smallTarget = (c) => (c.h < 24 || c.w < 24)
    && !(c.tag === 'INPUT' && (c.type === 'checkbox' || c.type === 'radio'));
  out.under24 = clickables.filter(smallTarget).slice(0, 30);
  out.under24Count = clickables.filter(smallTarget).length;

  // 4) 仅 hover 才出现的交互：静态扫规则 + 运行时确认元素当前是隐藏的
  //    注意先判 selectorText 再递归：Chrome 的 CSSStyleRule 也有 cssRules（空数组是 truthy），
  //    先看 cssRules 会导致所有普通样式规则被跳过——第一版就是这么漏掉全部 hover 规则的。
  const walkRules = (rules, sink) => {
    for (const r of rules) {
      if (r.selectorText && r.selectorText.includes(':hover')) {
        const css = r.style ? r.style.cssText : '';
        if (/opacity|visibility|display/.test(css)) sink.push({ selector: r.selectorText.slice(0, 120), props: css.slice(0, 80) });
      }
      if (r.cssRules && r.cssRules.length) walkRules(r.cssRules, sink);
    }
  };
  const hoverRules = [];
  for (const sheet of document.styleSheets) {
    try { walkRules(sheet.cssRules, hoverRules); } catch { /* 跨域表跳过 */ }
  }
  out.hoverRules = hoverRules.slice(0, 12);
  out.hoverRuleCount = hoverRules.length;
  // 运行时：当前隐藏、但被某条 :hover 规则指向的元素
  const hidden = [];
  document.querySelectorAll('.mk-page *, .mshell__main *').forEach((el) => {
    if (hidden.length >= 6) return;
    const cs = getComputedStyle(el);
    if (cs.opacity !== '0' && cs.visibility !== 'hidden') return;
    if (!txt(el)) return;
    const base = el.className ? '.' + cls(el).split(' ')[0] : '';
    const hit = hoverRules.find((h) => h.selector.includes(base) && base);
    if (hit) hidden.push({ tag: el.tagName, cls: cls(el), text: txt(el), opacity: cs.opacity, visibility: cs.visibility, rule: hit.selector });
  });
  out.hoverHiddenEls = hidden;

  // 5) 键盘不可达：cursor:pointer 但不是原生可聚焦元素、也没有 tabindex/role，
  //    且不在某个可聚焦祖先内（cursor 会继承，否则按钮里的图标 span 会被误报）
  const NATIVE = new Set(['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY', 'DETAILS']);
  const kb = [];
  document.querySelectorAll('.mk-page *, .mshell__main *').forEach((el) => {
    if (NATIVE.has(el.tagName)) return;
    if (el.hasAttribute('tabindex') || el.hasAttribute('role')) return;
    if (el.closest('button, a[href], summary, label, [role="button"], [role="tab"], [tabindex]')) return;
    if (getComputedStyle(el).cursor !== 'pointer') return;
    const r = rect(el);
    if (r.width === 0 || r.height === 0) return;
    kb.push({ tag: el.tagName, cls: cls(el), text: txt(el), w: Math.round(r.width), h: Math.round(r.height) });
  });
  out.kbUnreachable = kb.slice(0, MAX);
  out.kbUnreachableCount = kb.length;

  // 6) 排版/一致性：字号档、卡片内边距、圆角种类、表格行高
  const fs = {}, pad = {}, radius = {};
  const bump = (bag, k) => { bag[k] = (bag[k] || 0) + 1; };
  document.querySelectorAll('.mk-page *, .mshell__main *').forEach((el) => {
    const r = rect(el);
    if (r.width === 0 || r.height === 0) return;
    if (el.children.length === 0 && txt(el)) bump(fs, getComputedStyle(el).fontSize);
  });
  // 卡片级容器（只取页面顶层，避免把卡内的 chip 内边距也算成「卡片内边距」）
  document.querySelectorAll('.mk-card, .mk-status, .mk-page > section, .mk-page > article, .mk-page > div[class*="card"]').forEach((el) => {
    const cs = getComputedStyle(el);
    if (cs.padding !== '0px') bump(pad, cs.padding);
    if (cs.borderRadius !== '0px') bump(radius, cs.borderRadius);
  });
  out.fontSizes = fs;
  out.fontTierCount = Object.keys(fs).length;
  out.cardPaddings = pad;
  out.cardPaddingKinds = Object.keys(pad).length;
  out.radii = radius;
  out.radiusKinds = Object.keys(radius).length;
  const rowH = [];
  document.querySelectorAll('table.mk-table tbody tr').forEach((tr) => {
    const h = Math.round(rect(tr).height);
    if (h > 0) rowH.push(h);
  });
  out.tableRows = { count: rowH.length, min: rowH.length ? Math.min(...rowH) : null, under40: rowH.filter((h) => h < 40).length };

  // 8) 内容宽度策略（SPEC §7）：表单/设置内容应收敛为居中窄列，表格/工作台保持通栏。
  //    记下窄列容器的实际宽度与是否居中，便于跨档核对是否出现「越大屏越窄」。
  const narrow = [];
  document.querySelectorAll('.mk-narrow, .mk-card--narrow').forEach((el) => {
    const r = rect(el);
    if (r.width === 0) return;
    const parent = el.parentElement ? rect(el.parentElement) : null;
    narrow.push({
      cls: cls(el).slice(0, 40),
      w: Math.round(r.width),
      centered: parent ? Math.abs((r.left - parent.left) - (parent.right - r.right)) <= 2 : null,
    });
  });
  out.narrowCols = narrow;

  // 9) 文本档合规（SPEC §1「同一视口内 ≤3 个字号档」）：角色 token 在运行时就是当前档位的值，
  //    直接读 --mk-fs-micro/body/emphasis。落在 (0, emphasis] 内、又不是三个角色值的字号 = 档外文本字号；
  //    大于 emphasis 的是展示型（KPI 数字、实体名、大标题），按设计不占文本档位，单独计数。
  const rootCs = getComputedStyle(document.documentElement);
  const num = (v) => {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  };
  const rolePx = {
    micro: num(rootCs.getPropertyValue('--mk-fs-micro')),
    body: num(rootCs.getPropertyValue('--mk-fs-body')),
    emphasis: num(rootCs.getPropertyValue('--mk-fs-emphasis')),
  };
  const roleVals = Object.values(rolePx).filter((v) => v !== null);
  const offScale = {};
  const displaySizes = {};
  if (roleVals.length === 3) {
    for (const [size, count] of Object.entries(fs)) {
      const v = parseFloat(size);
      if (v > rolePx.emphasis + 0.01) { displaySizes[size] = count; continue; }
      if (roleVals.some((rv) => Math.abs(rv - v) < 0.01)) continue;
      offScale[size] = count;
    }
  }
  out.rolePx = rolePx;
  out.offScaleTextSizes = offScale;
  out.offScaleTextKinds = Object.keys(offScale).length;
  out.displaySizes = displaySizes;

  // 7) 跨档字号序列（外部按宽度聚合后判单调）
  const tiers = {};
  for (const sel of ${JSON.stringify(TIER_SELECTORS)}) {
    const el = document.querySelector(sel);
    if (el) tiers[sel] = getComputedStyle(el).fontSize;
  }
  out.tiers = tiers;
  return out;
})()`;

/* ── 登录 ── */
async function login(page) {
  await page.goto(`${BASE}/admin/login`, { waitUntil: 'domcontentloaded' });
  await sleep(800);
  const inputs = await page.locator('input').all();
  if (inputs.length < 2) throw new Error('登录页输入框不足 2 个');
  await inputs[0].fill(CREDS.name);
  await inputs[1].fill(CREDS.password);
  // `**/admin/**` 连 /admin/login 自己都匹配，登录失败时 waitForURL 会立刻通过，
  // 后面所有页面都在未登录壳上量出「0 违规」。必须验登录响应 + 真正离开登录页。
  const [resp] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().includes('/api/admin-auth/login') && r.request().method() === 'POST',
      { timeout: 15000 },
    ),
    page.click('button:has-text("登录后台")'),
  ]);
  if (!resp.ok()) {
    throw new Error(`管理员登录失败：HTTP ${resp.status()}（检查 INIT_ADMIN_NAME / INIT_ADMIN_PASSWORD，或用 E2E_ADMIN_* 覆盖）`);
  }
  await page.waitForURL((url) => url.pathname.startsWith('/admin') && !url.pathname.endsWith('/login'), { timeout: 15000 });
  await sleep(600);
}

/**
 * 导航到页面并等到「真的渲染出来」：页面容器出现 + 骨架屏消失。
 * 管理端首屏模块多（冷启动 4–5s），只等固定毫秒会量到骨架态——第一版就踩了这个坑。
 * 超时不算失败：记 stuckSkeleton，量到的就是当时的真实状态（这本身就是一条结论）。
 */
async function gotoReady(page, url, w, h, flowView) {
  await page.setViewportSize({ width: w, height: h ?? (w >= 2560 ? 1440 : 900) });
  /* 字段流转的「字段表 / 连线图」是 localStorage 偏好（wf.orch.flowView），不是 URL 参数。
     巡检若不带偏好，`tab=journey` 也会落到默认字段表；必须按页面写入后再导航。 */
  if (flowView) {
    await page.evaluate((v) => {
      try { localStorage.setItem('wf.orch.flowView', v) } catch {}
    }, flowView).catch(() => {});
  }
  await page.goto(`${BASE}${url}`, { waitUntil: 'domcontentloaded' });
  let stuck = false;
  try {
    await page.waitForFunction(
      () => document.querySelector('.mk-page, .auth') !== null
        && document.querySelectorAll('.mk-skeleton').length === 0,
      null,
      { timeout: 12000 },
    );
  } catch {
    stuck = true;
  }
  await sleep(400); // 图表/异步小块的收尾
  /* 字段流转的字段表/连线图要等阶段详情回来：骨架消失时 chips 仍可能是空数组，
     过早截图会把「加载中」拍成「本阶段未声明字段路由」（实测仿真页 32 条被拍成 0 条）。 */
  if (url.startsWith('/admin/orchestrator')) {
    await sleep(1500);
    if (flowView === 'graph') {
      await page.waitForFunction(
        () => document.querySelectorAll('.dfg-edges path').length > 0,
        null,
        { timeout: 8000 },
      ).catch(() => {});
    } else {
      await page.waitForFunction(
        () => document.querySelectorAll('.sfb table tbody tr').length > 0
          || document.querySelector('.mk-empty, .sfb__empty') !== null,
        null,
        { timeout: 8000 },
      ).catch(() => {});
    }
  }
  return { stuck };
}

/* ── 二级详情：从列表页进入 ?view=&id= 深链（纯导航，不点任何写操作）──
   入口依次尝试：可点行 → 单元格内的 role=button（虚拟学习者用 .vl-cell--click）
   → 只读图标按钮（详情 / 控制台）→ 行内链接。 */
async function discoverDetail(page, listUrl, name) {
  const clickIfFound = async (locator) => {
    if ((await locator.count()) === 0) return false;
    await locator.click({ timeout: 5000 }).catch(() => {});
    await sleep(1800);
    return page.url().includes('view=');
  };
  try {
    await gotoReady(page, listUrl, 1440);
    const row = page.locator('table.mk-table tbody tr').first();
    if ((await row.count()) > 0) {
      // 先用行内显式「详情」入口（内容里的「提交」「导出」等词不是动作信号，
      // 曾把标题含「提交」的教学会话整行误判为写操作而漏掉详情页）。
      const rowDetail = row.locator('button', { hasText: '详情' }).first();
      if ((await rowDetail.count()) > 0 && (await clickIfFound(rowDetail))) {
        return { name, url: page.url().replace(BASE, '') };
      }
      // 行点击仍是导航（mk-table--click），不按单元格文案拦截
      if (await clickIfFound(row)) return { name, url: page.url().replace(BASE, '') };
    }
    for (const sel of ['.vl-cell--click', '.mk-icon-btn[title="详情"]', '.mk-icon-btn[title="控制台"]']) {
      if (await clickIfFound(page.locator(sel).first())) return { name, url: page.url().replace(BASE, '') };
    }
    const link = page.locator('tbody tr a[href*="view="]').first();
    if ((await link.count()) > 0) {
      const href = await link.getAttribute('href');
      if (href) return { name, url: href };
    }
    return null;
  } catch {
    return null;
  }
}

/* ── 主流程 ── */
async function run() {
  mkdirSync(SHOT_DIR, { recursive: true });
  mkdirSync(RESULT_DIR, { recursive: true });

  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DPR });
  const page = await ctx.newPage();

  const consoleErrors = [];
  const failedRequests = [];
  let curTag = 'init';
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push({ tag: curTag, text: m.text().slice(0, 200) }); });
  page.on('response', (r) => { if (r.status() >= 400) failedRequests.push({ tag: curTag, status: r.status(), url: r.url().replace(BASE, '').slice(0, 120) }); });
  page.on('pageerror', (e) => consoleErrors.push({ tag: curTag, text: 'pageerror: ' + String(e).slice(0, 200) }));

  const results = [];
  const target = (p) => !ONLY || ONLY.has(p.name);

  // 登录页（未登录态）
  if (target({ name: 'login' })) {
    curTag = 'login';
    try {
      await gotoReady(page, '/admin/login', 1440);
      const m = await page.evaluate(MEASURE);
      results.push({ name: 'login', url: '/admin/login', width: 1440, measure: m });
      if (!NO_SHOTS) await page.screenshot({ path: `${SHOT_DIR}/login-1440.jpg`, type: 'jpeg', quality: 70 });
    } catch (e) {
      results.push({ name: 'login', url: '/admin/login', width: 1440, error: String(e).slice(0, 160) });
    }
  }

  await login(page);
  console.log('登录成功');
  // 冷启动预热：先把总览页跑热，后续每页的模块请求都命中 Vite 缓存
  await gotoReady(page, '/admin/overview', 1440);
  console.log('预热完成\n');

  // 详情页矩阵（--detail=session|learner|virtual）：先从列表页点进深链，再按档位量/截图
  if (DETAIL) {
    const spec = DETAIL_LISTS[DETAIL];
    if (!spec) throw new Error(`未知 --detail=${DETAIL}，可选：${Object.keys(DETAIL_LISTS).join(' / ')}`);
    const found = await discoverDetail(page, spec[0], spec[1]);
    if (!found) throw new Error(`没有从 ${spec[0]} 找到 ${spec[1]} 的详情入口`);
    const target = new URL(found.url, BASE);
    if (STAGE) target.searchParams.set('stage', STAGE);
    const detailUrl = target.pathname + target.search;
    const label = found.name + (STAGE ? `:${STAGE}` : '');
    const vps = vpsFor(TIER_WIDTHS);
    for (const { w, h } of vps) {
      curTag = `${label}@${w}`;
      try {
        const { stuck } = await gotoReady(page, detailUrl, w, h);
        const m = await page.evaluate(MEASURE);
        results.push({ name: label, url: detailUrl, width: w, height: h, stuckSkeleton: stuck, measure: m });
        if (!NO_SHOTS && (CUSTOM_VPS || SHOTS_ALL || w === 1440 || w === 3840)) {
          await page.screenshot({ path: `${SHOT_DIR}/${found.name}${STAGE ? '-' + STAGE : ''}-${w}.jpg`, type: 'jpeg', quality: 70 });
        }
      } catch (e) {
        results.push({ name: label, url: detailUrl, width: w, height: h, error: String(e).slice(0, 160) });
      }
    }
    process.stdout.write(`  ✓ ${label} (${vps.length} 档)\n`);
  }

  // 侧栏场景 × tab
  for (const p of PAGES) {
    if (!target(p)) continue;
    const widths = p.tier ? TIER_WIDTHS : WIDTHS;
    const vps = vpsFor(widths);
    /* journey = 连线图，routing / governance / 默认 = 字段表；靠 localStorage 偏好驱动 */
    const flowView = p.url.startsWith('/admin/orchestrator')
      ? (p.name.includes('journey') ? 'graph' : 'table')
      : undefined;
    for (const { w, h } of vps) {
      curTag = `${p.name}@${w}`;
      try {
        const { stuck } = await gotoReady(page, p.url, w, h, flowView);
        const m = await page.evaluate(MEASURE);
        results.push({ name: p.name, url: p.url, width: w, height: h, stuckSkeleton: stuck, measure: m });
        if (!NO_SHOTS && (CUSTOM_VPS || SHOTS_ALL || w === 1440 || (p.tier && w === 3840))) {
          await page.screenshot({ path: `${SHOT_DIR}/${p.name}-${w}.jpg`, type: 'jpeg', quality: 70 });
        }
      } catch (e) {
        results.push({ name: p.name, url: p.url, width: w, height: h, error: String(e).slice(0, 160) });
      }
    }
    process.stdout.write(`  ✓ ${p.name} (${vps.length} 档)\n`);
  }

  // 二级详情（4 个视图）：先从列表页点行进深链，再按 1440 量
  const details = [];
  if (!ONLY) {
    const found = [
      await discoverDetail(page, '/admin/people', 'detail-user'),
      await discoverDetail(page, '/admin/learner-state', 'detail-learner'),
      await discoverDetail(page, '/admin/virtual-learners', 'detail-virtual'),
      await discoverDetail(page, '/admin/teaching-sessions', 'detail-session'),
    ].filter(Boolean);
    for (const d of found) {
      details.push(d);
      for (const { w, h } of vpsFor(TIER_WIDTHS)) {
        curTag = `${d.name}@${w}`;
        try {
          const { stuck } = await gotoReady(page, d.url, w, h);
          const m = await page.evaluate(MEASURE);
          results.push({ name: d.name, url: d.url, width: w, height: h, stuckSkeleton: stuck, measure: m });
          if (!NO_SHOTS && (CUSTOM_VPS || w === 1440)) {
            await page.screenshot({ path: `${SHOT_DIR}/${d.name}-${w}.jpg`, type: 'jpeg', quality: 70 });
          }
        } catch (e) {
          results.push({ name: d.name, url: d.url, width: w, height: h, error: String(e).slice(0, 160) });
        }
      }
    }
    // Skill 详情：旧 /admin/skills/:id 已重定向到 ?view=skill&id=，列表入口是按钮而非 <a>。
    // 点一次名称入口拿到真实 URL，再按档位量（避免巡检漏掉详情页）。
    // 首屏偶发 500 会让列表空掉，重载一次再试；仍失败才记错误。
    try {
      curTag = 'skill-design';
      let href = null;
      for (let attempt = 0; attempt < 2 && !href; attempt += 1) {
        await gotoReady(page, '/admin/skills?tab=run', 1440);
        href = await page.evaluate(() => {
          const a = document.querySelector('a[href*="/admin/skills?"]');
          return a ? a.getAttribute('href') : null;
        });
        if (!href) {
          const nameLink = page.locator('.sk-name-link').first();
          if (await nameLink.count()) {
            try {
              await nameLink.click();
              await page.waitForFunction(() => {
                const u = new URL(location.href);
                return u.pathname === '/admin/skills' && u.searchParams.get('view') === 'skill' && !!u.searchParams.get('id');
              }, null, { timeout: 8000 });
              href = await page.evaluate(() => location.pathname + location.search);
            } catch {
              href = null;
            }
          }
        }
        if (!href && attempt === 0) await sleep(1500);
      }
      if (href) {
        details.push({ name: 'skill-design', url: href });
        for (const { w, h } of vpsFor(TIER_WIDTHS)) {
          curTag = `skill-design@${w}`;
          try {
            const { stuck } = await gotoReady(page, href, w, h);
            const m = await page.evaluate(MEASURE);
            results.push({ name: 'skill-design', url: href, width: w, height: h, stuckSkeleton: stuck, measure: m });
            if (!NO_SHOTS && (CUSTOM_VPS || w === 1440)) {
              await page.screenshot({ path: `${SHOT_DIR}/skill-design-${w}.jpg`, type: 'jpeg', quality: 70 });
            }
          } catch (e) {
            results.push({ name: 'skill-design', url: href, width: w, height: h, error: String(e).slice(0, 160) });
          }
        }
      } else {
        results.push({ name: 'skill-design', url: '/admin/skills?view=skill&id=', width: 1440, error: '未找到 Skill 详情入口' });
      }
    } catch (e) {
      results.push({ name: 'skill-design', url: '/admin/skills?view=skill&id=', width: 1440, error: String(e).slice(0, 160) });
    }
  }

  await browser.close();

  /* ── 派生结论 ── */
  const ok = results.filter((r) => r.measure);
  // 跨档单调性：按 (页面, 选择器) 归集字号序列，找「更宽的档反而更小」
  const tierSeries = {};
  for (const r of ok) {
    for (const [sel, v] of Object.entries(r.measure.tiers || {})) {
      const key = `${r.name}|${sel}`;
      (tierSeries[key] ||= []).push({ width: r.width, px: parseFloat(v) });
    }
  }
  const tierViolations = [];
  for (const [key, series] of Object.entries(tierSeries)) {
    const s = series.sort((a, b) => a.width - b.width);
    for (let i = 1; i < s.length; i++) {
      if (s[i].px < s[i - 1].px) {
        const [page, sel] = key.split('|');
        tierViolations.push({ page, selector: sel, from: s[i - 1], to: s[i] });
      }
    }
  }

  const report = {
    date: DATE,
    dpr: DPR,
    widths: { all: WIDTHS, tier: TIER_WIDTHS, custom: CUSTOM_VPS },
    pages: results.map((r) => ({
      name: r.name, url: r.url, width: r.width, height: r.height ?? null, dpr: r.measure ? r.measure.dpr : null, error: r.error || null,
      stuckSkeleton: r.stuckSkeleton || false,
      docOver: r.measure ? r.measure.doc.over : null,
      overflowCount: r.measure ? r.measure.overflowCount : null,
      overflowEls: r.measure ? r.measure.overflowEls : null,
      clippedCount: r.measure ? r.measure.clippedCount : null,
      clipped: r.measure ? r.measure.clipped : null,
      under24Count: r.measure ? r.measure.under24Count : null,
      under24: r.measure ? r.measure.under24 : null,
      hoverRuleCount: r.measure ? r.measure.hoverRuleCount : null,
      hoverRules: r.measure ? r.measure.hoverRules : null,
      hoverHiddenEls: r.measure ? r.measure.hoverHiddenEls : null,
      kbUnreachableCount: r.measure ? r.measure.kbUnreachableCount : null,
      kbUnreachable: r.measure ? r.measure.kbUnreachable : null,
      fontTierCount: r.measure ? r.measure.fontTierCount : null,
      fontSizes: r.measure ? r.measure.fontSizes : null,
      cardPaddingKinds: r.measure ? r.measure.cardPaddingKinds : null,
      cardPaddings: r.measure ? r.measure.cardPaddings : null,
      radiusKinds: r.measure ? r.measure.radiusKinds : null,
      tableRows: r.measure ? r.measure.tableRows : null,
      narrowCols: r.measure ? r.measure.narrowCols : null,
      rolePx: r.measure ? r.measure.rolePx : null,
      offScaleTextSizes: r.measure ? r.measure.offScaleTextSizes : null,
      offScaleTextKinds: r.measure ? r.measure.offScaleTextKinds : null,
      displaySizes: r.measure ? r.measure.displaySizes : null,
      tiers: r.measure ? r.measure.tiers : null,
    })),
    tierViolations,
    consoleErrors: consoleErrors.slice(0, 60),
    failedRequests: failedRequests.slice(0, 60),
    details,
  };
  const file = `${RESULT_DIR}/audit-${DATE}@${DPR}x.json`;
  writeFileSync(file, JSON.stringify(report, null, 2), 'utf8');

  /* ── 控制台摘要 ── */
  console.log(`\n结果写入 ${file}`);
  const actualDpr = results.find((r) => r.measure?.dpr)?.measure.dpr;
  console.log(`DPR：${DPR}x（页面实际 ${actualDpr ?? '未知'}）`);
  const over = report.pages.filter((p) => p.docOver > 0);
  console.log(`横向溢出页：${over.length ? over.map((p) => `${p.name}@${p.width}(+${p.docOver})`).join(', ') : '无'}`);
  const clip = report.pages.filter((p) => p.clippedCount > 0);
  console.log(`裁切文本页：${clip.length ? clip.map((p) => `${p.name}@${p.width}(${p.clippedCount})`).join(', ') : '无'}`);
  const small = report.pages.filter((p) => p.under24Count > 0);
  console.log(`<24px 可点：${small.length ? small.map((p) => `${p.name}@${p.width}(${p.under24Count})`).join(', ') : '无'}`);
  const kb = report.pages.filter((p) => p.kbUnreachableCount > 0);
  console.log(`键盘不可达：${kb.length ? kb.map((p) => `${p.name}@${p.width}(${p.kbUnreachableCount})`).join(', ') : '无'}`);
  console.log(`档位非单调违规：${tierViolations.length} 条`);
  for (const v of tierViolations.slice(0, 20)) console.log(`  ${v.page} ${v.selector}: ${v.from.width}→${v.from.px}px 但 ${v.to.width}→${v.to.px}px`);
  const tiers3 = report.pages.filter((p) => p.fontTierCount > 3);
  console.log(`字号档 >3 的页：${tiers3.length} 个（最多 ${Math.max(0, ...tiers3.map((p) => p.fontTierCount))} 档）`);
  const rows = report.pages.filter((p) => p.tableRows && p.tableRows.under40 > 0);
  console.log(`表格行 <40px：${rows.length ? rows.map((p) => `${p.name}(${p.tableRows.min}px×${p.tableRows.under40})`).join(', ') : '无'}`);
  const off = report.pages.filter((p) => p.offScaleTextKinds > 0);
  console.log(`文本档合规：${off.length} 个页面×档位组合出现档外文本字号${off.length ? '（' + off.slice(0, 8).map((p) => `${p.name}@${p.width}(${p.offScaleTextKinds})`).join(', ') + '）' : ''}`);
  const maxOff = report.pages.reduce((a, p) => Math.max(a, p.offScaleTextKinds || 0), 0);
  console.log(`档外文本字号最多 ${maxOff} 种/页；展示型字号（> emphasis）不计入`);
  console.log(`控制台错误 ${report.consoleErrors.length} 条 / 失败请求 ${report.failedRequests.length} 条`);
  if (details.length) console.log(`二级详情已采集：${details.map((d) => d.name).join(', ')}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
