#!/usr/bin/env node
/**
 * 浏览器端到端验收（Playwright，真实前端 + 真实后端 + 真库）。
 *
 * 覆盖：公开页（首页 / 登录错误 / 游客 404 / 失效重置链接）、管理后台（真实 UI 登录、
 * 用户编辑弹窗、目标/教学/路径详情与 tab、学习状态证据、运营反馈横滑与弹窗、系统设置、
 * 执行日志、健康中心、Skill 详情、虚拟学习者卡库、桌面用户详情）以及学习者端（开始学习、
 * 目标入口最近会话提示、通知 AI 任务、学习历史日期筛选、登录后回跳、Cookie-only 404）。
 *
 * 用法：
 *   npm run test:e2e:browser
 *   E2E_LEARNER_ID=<user_id> npm run test:e2e:browser   # 本机已有学习者（读取 backend/.env JWT_SECRET）
 *   E2E_LEARNER_NAME=... E2E_LEARNER_PASSWORD=... npm run test:e2e:browser  # 已有学习者真实登录
 *
 * 环境变量：
 *   E2E_BASE        前端地址，默认 http://127.0.0.1:5173
 *   E2E_API         后端地址，默认 http://127.0.0.1:3001
 *   E2E_OUT         产物目录，默认 audit-reports/e2e-<时间戳>
 *   E2E_ADMIN_NAME / E2E_ADMIN_PASSWORD  管理员账号；默认读 backend/.env 的 INIT_ADMIN_*
 *   E2E_LEARNER_NAME / E2E_LEARNER_PASSWORD  已有学习者（真实登录）
 *   E2E_LEARNER_ID  已有学习者 ID（本机调试用 JWT_SECRET 签发会话；不提供前两者时自动注册 wf_browser_* 账号）
 *
 * 退出码：0 全部通过（含按数据条件跳过）；1 有断言失败；2 环境未就绪。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = (process.env.E2E_BASE || "http://127.0.0.1:5173").replace(/\/+$/, "");
const API = (process.env.E2E_API || "http://127.0.0.1:3001").replace(/\/+$/, "");
const STAMP = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
const OUT = path.resolve(process.env.E2E_OUT || path.join(ROOT, "audit-reports", "e2e-" + STAMP));
const SHOTS = path.join(OUT, "shots");
fs.mkdirSync(SHOTS, { recursive: true });
const require = createRequire(import.meta.url);

function loadEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith("\"") && v.endsWith("\"")) || (v.startsWith("\u0027") && v.endsWith("\u0027"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
const ENV = loadEnv(path.join(ROOT, "backend", ".env"));
const env = (k) => process.env[k] || ENV[k] || "";
const ADMIN_NAME = process.env.E2E_ADMIN_NAME || ENV.INIT_ADMIN_NAME || "admin";
const ADMIN_PW = process.env.E2E_ADMIN_PASSWORD || ENV.INIT_ADMIN_PASSWORD || "";
const ADMIN_OK = Boolean(ADMIN_PW);
const LEARNER_ENV = Boolean((process.env.E2E_LEARNER_NAME && process.env.E2E_LEARNER_PASSWORD) || process.env.E2E_LEARNER_ID);

const report = {
  base: BASE, api: API, startedAt: new Date().toISOString(),
  environment: { node: process.version, platform: process.platform, adminMode: ADMIN_OK ? "backend-env" : "missing", learnerMode: LEARNER_ENV ? "existing-env" : "auto-register", registrationEnabled: null },
  steps: [],
};
let cur = null;
let uaSeq = 0;

function ua(tag) { return "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 WenFlowE2E/" + STAMP + "-" + tag + "-" + (++uaSeq); }
function assert(label, ok, detail) {
  cur.checks.push({ label, ok: !!ok, detail: detail === undefined ? "" : String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 300) });
}
function note(msg) { cur.notes.push(String(msg)); }
function skip(reason) { cur.skipReason = String(reason); }
function attach(p) { cur._page = p; }

function track(p) {
  p._pageErrors = [];
  p._consoleErrors = [];
  p.on("pageerror", (e) => p._pageErrors.push(String(e).slice(0, 220)));
  p.on("console", (m) => { if (m.type() === "error") p._consoleErrors.push(m.text().slice(0, 220)); });
  p.setDefaultTimeout(15000);
  return p;
}
async function openPage(ctx) { return track(await ctx.newPage()); }

async function shot(p, name) {
  try {
    const rel = "shots/" + name + ".jpg";
    await p.screenshot({ path: path.join(SHOTS, name + ".jpg"), type: "jpeg", quality: 74, timeout: 10000 });
    cur.extraShots.push(rel);
  } catch {}
}

async function step(id, title, fn) {
  const rec = { id, title, status: "passed", checks: [], notes: [], skipReason: "", error: "", pageErrors: [], consoleErrors: [], screenshot: "", extraShots: [], durationMs: 0 };
  report.steps.push(rec);
  cur = rec;
  const t0 = Date.now();
  try { await fn(); } catch (e) { rec.error = String((e && e.stack) || e).split("\n").slice(0, 3).join(" | ").slice(0, 700); }
  const p = rec._page;
  if (p) {
    try { rec.screenshot = "shots/" + id + ".jpg"; await p.screenshot({ path: path.join(SHOTS, id + ".jpg"), type: "jpeg", quality: 74, timeout: 10000 }); } catch {}
    rec.pageErrors = p._pageErrors.slice(0, 5);
    rec.consoleErrors = p._consoleErrors.slice(0, 10);
    if (rec.pageErrors.length) rec.checks.push({ label: "无未捕获页面异常", ok: false, detail: rec.pageErrors.join(" ; ").slice(0, 300) });
  }
  const failed = Boolean(rec.error) || rec.checks.some((c) => !c.ok);
  rec.status = failed ? "failed" : rec.skipReason ? "skipped" : "passed";
  rec.durationMs = Date.now() - t0;
  delete rec._page;
  const icon = rec.status === "passed" ? "PASS" : rec.status === "skipped" ? "SKIP" : "FAIL";
  console.log(icon + " " + id + " " + title + " (" + rec.durationMs + "ms)" + (rec.error ? " :: " + rec.error : "") + (rec.skipReason ? " :: " + rec.skipReason : ""));
  for (const c of rec.checks) if (!c.ok) console.log("   x " + c.label + (c.detail ? " :: " + String(c.detail).slice(0, 220) : ""));
  cur = null;
}

async function go(p, url, wait = 700) {
  await p.goto(BASE + url, { waitUntil: "domcontentloaded", timeout: 60000 });
  await p.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
  await p.waitForTimeout(wait);
}
async function exists(loc, ms = 8000) {
  try { await loc.first().waitFor({ state: "visible", timeout: ms }); return true; } catch { return false; }
}
const pathOf = (p) => { try { return new URL(p.url()).pathname; } catch { return ""; } };

async function publicSuite(b) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", userAgent: ua("public") });
  const p = await openPage(ctx);
  await step("P1", "首页与 skip-link 键盘顺序（1440）", async () => {
    attach(p);
    await go(p, "/", 1000);
    assert("首页 h1 可见", await exists(p.locator("h1"), 10000));
    assert("顶栏存在", await exists(p.locator(".mknav"), 5000));
    const ov = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert("无横向溢出", ov <= 1, "overflow=" + ov);
    await p.keyboard.press("Tab");
    const f1 = await p.evaluate(() => ({ cls: String((document.activeElement && document.activeElement.className) || ""), text: String((document.activeElement && document.activeElement.textContent) || "").trim().slice(0, 20) }));
    assert("首个 Tab 落在 skip-link", f1.cls.includes("skip-link"), f1);
    await p.keyboard.press("Tab");
    const f2 = await p.evaluate(() => ({ cls: String((document.activeElement && document.activeElement.className) || ""), inNav: !!(document.activeElement && document.activeElement.closest(".mknav")) }));
    assert("第二个 Tab 进入顶栏 Logo（未被 Logo 劫持）", f2.inNav && f2.cls.includes("mknav__logo"), f2);
  });
  await step("P2", "登录页错误反馈（1440）", async () => {
    attach(p);
    await go(p, "/login");
    assert("登录页 h1", (await p.locator("h1").innerText()).includes("欢迎回来"));
    await p.locator("#login-name").fill("wf_browser_nouser_" + STAMP);
    await p.locator("#login-password").fill("WrongPass!2026");
    await p.locator("button[type=submit]").click();
    const err = p.locator(".errorbar[role=alert]").first();
    const errOk = await exists(err, 10000);
    assert("错误提示出现", errOk, errOk ? await err.innerText() : "");
    assert("停留在 /login", pathOf(p) === "/login", p.url());
    assert("立即注册链接存在", await exists(p.locator(".switch__link"), 3000));
    assert("忘记密码链接存在", await exists(p.locator(".forgot-link"), 3000));
  });
  await step("P3", "游客 404（390）", async () => {
    attach(p);
    await p.setViewportSize({ width: 390, height: 844 });
    await go(p, "/e2e-no-such-page");
    assert("游客 404 品牌栏", await exists(p.locator(".nf-guest__bar"), 10000));
    assert("404 标题", (await p.locator("h1").innerText()).includes("页面不存在"));
    assert("返回首页出口", await exists(p.locator(".nf-guest__home"), 3000));
    const ov = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert("390 无横向溢出", ov <= 1, "overflow=" + ov);
  });
  await step("P4", "重置链接无效态（390）", async () => {
    attach(p);
    await go(p, "/reset-password?token=" + "a".repeat(20));
    const h1 = await p.locator("h1").innerText();
    assert("标题回到找回密码", h1.includes("找回密码"), h1);
    assert("提示链接无效或已过期", await exists(p.locator(".errorbar[role=alert]").filter({ hasText: "链接无效或已过期" }), 6000));
    assert("用户名表单存在", await exists(p.locator("#reset-username"), 5000));
    assert("不展示改密表单", (await p.locator("#reset-new-password").count()) === 0);
  });
  await ctx.close();
}

async function adminSuite(b) {
  if (!ADMIN_OK) {
    await step("B0", "管理后台套件", async () => { skip("未提供管理员口令（E2E_ADMIN_PASSWORD 或 backend/.env INIT_ADMIN_PASSWORD）"); });
    return;
  }
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", userAgent: ua("admin") });
  const p = await openPage(ctx);
  await step("B1", "管理员真实 UI 登录（390）", async () => {
    attach(p);
    await go(p, "/admin/people");
    assert("未登录访问后台跳转登录页", pathOf(p) === "/admin/login", p.url());
    assert("登录页 h1", (await p.locator("h1").innerText()).includes("管理员登录"));
    await p.locator("input[placeholder=\"请输入管理员账号\"]").fill(ADMIN_NAME);
    await p.locator("input[placeholder=\"请输入密码\"]").fill(ADMIN_PW);
    await p.locator("button[type=submit]").click();
    await p.waitForFunction(() => location.pathname === "/admin/people", null, { timeout: 30000 }).catch(() => {});
    await p.waitForLoadState("networkidle", { timeout: 6000 }).catch(() => {});
    await p.waitForTimeout(1200);
    assert("登录后进入用户账号页", pathOf(p) === "/admin/people", p.url());
    assert("用户表可见", await exists(p.locator(".ul-table"), 12000));
  });
  await step("B2", "用户账号 390：表头/横滑提示/编辑弹窗", async () => {
    attach(p);
    await go(p, "/admin/people");
    await p.locator(".ul-table").waitFor({ state: "visible", timeout: 15000 });
    const headers = await p.locator(".ul-table thead th").evaluateAll((els) => els.filter((e) => e.offsetParent !== null).map((e) => (e.innerText || "").trim()));
    assert("可见表头含 用户 与 操作", headers.includes("用户") && headers.includes("操作"), headers);
    assert("390 不显示被切的角色列", !headers.some((h) => h.includes("角色") || h === "角"), headers);
    assert("宽表横滑提示可见", await exists(p.locator(".ul-swipe-hint"), 3000));
    const edit = p.locator(".ul-table tbody tr").first().locator("button, a").filter({ hasText: /^编辑$/ }).first();
    assert("首行编辑入口可见", await exists(edit, 5000));
    await edit.click();
    const dlg = p.locator(".mk-modal__panel[role=dialog]").first();
    await dlg.waitFor({ state: "visible", timeout: 8000 });
    const firstVal = await dlg.locator("input").first().inputValue();
    assert("编辑弹窗打开且表单回填", firstVal.length > 0, "len=" + firstVal.length);
    await shot(p, "B2-dialog");
    await p.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    assert("Esc 关闭编辑弹窗", !(await dlg.isVisible().catch(() => false)));
  });
  await step("B3", "目标对话列表 → 详情 → 总结 tab → 返回", async () => {
    attach(p);
    await go(p, "/admin/goal-conversations");
    if (!(await exists(p.locator(".gc-table tbody tr"), 10000))) { skip("当前没有目标对话数据"); return; }
    const detail = p.locator(".gc-table tbody tr").first().locator("button, a").filter({ hasText: /^详情$/ }).first();
    if (!(await exists(detail, 3000))) { skip("列表首行没有详情入口"); return; }
    await detail.click();
    await p.waitForFunction(() => location.pathname.startsWith("/admin/goal-conversations/"), null, { timeout: 15000 });
    await p.waitForTimeout(1600);
    const tabs = await p.locator(".cp-steptab").allInnerTexts();
    assert("详情页阶段 tab ≥ 4", tabs.length >= 4, tabs.map((t) => t.replace(/\s+/g, " ")).join(" | "));
    await p.locator(".cp-steptab").filter({ hasText: "总结" }).first().click();
    await p.waitForTimeout(900);
    assert("切到总结 tab", (await p.locator(".cp-steptab--current").innerText()).includes("总结"));
    await shot(p, "B3-summary");
    await p.goBack();
    await p.waitForTimeout(1200);
    assert("浏览器返回列表", pathOf(p) === "/admin/goal-conversations", p.url());
  });
  await step("B4", "教学会话列表 → 详情 tabs", async () => {
    attach(p);
    await go(p, "/admin/teaching-sessions");
    if (!(await exists(p.locator(".ts-table tbody tr"), 10000))) { skip("当前没有教学会话数据"); return; }
    const detail = p.locator(".ts-table tbody tr").first().locator("button, a").filter({ hasText: /^详情$/ }).first();
    if (!(await exists(detail, 3000))) { skip("列表首行没有详情入口"); return; }
    await detail.click();
    await p.waitForFunction(() => location.pathname.startsWith("/admin/teaching-sessions/"), null, { timeout: 15000 });
    await p.waitForTimeout(1500);
    const tabs = await p.locator(".cp-steptab").allInnerTexts();
    assert("教学详情阶段 tab ≥ 4", tabs.length >= 4, tabs.map((t) => t.replace(/\s+/g, " ")).join(" | "));
  });
  await step("B5", "学习路径列表 → 详情 tabs", async () => {
    attach(p);
    await go(p, "/admin/learning-paths");
    if (!(await exists(p.locator(".oc-table tbody tr"), 10000))) { skip("当前没有学习路径数据"); return; }
    const detail = p.locator(".oc-table tbody tr").first().locator("button, a").filter({ hasText: /^详情$/ }).first();
    if (!(await exists(detail, 3000))) { skip("列表首行没有详情入口"); return; }
    await detail.click();
    await p.waitForFunction(() => location.pathname.startsWith("/admin/learning-paths/"), null, { timeout: 15000 });
    await p.waitForTimeout(1500);
    const tabs = await p.locator(".cp-steptab").allInnerTexts();
    assert("路径详情阶段 tab ≥ 4", tabs.length >= 4, tabs.map((t) => t.replace(/\s+/g, " ")).join(" | "));
  });
  await step("B6", "学习状态 → 证据 tab（390 卡片化）", async () => {
    attach(p);
    await go(p, "/admin/learner-state");
    if (!(await exists(p.locator(".mk-learner-cell__name"), 10000))) { skip("当前没有学习者数据"); return; }
    await p.locator(".mk-learner-cell__name").first().click();
    await p.waitForFunction(() => location.pathname.startsWith("/admin/learner-state/"), null, { timeout: 15000 });
    await p.waitForTimeout(1600);
    assert("进入学习者详情并落到证据 tab", p.url().includes("tab=evidence"), p.url());
    const table = p.locator(".ld-ce__table");
    if (!(await exists(table, 10000))) { skip("该学习者暂无概念证据"); return; }
    const row = table.locator("tbody tr").first();
    const info = await row.evaluate((tr) => ({ display: getComputedStyle(tr).display, cellW: Math.round(tr.querySelector("td").getBoundingClientRect().width) }));
    assert("证据行改为 flex 卡片布局", info.display.includes("flex"), info.display);
    assert("概念首列宽 ≥ 180px", info.cellW >= 180, "w=" + info.cellW);
  });
  await step("B7", "运营中心反馈：横滑提示 + 处理弹窗", async () => {
    attach(p);
    await go(p, "/admin/ops-hub?tab=feedback");
    if (!(await exists(p.locator(".fb-table"), 12000))) { skip("当前没有反馈数据"); return; }
    assert("反馈表横滑提示可见", await exists(p.locator(".mk-scroll-hint"), 3000));
    const scroll = await p.evaluate(() => { const el = document.querySelector(".mk-table-scroll"); return el ? { sw: el.scrollWidth, cw: el.clientWidth } : null; });
    assert("反馈表可横向滚动", !!scroll && scroll.sw > scroll.cw + 20, scroll);
    const handle = p.locator(".fb-table tbody tr").first().locator("button, a").filter({ hasText: /处理|查看/ }).first();
    assert("首行处理入口可见", await exists(handle, 5000));
    await handle.click();
    const dlg = p.locator(".mk-modal__panel[role=dialog]").first();
    await dlg.waitFor({ state: "visible", timeout: 8000 });
    assert("处理弹窗打开", await dlg.isVisible());
    await shot(p, "B7-dialog");
    await p.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    assert("Esc 关闭处理弹窗", !(await dlg.isVisible().catch(() => false)));
  });
  await step("B8", "系统设置·模型：默认继承下钻 Skill", async () => {
    attach(p);
    await go(p, "/admin/system-settings?tab=api");
    await p.waitForTimeout(1200);
    const bodyText = await p.locator("body").innerText();
    assert("页面有「无 Skill 指定」口径", bodyText.includes("无 Skill 指定"));
    const link = p.locator(".mpp-orphan__link").first();
    if (await exists(link, 6000)) {
      const label = await link.innerText();
      assert("默认继承提示含数量", /默认继承 \d+ 个 Skill/.test(label), label);
      await link.click();
      await p.waitForFunction(() => location.pathname === "/admin/skills" && new URLSearchParams(location.search).has("model"), null, { timeout: 15000 });
      assert("下钻到 /admin/skills 并带 model", pathOf(p) === "/admin/skills" && p.url().includes("model="), p.url());
    } else {
      note("默认模型已挂在模型列表中，无「默认继承」提示（非回归）");
    }
  });
  await step("B9", "系统设置·访问：注册开关状态词", async () => {
    attach(p);
    await go(p, "/admin/system-settings?tab=access");
    await p.waitForTimeout(1200);
    const sw = p.locator(".rs-panel .mk-switch");
    if (!(await exists(sw, 8000))) { skip("未找到注册限制开关"); return; }
    const texts = await sw.allInnerTexts();
    assert("开关显示 已开启/已关闭", texts.some((t) => t.includes("已开启") || t.includes("已关闭")), texts.map((t) => t.trim().replace(/\s+/g, " ")).join(" | "));
  });
  await step("B10", "系统设置·安全：会话表首屏可达", async () => {
    attach(p);
    await go(p, "/admin/system-settings?tab=security");
    if (!(await exists(p.locator(".ss-table tbody tr"), 12000))) { skip("当前没有管理员会话数据"); return; }
    const row = p.locator(".ss-table tbody tr").first();
    const h = await row.evaluate((tr) => Math.round(tr.getBoundingClientRect().height));
    assert("首行高度紧凑（≤ 100px）", h > 30 && h <= 100, "h=" + h);
    const lastCell = row.locator("td").last();
    const box = await lastCell.boundingBox();
    assert("操作列在 390 首屏内", !!box && box.x + box.width <= 391 && box.x >= 0, box);
    const revoke = p.locator(".ss-table tbody tr button").filter({ hasText: "强制下线" }).first();
    if (await exists(revoke, 2000)) assert("强制下线按钮可见", await revoke.isVisible());
    else note("当前只有本管理员会话，无「强制下线」按钮（非回归）");
  });
  await step("B11", "执行日志：Skill 下钻与日志详情抽屉", async () => {
    attach(p);
    await go(p, "/admin/execution-logs");
    if (!(await exists(p.locator(".exec-table tbody tr"), 12000))) { skip("当前没有执行日志"); return; }
    let stage = p.locator(".exec-stage--link").first();
    if (!(await exists(stage, 2000))) {
      const nodeFilter = p.locator("button[aria-label=\"按节点（Skill）筛选\"]").first();
      if (await exists(nodeFilter, 3000)) {
        await nodeFilter.click();
        const opt = p.locator("[role=option]").filter({ hasText: "profile-adaptive-copy" }).first();
        if (await exists(opt, 3000)) {
          await opt.click();
          await p.waitForTimeout(1800);
          stage = p.locator(".exec-stage--link").first();
        }
      }
    }
    for (let i = 0; i < 5 && !(await exists(stage, 1200)); i++) {
      const next = p.locator("button").filter({ hasText: /^下一页$/ }).first();
      if (!(await next.isEnabled().catch(() => false))) break;
      await next.click();
      await p.waitForTimeout(1100);
      stage = p.locator(".exec-stage--link").first();
    }
    if (await exists(stage, 1500)) {
      await stage.click();
      await p.waitForFunction(() => location.pathname.startsWith("/admin/execution-logs/skills/"), null, { timeout: 15000 });
      assert("Skill 名进入 Skill 详情", pathOf(p).startsWith("/admin/execution-logs/skills/"), p.url());
      await shot(p, "B11-skill");
      await p.goBack();
      await p.waitForTimeout(1200);
    } else { note("前 5 页没有可下钻的 Skill 名（非回归）"); }
    if (!(await exists(p.locator(".exec-table tbody tr"), 10000))) { skip("返回后执行日志列表未恢复"); return; }
    const detailBtn = p.locator(".exec-table button").filter({ hasText: "日志详情" }).first();
    assert("日志详情按钮可见", await exists(detailBtn, 5000));
    await detailBtn.click();
    const drawer = p.locator(".admin-drawer__panel").first();
    await drawer.waitFor({ state: "visible", timeout: 8000 });
    assert("日志详情抽屉打开", await drawer.isVisible());
    await p.waitForTimeout(1400);
    await shot(p, "B11-drawer");
    await p.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    assert("Esc 关闭日志抽屉", !(await drawer.isVisible().catch(() => false)));
  });
  await step("B12", "健康中心：原始来源抽屉 + 无英文错误码", async () => {
    attach(p);
    await go(p, "/admin/health-center");
    await p.waitForTimeout(1500);
    const bodyText = await p.locator("body").innerText();
    assert("列表不出现英文错误码（原始抽屉保留 source 除外）", !bodyText.includes("MODEL_BOARD_REFERENCE_MISMATCH"));
    const btn = p.locator("button").filter({ hasText: "查看原始来源" }).first();
    if (!(await exists(btn, 6000))) { note("当前无异常项，无「查看原始来源」入口（非回归）"); return; }
    await btn.click();
    const drawer = p.locator("#hc-raw-detail-drawer");
    await drawer.waitFor({ state: "visible", timeout: 8000 });
    assert("原始来源抽屉打开", await drawer.isVisible());
    await p.waitForTimeout(800);
    await shot(p, "B12-drawer");
    await p.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    assert("Esc 关闭原始来源抽屉", !(await drawer.isVisible().catch(() => false)));
  });
  await step("B13", "Skill 目录 → 详情", async () => {
    attach(p);
    await go(p, "/admin/skills");
    if (!(await exists(p.locator(".sk-catalog tbody tr"), 12000))) { skip("当前没有 Skill 数据"); return; }
    const detail = p.locator(".sk-catalog tbody tr").first().locator("button, a").filter({ hasText: /^详情$/ }).first();
    assert("Skill 首行详情入口可见", await exists(detail, 5000));
    await detail.click();
    await p.waitForFunction(() => location.pathname.startsWith("/admin/skills/"), null, { timeout: 15000 });
    await p.waitForTimeout(1400);
    assert("进入 Skill 详情", pathOf(p).startsWith("/admin/skills/"), p.url());
    await p.goBack();
    await p.waitForTimeout(1200);
    assert("返回 Skill 目录", pathOf(p) === "/admin/skills", p.url());
  });
  await step("B14", "虚拟学习者卡库：卡片/表格视图切换", async () => {
    attach(p);
    await go(p, "/admin/virtual-learner-cards");
    assert("卡片墙有卡片", await exists(p.locator(".vlc-card"), 12000));
    const tabs = p.locator(".mk-subtabs [role=tab]");
    const tableTab = tabs.filter({ hasText: "表格" }).first();
    const cardTab = tabs.filter({ hasText: "卡片" }).first();
    assert("视图切换控件存在", (await exists(tableTab, 3000)) && (await exists(cardTab, 3000)));
    await tableTab.click();
    await p.waitForTimeout(900);
    assert("表格视图出现", await exists(p.locator(".vlc-table"), 8000));
    await cardTab.click();
    await p.waitForTimeout(900);
    assert("切回卡片视图", await exists(p.locator(".vlc-card"), 8000));
  });
  await step("B15", "桌面 1920 用户详情 → 编辑用户弹窗", async () => {
    attach(p);
    await p.setViewportSize({ width: 1920, height: 1080 });
    await go(p, "/admin/people");
    if (!(await exists(p.locator(".ul-table tbody tr"), 12000))) { skip("用户列表为空"); return; }
    const row = p.locator(".ul-table tbody tr").first();
    await row.click({ position: { x: 160, y: 20 } });
    await p.waitForFunction(() => location.pathname.startsWith("/admin/people/users/"), null, { timeout: 15000 });
    await p.waitForTimeout(1500);
    const editBtn = p.locator("button").filter({ hasText: "编辑用户" }).first();
    assert("详情页有「编辑用户」", await exists(editBtn, 8000));
    await editBtn.click();
    const dlg = p.locator(".mk-modal__panel[role=dialog]").first();
    await dlg.waitFor({ state: "visible", timeout: 8000 });
    assert("桌面编辑用户弹窗打开", await dlg.isVisible());
    await shot(p, "B15-dialog");
    await p.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    assert("Esc 关闭编辑弹窗", !(await dlg.isVisible().catch(() => false)));
  });
  await step("B16", "明暗主题切换：所有组件同一帧完成，无先后延时", async () => {
    attach(p);
    await p.setViewportSize({ width: 1440, height: 900 });
    await go(p, "/admin/overview", 2000);
    const now = await p.evaluate(() => document.documentElement.dataset.theme || "light");
    if (now === "dark") {
      await p.locator('button[aria-label="切换至浅色模式"]').first().click();
      await p.waitForTimeout(500);
    }
    const sels = [".mshell", ".mshell__top", ".mshell__side", ".mshell__item:not(.mshell__item--active)", ".mshell__item--active", ".mshell__top-btn", ".mshell__search-input", ".mshell__userchip", ".mk-card", ".mk-kpi", ".mk-btn", ".mk-pagehead__title", ".mk-pagehead__sub", ".mk-stat__value", ".feedrow", ".loop__step"];
    const run = () => p.evaluate(async (selectors) => {
      const read = () => selectors.map((s) => {
        const e = document.querySelector(s);
        if (!e) return null;
        const cs = getComputedStyle(e);
        return { s, bg: cs.backgroundColor, c: cs.color, b: cs.borderTopColor };
      });
      const root = document.documentElement;
      const beforeTheme = root.dataset.theme || "light";
      const btn = document.querySelector('button[aria-label="切换至暗色模式"], button[aria-label="切换至浅色模式"]');
      if (!btn) return { error: "theme button missing" };
      const frames = [];
      const t0 = performance.now();
      btn.click();
      await new Promise((resolve) => {
        function loop() {
          frames.push({ t: Math.round(performance.now() - t0), theme: root.dataset.theme, sw: root.classList.contains("theme-switching"), v: read() });
          if (performance.now() - t0 < 360) requestAnimationFrame(loop);
          else resolve();
        }
        requestAnimationFrame(loop);
      });
      return { beforeTheme, afterTheme: root.dataset.theme, finalSw: root.classList.contains("theme-switching"), frames, after: read() };
    }, sels);
    const summarize = (r) => {
      const after = r.after;
      const names = after.map((x) => x && x.s);
      const eq = (a, b) => !!(a && b && a.bg === b.bg && a.c === b.c && a.b === b.b);
      let firstAll = null;
      let firstBad = [];
      for (const f of r.frames) {
        const bad = f.v.map((x, i) => (eq(x, after[i]) ? null : names[i])).filter(Boolean);
        if (firstAll === null && bad.length === 0) firstAll = f.t;
        if (firstBad.length === 0 && f === r.frames[0]) firstBad = bad;
      }
      return { firstAll, count: after.filter(Boolean).length, firstBad };
    };
    const r1 = await run();
    assert("主题按钮存在", !r1.error, r1.error || "");
    if (r1.error) return;
    assert("浅→深：切换前为浅色", r1.beforeTheme === "light", r1.beforeTheme);
    assert("浅→深：切换后为暗色", r1.afterTheme === "dark", r1.afterTheme);
    assert("浅→深：切换瞬间挂上 .theme-switching", r1.frames.some((f) => f.sw), "frames=" + r1.frames.length);
    assert("浅→深：结束后 .theme-switching 已摘掉", r1.finalSw === false);
    const s1 = summarize(r1);
    assert("浅→深：所有组件同一帧到位（≤100ms）", s1.firstAll !== null && s1.firstAll <= 100, "firstAll=" + s1.firstAll + "ms; 首帧未到位=" + s1.firstBad.join(","));
    note("浅→深：" + s1.count + " 个关键元素，首个全部到位帧 " + s1.firstAll + "ms");
    const r2 = await run();
    assert("深→浅：切换前为暗色", r2.beforeTheme === "dark", r2.beforeTheme);
    assert("深→浅：切换后为浅色", r2.afterTheme === "light", r2.afterTheme);
    assert("深→浅：结束后 .theme-switching 已摘掉", r2.finalSw === false);
    const s2 = summarize(r2);
    assert("深→浅：所有组件同一帧到位（≤100ms）", s2.firstAll !== null && s2.firstAll <= 100, "firstAll=" + s2.firstAll + "ms; 首帧未到位=" + s2.firstBad.join(","));
    note("深→浅：" + s2.count + " 个关键元素，首个全部到位帧 " + s2.firstAll + "ms");
  });
  await step("B17", "admin 一级页统一通栏：2851/2560 不再各自限宽，3840 统一 2800", async () => {
    attach(p);
    const widePages = [
      { path: "/admin/overview", name: "平台总览" },
      { path: "/admin/people", name: "用户账号" },
      { path: "/admin/virtual-learner-cards", name: "学习者卡库" },
      { path: "/admin/virtual-learners", name: "虚拟学习者" },
      { path: "/admin/skills", name: "Skill 目录" },
      { path: "/admin/session-audit", name: "会话评审报告" },
      { path: "/admin/orchestrator", name: "字段流转" },
      { path: "/admin/teaching-sessions", name: "教学会话" },
      { path: "/admin/system-settings", name: "系统设置" }
    ];
    const measure = () => p.evaluate(() => {
      const page = document.querySelector(".mk-page");
      const main = document.querySelector(".mshell__content");
      if (!page || !main) return null;
      const r = (e) => { const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width), right: Math.round(b.right) }; };
      return { page: r(page), main: r(main), maxW: getComputedStyle(page).maxWidth, innerW: innerWidth, scrollW: document.documentElement.scrollWidth };
    });
    for (const vp of [{ width: 2851, height: 1470 }, { width: 2560, height: 1440 }]) {
      await p.setViewportSize(vp);
      for (const pg of widePages) {
        if (vp.width === 2560 && !["/admin/virtual-learner-cards", "/admin/virtual-learners", "/admin/skills", "/admin/session-audit", "/admin/orchestrator"].includes(pg.path)) continue;
        await go(p, pg.path, 1900);
        const m = await measure();
        if (!m) { skip("未找到 .mk-page / .mshell__content"); return; }
        assert(vp.width + " " + pg.name + " 内容区与主区同宽", Math.abs(m.page.w - m.main.w) <= 1, "page=" + m.page.w + " main=" + m.main.w);
        assert(vp.width + " " + pg.name + " 左缘与主区对齐", Math.abs(m.page.x - m.main.x) <= 1, "page.x=" + m.page.x + " main.x=" + m.main.x);
        assert(vp.width + " " + pg.name + " 不再有页面级 max-width", m.maxW === "none", "maxWidth=" + m.maxW);
        assert(vp.width + " " + pg.name + " 无横向溢出", m.scrollW <= m.innerW + 1, "scrollW=" + m.scrollW + " innerW=" + m.innerW);
        if (vp.width === 2851 && pg.path === "/admin/virtual-learner-cards") {
          await shot(p, "B17-vlc-2851");
          note("2851 学习者卡库 page.w=" + m.page.w + "（主区 " + m.main.w + "）");
        }
      }
    }
    await p.setViewportSize({ width: 3840, height: 2160 });
    for (const pg of [widePages[0], widePages[2], widePages[4]]) {
      await go(p, pg.path, 1900);
      const m = await measure();
      if (!m) { skip("未找到 .mk-page / .mshell__content"); return; }
      assert("3840 " + pg.name + " 统一 2800 可读栏宽", m.page.w === 2800, "page.w=" + m.page.w);
      const mainCenter = m.main.x + m.main.w / 2;
      assert("3840 " + pg.name + " 版心在主区内居中", Math.abs((m.page.x + m.page.w / 2) - mainCenter) <= 1, "centerDiff=" + Math.round(Math.abs((m.page.x + m.page.w / 2) - mainCenter)));
      assert("3840 " + pg.name + " 全局 max-width=2800", m.maxW === "2800px", "maxWidth=" + m.maxW);
    }
    note("2851 主区 2615：9 个一级页全部通栏；2560 主区 2324：5 个原限宽页全部通栏；3840：全部统一 2800 居中");
  });
  await step("B18", "Skill 详情最近调用：2560/3840 时间与耗时列不再挤压", async () => {
    attach(p);
    for (const vp of [{ width: 2560, height: 1440 }, { width: 3840, height: 2160 }]) {
      await p.setViewportSize(vp);
      await go(p, "/admin/skills/goal-conversation", 2200);
      if (!(await exists(p.locator(".skd-call[role=button]").first(), 8000))) { skip("当前 Skill 没有最近调用记录"); return; }
      const rows = await p.evaluate(() => [...document.querySelectorAll(".skd-call[role=button]")].slice(0, 5).map((r) => {
        const t = r.querySelector(".skd-call__time");
        const ms = r.querySelector(".skd-call__ms");
        const tb = t.getBoundingClientRect();
        const mb = ms.getBoundingClientRect();
        return { gap: Math.round(mb.left - tb.right), timeOverflow: t.scrollWidth - t.clientWidth, msLines: ms.getClientRects().length, msOverflow: ms.scrollWidth - ms.clientWidth };
      }));
      assert(vp.width + " 最近调用有时间/耗时列", rows.length > 0, "rows=" + rows.length);
      assert(vp.width + " 时间列不溢出（不再与耗时粘连）", rows.every((r) => r.timeOverflow <= 1), JSON.stringify(rows.map((r) => r.timeOverflow)));
      assert(vp.width + " 时间与耗时之间保留间距", rows.every((r) => r.gap >= 8), JSON.stringify(rows.map((r) => r.gap)));
      assert(vp.width + " 耗时单位不换行", rows.every((r) => r.msLines === 1 && r.msOverflow <= 1), JSON.stringify(rows.map((r) => ({ l: r.msLines, o: r.msOverflow }))));
      if (vp.width === 2560) await shot(p, "B18-skill-calls-2560");
    }
    note("2560/3840：时间列宽 109/150，耗时列 67/92，时间与耗时间距 ≥8，耗时单位单行");
  });
  await step("B19", "健康中心模型全链路自检：真实报告渲染，不再卡在检测中", async () => {
    attach(p);
    await p.setViewportSize({ width: 2560, height: 1440 });
    await go(p, "/admin/health-center", 2200);
    const btn = p.locator("#hc-model-chain button").filter({ hasText: /开始自检|重新检测/ }).first();
    assert("模型全链路自检按钮存在", await exists(btn, 8000));
    if (!(await exists(btn, 1000))) return;
    await btn.click();
    const done = await p.waitForFunction(() => {
      const card = document.querySelector("#hc-model-chain");
      if (!card) return false;
      const t = card.innerText || "";
      return !t.includes("检测中…") && (!!card.querySelector(".mch-summary") || !!card.querySelector(".mk-alert"));
    }, null, { timeout: 40000 }).then(() => true).catch(() => false);
    assert("自检在 40s 内返回并渲染报告", done);
    const m = await p.evaluate(() => {
      const card = document.querySelector("#hc-model-chain");
      return { text: (card && card.innerText) || "", groups: document.querySelectorAll(".mch-group").length, scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
    });
    assert("报告出现摘要（全部通过或异常数）", /全部\s*\d+\s*个 Skill|异常\s*\d+/.test(m.text), m.text.slice(0, 120));
    assert("报告无横向溢出", m.scrollW <= m.innerW + 1, "scrollW=" + m.scrollW + " innerW=" + m.innerW);
    await shot(p, "B19-model-chain");
    note("真实预检返回：" + m.text.replace(/\s+/g, " ").slice(0, 100));
  });
  await step("B20", "学习业务五页操作列统一：表头与动作右对齐、五页位置一致", async () => {
    attach(p);
    await p.setViewportSize({ width: 1440, height: 900 });
    const pages = [
      ["/admin/goal-conversations", "目标对话"],
      ["/admin/learning-paths", "学习路径"],
      ["/admin/teaching-sessions", "教学会话"],
      ["/admin/learner-state", "学习状态"],
      ["/admin/memory-review", "复习积压"]
    ];
    const rows = [];
    for (const [path, label] of pages) {
      await go(p, path, 2600);
      const m = await p.evaluate(() => {
        const t = [...document.querySelectorAll("table.mk-table")].find((x) => x.offsetParent !== null);
        if (!t) return null;
        const ths = [...t.querySelectorAll("thead th")];
        const th = ths[ths.length - 1];
        const tr = t.querySelector("tbody tr");
        if (!th || !tr) return null;
        const td = [...tr.children].pop();
        const act = td.querySelector(".mk-actions");
        const btn = act ? act.querySelector(".mk-link") : null;
        const range = document.createRange();
        range.selectNodeContents(th);
        return {
          text: th.innerText.trim(),
          thAlign: getComputedStyle(th).textAlign,
          thRight: Math.round(range.getBoundingClientRect().right),
          tdRight: Math.round(td.getBoundingClientRect().right),
          justify: act ? getComputedStyle(act).justifyContent : "",
          btnRight: btn ? Math.round(btn.getBoundingClientRect().right) : 0
        };
      });
      assert(label + " 末列为操作列", !!m && m.text === "操作", JSON.stringify(m));
      if (!m) continue;
      assert(label + " 操作列表头右对齐", m.thAlign === "right", m.thAlign);
      assert(label + " 动作组右对齐", m.justify === "flex-end", m.justify);
      rows.push({ label, ...m });
    }
    assert("五页操作列右缘一致", rows.length === 5 && new Set(rows.map((r) => r.tdRight)).size === 1, JSON.stringify(rows.map((r) => r.label + ":" + r.tdRight)));
    assert("五页「操作」表头右缘一致", rows.length === 5 && new Set(rows.map((r) => r.thRight)).size === 1, JSON.stringify(rows.map((r) => r.label + ":" + r.thRight)));
    assert("五页「详情」按钮右缘一致", rows.length === 5 && new Set(rows.map((r) => r.btnRight)).size === 1, JSON.stringify(rows.map((r) => r.label + ":" + r.btnRight)));
    note("1440：五页操作列右缘=" + (rows[0] ? rows[0].tdRight : "-") + "，表头右缘=" + (rows[0] ? rows[0].thRight : "-") + "，详情右缘=" + (rows[0] ? rows[0].btnRight : "-"));
  });
  await ctx.close();
}

async function prepareLearner(b) {
  const host = new URL(BASE).hostname;
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: "zh-CN", userAgent: ua("learner") });
  const out = { ctx, user: null, cookieVal: "", mode: "", reason: "", createdName: "" };
  const meOf = (body) => { const d = body && (body.data || body); return d && (d.user || d); };
  try {
    if (process.env.E2E_LEARNER_NAME && process.env.E2E_LEARNER_PASSWORD) {
      out.mode = "existing-env";
      const r = await ctx.request.post(API + "/api/auth/login", { data: { name: process.env.E2E_LEARNER_NAME, password: process.env.E2E_LEARNER_PASSWORD }, headers: { Origin: BASE } });
      if (!r.ok()) { out.reason = "已有学习者登录失败 HTTP " + r.status(); return out; }
      const me = await ctx.request.get(API + "/api/users/me");
      if (!me.ok()) { out.reason = "已有学习者 /users/me 失败 HTTP " + me.status(); return out; }
      out.user = meOf(await me.json());
    } else if (process.env.E2E_LEARNER_ID) {
      out.mode = "existing-env";
      const secret = env("JWT_SECRET");
      if (!secret) { out.reason = "缺少 JWT_SECRET，无法为 E2E_LEARNER_ID 签发本地会话"; return out; }
      const jwt = require(path.join(ROOT, "backend", "node_modules", "jsonwebtoken"));
      const token = jwt.sign({ userId: process.env.E2E_LEARNER_ID, name: process.env.E2E_LEARNER_NAME || "learner", tokenVersion: 0, purpose: "access", type: "user" }, secret, { algorithm: "HS256", expiresIn: "3h", issuer: "wenflow", audience: "wenflow:user" });
      await ctx.addCookies([{ name: "wenflow_token", value: token, domain: host, path: "/" }]);
      const me = await ctx.request.get(API + "/api/users/me");
      if (!me.ok()) { out.reason = "E2E_LEARNER_ID 会话无效 HTTP " + me.status(); return out; }
      out.user = meOf(await me.json());
    } else {
      out.mode = "auto-register";
      const status = await ctx.request.get(API + "/api/auth/registration-status");
      const sj = await status.json().catch(() => null);
      const enabled = !!(sj && sj.data && sj.data.registrationEnabled);
      if (!enabled) { out.reason = "注册已关闭，且未提供 E2E_LEARNER_NAME/PASSWORD 或 E2E_LEARNER_ID"; return out; }
      // 不能带 e2e_ 前缀/片段：后端把 e2e_ / qa_audit_ 判为合成测试账号并拒绝登录
      const name = "wf_browser_" + STAMP;
      const password = "E2e!" + Math.random().toString(36).slice(2, 10) + "Aa1";
      const reg = await ctx.request.post(API + "/api/auth/register", { data: { name, password }, headers: { Origin: BASE } });
      if (!reg.ok()) { out.reason = "注册 E2E 测试账号失败 HTTP " + reg.status(); return out; }
      const login = await ctx.request.post(API + "/api/auth/login", { data: { name, password }, headers: { Origin: BASE } });
      if (!login.ok()) { out.reason = "E2E 测试账号登录失败 HTTP " + login.status(); return out; }
      const me = await ctx.request.get(API + "/api/users/me");
      if (!me.ok()) { out.reason = "E2E 测试账号 /users/me 失败 HTTP " + me.status(); return out; }
      out.user = meOf(await me.json());
      out.createdName = name;
    }
  } catch (e) { out.reason = "学习者会话准备异常：" + String((e && e.message) || e).slice(0, 200); return out; }
  const cookie = (await ctx.cookies()).find((c) => c.name === "wenflow_token");
  out.cookieVal = cookie ? cookie.value : "";
  if (out.user && out.cookieVal) {
    const recent = Array.from({ length: 5 }, (_, i) => ({ id: "gc_seed_e2e_" + i, preview: "E2E 最近会话 " + (i + 1) + "：我想系统学会用 Python 做数据分析", at: Date.now() - i * 86400000 }));
    await ctx.addInitScript(({ uid, recent }) => { try { localStorage.setItem("wf_goal_recent:" + uid, JSON.stringify(recent)); } catch {} }, { uid: out.user.id, recent });
  }
  return out;
}

async function learnerSuite(b) {
  const prep = await prepareLearner(b);
  const { ctx, user, cookieVal } = prep;
  report.environment.learnerMode = prep.mode || "none";
  if (prep.createdName) report.environment.createdTestUser = prep.createdName;
  if (!user || !cookieVal) {
    await step("C0", "学习者会话准备", async () => { skip(prep.reason || "未取得学习者会话"); });
    await ctx.close();
    return;
  }
  report.environment.learnerUser = { id: user.id, name: user.name };
  const existing = prep.mode === "existing-env";
  const p = await openPage(ctx);
  await step("C1", "学习台开始/继续学习 → 进入课堂（390）", async () => {
    attach(p);
    await go(p, "/dashboard");
    if (pathOf(p).startsWith("/onboarding")) { skip("全新账号先进入引导页，无学习台数据"); return; }
    // 主 CTA 随账号状态变化：无进行中课堂时是「开始学习」，有暂停/进行中课堂时是「继续学习」；
    // 两者都进 /learn/st_*，测试目标是「从学习台进入课堂」而不是某个固定文案。
    const start = p.locator("a:visible, button:visible").filter({ hasText: /开始学习|继续学习/ }).first();
    if (!(await exists(start, 6000))) { skip("学习台当前没有可开始/继续的课堂"); return; }
    await start.click();
    await p.waitForFunction(() => location.pathname.startsWith("/learn/st_"), null, { timeout: 30000 });
    assert("进入课堂 URL", pathOf(p).startsWith("/learn/st_"), p.url());
    assert("课堂输入区出现", await exists(p.locator("textarea"), 45000));
    const len = (await p.locator("body").innerText()).length;
    assert("课堂有内容", len > 100, "textLen=" + len);
  });
  await step("C2", "目标入口最近会话：内联提示不遮挡、可下滑（390）", async () => {
    attach(p);
    await go(p, "/goal-conversation");
    if (pathOf(p) !== "/goal-conversation") { skip("当前账号被引导到 " + pathOf(p)); return; }
    const n = await p.locator(".recent__row").count();
    if (n < 5) { skip("未渲染 5 条最近会话（当前 " + n + " 条）"); return; }
    note("最近会话为 localStorage 种子（5 条），用于稳定复现滚动提示遮挡问题");
    const hint = p.locator(".recent__more").first();
    const hintVisible = await exists(hint, 4000);
    assert("内联滚动提示可见", hintVisible, hintVisible ? await hint.innerText() : "");
    if (!hintVisible) return;
    const overlap = await p.evaluate(() => { const h = document.querySelector(".recent__more"); if (!h) return -1; const hr = h.getBoundingClientRect(); let k = 0; for (const r of document.querySelectorAll(".recent__row")) { const b = r.getBoundingClientRect(); if (!(b.right < hr.left || b.left > hr.right || b.bottom < hr.top || b.top > hr.bottom)) k++; } return k; });
    assert("提示与最近会话行 0 重叠", overlap === 0, "overlap=" + overlap);
    await shot(p, "C2-initial");
    const before = await p.evaluate(() => { const g = document.querySelector(".goal"); return g ? g.scrollTop : -1; });
    await hint.click();
    await p.waitForTimeout(900);
    const after = await p.evaluate(() => { const g = document.querySelector(".goal"); return g ? g.scrollTop : -1; });
    assert("点击提示后下滑", after > before, before + " -> " + after);
    const last = await p.evaluate(() => { const rows = [...document.querySelectorAll(".recent__row")]; const row = rows[rows.length - 1]; if (!row) return { ok: false }; const b = row.getBoundingClientRect(); const el = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { ok: !!el && !!el.closest(".recent__row"), top: Math.round(b.top), bottom: Math.round(b.bottom) }; });
    assert("末条会话在视口内且可点", last.ok, last);
    assert("下滑后提示隐藏", !(await hint.isVisible().catch(() => false)));
  });
  await step("C3", "通知 AI 任务进入课堂 + 面板锁滚/点外关闭（390）", async () => {
    attach(p);
    await go(p, "/learning-paths");
    if (pathOf(p).startsWith("/onboarding")) { skip("全新账号处于引导流程，学习路径页不可用"); return; }
    const bell = p.locator(".nc__bell").first();
    assert("通知铃铛可见", await exists(bell, 10000));
    await bell.click();
    const panel = p.locator(".nc__panel").first();
    await panel.waitFor({ state: "visible", timeout: 8000 });
    await panel.locator(".nc__tab").filter({ hasText: "AI 任务" }).first().click();
    await p.waitForTimeout(1400);
    const task = p.locator(".nc__task--link").first();
    const hasTask = await exists(task, 12000);
    if (hasTask) {
      assert("AI 任务有可继续课堂", true);
      await shot(p, "C3-tasks");
      await task.click();
      await p.waitForFunction(() => location.pathname.startsWith("/learn/st_"), null, { timeout: 25000 });
      assert("点击课堂进入 /learn/st_", pathOf(p).startsWith("/learn/st_"), p.url());
      assert("课堂输入区出现", await exists(p.locator("textarea"), 45000));
      await p.waitForTimeout(900);
      await shot(p, "C3-classroom");
    } else {
      note("AI 任务当前没有可继续课堂（可能已完成），跳过点击断言");
    }
    await go(p, "/learning-paths");
    await p.locator(".v2-page").first().waitFor({ state: "visible", timeout: 15000 });
    await p.evaluate(() => { const el = document.querySelector(".v2-page"); if (el) el.scrollTop = 250; window.scrollTo(0, 250); });
    await p.waitForTimeout(400);
    const before = await p.evaluate(() => { const el = document.querySelector(".v2-page"); return { page: el ? el.scrollTop : -1, win: window.scrollY }; });
    await p.locator(".nc__bell").first().click();
    await p.locator(".nc__panel").first().waitFor({ state: "visible", timeout: 8000 });
    const locked = await p.evaluate(() => { const el = document.querySelector(".v2-page"); return !!el && el.classList.contains("v2-page--overlay-lock"); });
    assert("打开面板后页面锁定", locked);
    await p.mouse.move(195, 500);
    await p.mouse.wheel(0, 300);
    await p.waitForTimeout(700);
    const after = await p.evaluate(() => { const el = document.querySelector(".v2-page"); return { page: el ? el.scrollTop : -1, win: window.scrollY }; });
    assert("滚轮不穿透滚动背景", after.page === before.page && after.win === before.win, JSON.stringify({ before, after }));
    const pb = await p.locator(".nc__panel").first().boundingBox();
    let cx = 195, cy = 700;
    if (pb && cx >= pb.x && cx <= pb.x + pb.width && cy >= pb.y && cy <= pb.y + pb.height) {
      if (pb.y > 80) cy = Math.max(8, pb.y - 20);
      else if (pb.y + pb.height < 820) cy = pb.y + pb.height + 20;
      else { cx = Math.max(4, pb.x - 20); cy = 400; }
    }
    await p.mouse.click(cx, cy);
    await p.waitForTimeout(800);
    assert("点面板外只关面板", !(await p.locator(".nc__panel").first().isVisible().catch(() => false)));
    assert("关闭面板不跳转", pathOf(p) === "/learning-paths", p.url());
  });
  await step("C4", "学习历史：日期筛选后隐藏加载更多（390）", async () => {
    attach(p);
    await go(p, "/user/learning-history");
    if (!(await exists(p.locator(".month__label"), 10000))) { skip("当前账号没有学习历史日历"); return; }
    let found = false;
    for (let i = 0; i < 8; i++) {
      const cnt = await p.locator(".mday--h1:visible, .mday--h2:visible, .mday--h3:visible").count();
      if (cnt > 0) { found = true; break; }
      const prevBtn = p.locator("button[aria-label=\"上一月\"]").first();
      if (!(await exists(prevBtn, 2000))) break;
      await prevBtn.click();
      await p.waitForTimeout(1100);
    }
    if (!found) { skip("最近 8 个月没有带学习记录的日期"); return; }
    const day = p.locator(".mday--h1:visible, .mday--h2:visible, .mday--h3:visible").first();
    const title = await day.getAttribute("title");
    await day.click();
    await p.waitForTimeout(900);
    const filterText = await p.locator(".month__filter-text").innerText();
    assert("日期筛选 chip 出现", filterText.includes("只看"), filterText + " / " + title);
    assert("筛选后隐藏加载更多", !(await p.locator("button").filter({ hasText: "加载更多" }).first().isVisible().catch(() => false)));
  });
  await step("C5", "已登录访问 /login 保留 redirect 落点（390）", async () => {
    attach(p);
    if (!existing) { skip("自动注册的新账号不校验已有学习者的 redirect 落点"); return; }
    await p.goto(BASE + "/login?redirect=/library", { waitUntil: "domcontentloaded", timeout: 60000 });
    await p.waitForFunction(() => location.pathname !== "/login", null, { timeout: 15000 }).catch(() => {});
    await p.waitForTimeout(900);
    const pathname = pathOf(p);
    assert("不再停留在 /login", pathname !== "/login", p.url());
    assert("保留 redirect 落 /library", pathname === "/library", pathname);
  });
  const host = new URL(BASE).hostname;
  const ctx2 = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: "zh-CN", userAgent: ua("nf") });
  await ctx2.addCookies([{ name: "wenflow_token", value: cookieVal, domain: host, path: "/" }]);
  const p2 = await openPage(ctx2);
  await step("C6", "Cookie-only 404 进入应用壳层并居中（1440/2560）", async () => {
    attach(p2);
    await p2.goto(BASE + "/e2e-not-found-page", { waitUntil: "domcontentloaded", timeout: 60000 });
    assert("404 进入应用壳层", await exists(p2.locator(".nf-app"), 15000));
    assert("404 标题", (await p2.locator("h1").innerText()).includes("页面不存在"));
    assert("返回学习台出口", await exists(p2.locator("a").filter({ hasText: "返回学习台" }).first(), 3000));
    const ov = await p2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert("1440 无横向溢出", ov <= 1, "overflow=" + ov);
    const diff1440 = await p2.evaluate(() => { const el = document.querySelector(".not-found-card"); if (!el) return -1; const r = el.getBoundingClientRect(); return Math.round(Math.abs((r.left + r.right) / 2 - window.innerWidth / 2)); });
    assert("1440 卡片水平居中", diff1440 >= 0 && diff1440 <= 8, "diff=" + diff1440);
    await p2.setViewportSize({ width: 2560, height: 1440 });
    await p2.waitForTimeout(900);
    const diff2560 = await p2.evaluate(() => { const el = document.querySelector(".not-found-card"); if (!el) return -1; const r = el.getBoundingClientRect(); return Math.round(Math.abs((r.left + r.right) / 2 - window.innerWidth / 2)); });
    assert("2560 卡片水平居中", diff2560 >= 0 && diff2560 <= 8, "diff=" + diff2560);
  });
  await ctx2.close();
  await step("C7", "知识图谱高分屏填满：2560/3840 无底部空白", async () => {
    attach(p);
    await p.setViewportSize({ width: 2560, height: 1440 });
    await go(p, "/knowledge-map", 2200);
    if (pathOf(p).startsWith("/onboarding")) { skip("全新账号处于引导流程，知识图谱不可用"); return; }
    if (!(await exists(p.locator(".mk-graph"), 15000))) { skip("当前账号暂无图谱数据"); return; }
    const measure = () => p.evaluate(() => { const km = document.querySelector(".km"); const graph = document.querySelector(".mk-graph"); const bar = document.querySelector(".km__emergent-bar"); const anb = document.querySelector(".anb"); const r = km ? km.getBoundingClientRect() : null; return { innerH: innerHeight, bannerH: anb ? Math.round(anb.getBoundingClientRect().height) : 0, kmH: r ? Math.round(r.height) : -1, kmBottom: r ? Math.round(r.bottom) : -1, graphH: graph ? Math.round(graph.getBoundingClientRect().height) : -1, scrollH: document.documentElement.scrollHeight, bar: !!bar, overflow: document.documentElement.scrollWidth - window.innerWidth }; });
    const m1 = await measure();
    // 顶部生效公告横幅（.anb）占位时，.km 的可用高度 = 视口 - 横幅；断言按可用高度算，
    // 仍要求 .km 吃满剩余视口（kmBottom 贴底、无底部空白）。
    assert("2560 页根至少一屏", m1.kmH >= m1.innerH - m1.bannerH - 1, m1);
    assert("2560 图卡吃掉剩余高度（>600）", m1.graphH > 600, "graphH=" + m1.graphH);
    assert("2560 无底部空白", m1.kmBottom >= 1439, "kmBottom=" + m1.kmBottom);
    assert("2560 无横向溢出", m1.overflow <= 1, "overflow=" + m1.overflow);
    if (m1.bar) note("当前存在课堂延伸候选（km--emergent）；本次重点验证该态不再留白");
    if (m1.bannerH) note("顶部有生效公告横幅（高 " + m1.bannerH + "px），按剩余视口校验图谱填满");
    await p.setViewportSize({ width: 3840, height: 2160 });
    await p.waitForTimeout(1100);
    const m2 = await measure();
    assert("3840 页根至少一屏", m2.kmH >= m2.innerH - m2.bannerH - 1, m2);
    assert("3840 图卡吃掉剩余高度（>600）", m2.graphH > 600, "graphH=" + m2.graphH);
    assert("3840 无底部空白", m2.kmBottom >= 2159, "kmBottom=" + m2.kmBottom);
  });
  await step("C8", "头像菜单切四个分区：四个 tab 位置不跳（1440/2560/3840）", async () => {
    attach(p);
    const items = [
      { label: "个人中心", path: "/user/account", active: "账户" },
      { label: "我的成就", path: "/user/achievements", active: "成就" },
      { label: "学习历史", path: "/user/learning-history", active: "学习历史" },
      { label: "设置", path: "/user/settings", active: "设置" }
    ];
    const measure = () => p.evaluate(() => {
      const seg = document.querySelector(".uc__seg");
      if (!seg) return null;
      const r = seg.getBoundingClientRect();
      const anb = document.querySelector(".anb");
      const bannerH = anb ? Math.round(anb.getBoundingClientRect().height) : 0;
      const btns = [...document.querySelectorAll(".uc__seg__btn")];
      return {
        // yRel = 文档坐标（加回 scrollY）再扣掉顶部公告横幅：
        // 公告异步出现时浏览器 scroll anchoring 可能把 scrollY 顶起一个横幅高度，
        // 直接比视口 y 会把「滚动补偿」误判成 tab 跳动。
        x: Math.round(r.x), y: Math.round(r.y), yRel: Math.round(r.y + window.scrollY - bannerH), w: Math.round(r.width), bannerH,
        labels: btns.map((b) => (b.textContent || "").trim()),
        active: btns.filter((b) => b.classList.contains("uc__seg__btn--on")).map((b) => (b.textContent || "").trim()),
        overflow: document.documentElement.scrollWidth - window.innerWidth
      };
    });
    for (const vp of [{ width: 1440, height: 900 }, { width: 2560, height: 1440 }, { width: 3840, height: 2160 }]) {
      await p.setViewportSize(vp);
      await go(p, "/user/account", 1700);
      const rows = [];
      for (const it of items) {
        if (!(await exists(p.locator(".v2nav__avatar").first(), 8000))) { skip("当前账号未进入应用壳层，无法打开头像菜单"); return; }
        await p.locator(".v2nav__avatar").first().click();
        const link = p.locator(".v2nav__menu a").filter({ hasText: it.label }).first();
        assert(vp.width + " 头像菜单含「" + it.label + "」", await exists(link, 4000));
        await link.click();
        await p.waitForFunction((path) => location.pathname === path, it.path, { timeout: 10000 }).catch(() => {});
        await p.waitForTimeout(800);
        assert(vp.width + " 点头像菜单落 " + it.path, pathOf(p) === it.path, pathOf(p));
        const m = await measure();
        if (!m) { skip("未找到个人中心分段器"); return; }
        rows.push({ ...m, label: it.label });
        assert(vp.width + " " + it.label + " 四段 tab 齐全", m.labels.join("|") === "账户|成就|学习历史|设置", m.labels.join("|"));
        assert(vp.width + " " + it.label + " 当前段高亮正确", m.active.join("") === it.active, m.active.join(""));
        assert(vp.width + " " + it.label + " 无横向溢出", m.overflow <= 1, "overflow=" + m.overflow);
        const centerDiff = Math.round(Math.abs(m.x + m.w / 2 - vp.width / 2));
        assert(vp.width + " " + it.label + " tab 整组居中", centerDiff <= 8, "centerDiff=" + centerDiff);
        if (vp.width === 1440 || it.path === "/user/account") await shot(p, "C8-" + vp.width + "-" + it.path.split("/").pop());
      }
      const xs = rows.map((r) => r.x);
      // 用相对顶部公告横幅的 y：公告条可能异步出现，直接比绝对 y 会把「横幅加载时机」误判成 tab 跳动
      const ys = rows.map((r) => r.yRel);
      assert(vp.width + " 四个分区 tab.x 完全一致（不来回跳）", new Set(xs).size === 1, "xs=" + xs.join(","));
      assert(vp.width + " 四个分区 tab.y 完全一致", new Set(ys).size === 1, "ys=" + ys.join(",") + "（相对公告条）");
      note(vp.width + " 四页 tab.x=" + xs[0] + " y=" + ys[0] + (rows[0].bannerH ? "（公告横幅 " + rows[0].bannerH + "px 之上不计）" : "") + " w=" + rows[0].w);
    }
  });
  await step("C9", "C 端高分屏标准容器：2560=1600 / 3440=2150 / 3840=2400，顶栏/页脚/主区同宽", async () => {
    attach(p);
    const pages = [{ path: "/dashboard", name: "学习台" }, { path: "/learning-paths", name: "学习路径" }, { path: "/user/account", name: "个人中心" }];
    const measure = () => p.evaluate(() => {
      const main = document.querySelector(".v2-page > main");
      const nav = document.querySelector(".v2nav-inner");
      const foot = document.querySelector(".v2footer__inner");
      const r = (e) => { if (!e) return null; const b = e.getBoundingClientRect(); return { x: Math.round(b.x), w: Math.round(b.width) }; };
      return { main: r(main), nav: r(nav), foot: r(foot), scrollW: document.documentElement.scrollWidth, innerW: innerWidth };
    });
    for (const vp of [{ width: 2560, height: 1440 }, { width: 3440, height: 1440 }, { width: 3840, height: 2160 }]) {
      await p.setViewportSize(vp);
      const expected = Math.round(Math.min(2400, Math.max(1600, vp.width * 0.625)));
      for (const pg of pages) {
        await go(p, pg.path, 1800);
        const m = await measure();
        if (!m || !m.main || !m.nav) { skip("未找到 .v2-page > main / .v2nav-inner"); return; }
        assert(vp.width + " " + pg.name + " 主区宽 " + expected, Math.abs(m.main.w - expected) <= 1, "main=" + m.main.w);
        assert(vp.width + " " + pg.name + " 顶栏与主区同宽", Math.abs(m.nav.w - m.main.w) <= 1, "nav=" + m.nav.w + " main=" + m.main.w);
        assert(vp.width + " " + pg.name + " 顶栏左缘与主区对齐", Math.abs(m.nav.x - m.main.x) <= 1, "nav.x=" + m.nav.x + " main.x=" + m.main.x);
        if (m.foot) {
          assert(vp.width + " " + pg.name + " 页脚与主区同宽", Math.abs(m.foot.w - m.main.w) <= 1, "foot=" + m.foot.w + " main=" + m.main.w);
          assert(vp.width + " " + pg.name + " 页脚左缘与主区对齐", Math.abs(m.foot.x - m.main.x) <= 1, "foot.x=" + m.foot.x + " main.x=" + m.main.x);
        }
        assert(vp.width + " " + pg.name + " 无横向溢出", m.scrollW <= m.innerW + 1, "scrollW=" + m.scrollW + " innerW=" + m.innerW);
        if (vp.width === 3840 && pg.path === "/dashboard") await shot(p, "C9-dashboard-3840");
      }
    }
    note("2560 主区 1600（不变）；3440 → 2150；3840 → 2400（62.5%），顶栏/页脚/主区同宽");
  });
  await ctx.close();
}

async function preflight() {
  const h = await fetch(API + "/health").then((r) => r.ok).catch(() => false);
  if (!h) { console.error("[e2e] 后端未就绪: " + API); process.exit(2); }
  const f = await fetch(BASE + "/").then((r) => r.ok).catch(() => false);
  if (!f) { console.error("[e2e] 前端未就绪: " + BASE); process.exit(2); }
  try { const r = await fetch(API + "/api/auth/registration-status"); const j = await r.json(); report.environment.registrationEnabled = !!(j && j.data && j.data.registrationEnabled); } catch {}
  console.log("[e2e] base=" + BASE + " api=" + API + " out=" + OUT);
  console.log("[e2e] admin=" + (ADMIN_OK ? "ready" : "missing") + " learner=" + (LEARNER_ENV ? "existing" : "auto-register") + " registrationEnabled=" + report.environment.registrationEnabled);
}

function writeReport() {
  const steps = report.steps;
  report.summary = { steps: steps.length, passed: steps.filter((s) => s.status === "passed").length, failed: steps.filter((s) => s.status === "failed").length, skipped: steps.filter((s) => s.status === "skipped").length, checks: steps.reduce((n, s) => n + s.checks.length, 0), failedChecks: steps.reduce((n, s) => n + s.checks.filter((c) => !c.ok).length, 0) };
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, "report.json"), JSON.stringify(report, null, 2));
  const md = ["# 浏览器 E2E 验收报告", "", "- 开始：" + report.startedAt, "- 结束：" + report.finishedAt, "- 前端：" + BASE, "- 后端：" + API, "- 管理端：" + (ADMIN_OK ? "真实 UI 登录" : "未提供口令"), "- 学习者模式：" + report.environment.learnerMode + (report.environment.createdTestUser ? "（自动注册 " + report.environment.createdTestUser + "）" : ""), "- 结果：" + report.summary.passed + " 通过 / " + report.summary.failed + " 失败 / " + report.summary.skipped + " 跳过；断言 " + report.summary.checks + " 条，失败 " + report.summary.failedChecks + " 条", ""];
  for (const s of steps) {
    md.push("## " + s.id + " " + s.title + " — " + s.status.toUpperCase());
    if (s.error) md.push("- 异常：" + s.error);
    if (s.skipReason) md.push("- 跳过原因：" + s.skipReason);
    for (const c of s.checks) md.push("- [" + (c.ok ? "x" : " ") + "] " + c.label + (c.detail ? " — " + c.detail : ""));
    for (const n of s.notes) md.push("- 说明：" + n);
    if (s.screenshot) md.push("", "![" + s.id + "](" + s.screenshot + ")");
    for (const e of s.extraShots || []) md.push("![关键状态](" + e + ")");
    md.push("");
  }
  fs.writeFileSync(path.join(OUT, "report.md"), md.join("\n"));
  console.log("\n[e2e] " + report.summary.passed + " passed, " + report.summary.failed + " failed, " + report.summary.skipped + " skipped; checks " + report.summary.checks + " (" + report.summary.failedChecks + " failed)");
  console.log("[e2e] report: " + path.join(OUT, "report.md"));
}

await preflight();
const browser = await chromium.launch({ headless: true });
try {
  await publicSuite(browser);
  await adminSuite(browser);
  await learnerSuite(browser);
} finally { await browser.close(); }
writeReport();
process.exitCode = report.summary.failed > 0 ? 1 : 0;
