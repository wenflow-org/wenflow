/**
 * 用户侧主题唯一事实源（SSOT）。
 *
 * 背景：此前主题状态分散在 index.html 内联脚本（v2_theme）、App.vue（v2_theme）、
 * router beforeEach（wenflow-theme → wf_admin_theme）与 ThemeToggle（v2_theme）四处，
 * 各写各的 key，导致「用户切日间后路由切换被 beforeEach 按旧 key 回退系统偏好」，
 * 出现日间模式下的黑白闪烁。本模块统一读写，其余入口全部收敛到这里：
 *
 * - 主 key：v2_theme（用户侧 ThemeToggle 原 key，index.html 首屏脚本已按此 key 防闪）
 * - 兼容 key：wenflow-theme（router beforeEach 旧机制读取；同步写入避免导航时被旧逻辑覆盖）
 *
 * 无任何持久化值时默认返回浅色（light），深色由用户手动切换并持久化记忆。
 */
import { localStorageSafe } from './storage';

const THEME_KEY = 'v2_theme';
const LEGACY_THEME_KEY = 'wenflow-theme';

export type ThemeMode = 'light' | 'dark';

/** 主题切换瞬时化窗口：只在这两帧内挂到 <html> 上（见 applyDocumentThemeInstant）。 */
export const THEME_SWITCHING_CLASS = 'theme-switching';
let themeSwitchToken = 0;

export function readTheme(): ThemeMode {
  try {
    const saved = localStorageSafe.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
    // 兼容：旧机制 key 有值时沿用
    const legacy = localStorageSafe.getItem(LEGACY_THEME_KEY);
    if (legacy === 'light' || legacy === 'dark') return legacy;
  } catch {
    /* 隐私模式忽略 */
  }
  return 'light';
}

export function writeTheme(mode: ThemeMode) {
  try {
    localStorageSafe.setItem(THEME_KEY, mode);
    localStorageSafe.setItem(LEGACY_THEME_KEY, mode);
  } catch {
    /* 隐私模式忽略 */
  }
}

export function applyDocumentTheme(mode: ThemeMode) {
  document.documentElement.dataset.theme = mode;
  document.documentElement.classList.toggle('dark', mode === 'dark');
  /* index.html 首屏脚本为了防白闪，直接给 body 写了内联背景/文字色；运行时切主题不会更新它，
     载入浅色再切深色后 body 内联仍停在亮底（当前被 shell 层遮住，属潜在亮块/暗块）。
     body 的基础样式（design-system.css）已按 var(--bg-body)/var(--text-primary) 随 data-theme 翻转，
     故这里清掉内联即可让样式表接管——不在此硬编码颜色，也不与启动脚本字面量分家。 */
  const body = document.body;
  if (body && (body.style.background || body.style.color)) {
    body.style.background = '';
    body.style.color = '';
  }
}

/**
 * 用户主动切换明暗主题时使用：先给 <html> 挂上 .theme-switching，再落主题，
 * 两帧后摘掉。这两帧内全局 `transition: none !important`，让所有组件同一帧完成变色。
 *
 * 背景（2027-01-02 admin 反馈「部分组件黑白模式切换延时不一致」）：admin 里只有一部分
 * 组件带 background/color 过渡——导航项 120ms、顶栏按钮/搜索框 140ms、body 200ms，
 * 卡片/表格/壳层/侧栏是 0ms。切换时于是出现「有的先变、有的后变」。
 * 这里只压用户主动切换的瞬间；hover、展开等常规过渡不受影响。
 * 首屏应用主题仍走 applyDocumentTheme（此时还没有可动的过渡）。
 */
export function applyDocumentThemeInstant(mode: ThemeMode) {
  const root = document.documentElement;
  const token = ++themeSwitchToken;
  root.classList.add(THEME_SWITCHING_CLASS);
  applyDocumentTheme(mode);
  const done = () => {
    /* 连点切换时只让最后一次摘类，避免上一轮定时器提前放掉过渡 */
    if (token === themeSwitchToken) root.classList.remove(THEME_SWITCHING_CLASS);
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => requestAnimationFrame(done));
  } else {
    setTimeout(done, 0);
  }
}
