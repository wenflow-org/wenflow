/**
 * 用户侧主题统一（SSOT）回归测试：
 * - readTheme：主 key v2_theme 优先，兼容 key wenflow-theme 回退，无值默认浅色（light）
 * - writeTheme：双 key 同步写入（防止 router beforeEach 按旧 key 覆盖 → 黑白闪）
 * - applyDocumentTheme：data-theme 与 .dark class 同步
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyDocumentTheme,
  applyDocumentThemeInstant,
  readTheme,
  THEME_SWITCHING_CLASS,
  writeTheme,
  type ThemeMode
} from '../theme';

const THEME_KEY = 'v2_theme';
const LEGACY_KEY = 'wenflow-theme';

function setMatchMedia(matchesDark: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('dark') ? matchesDark : false,
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false
  })) as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.classList.remove('dark');
});

afterEach(() => {
  localStorage.clear();
});

describe('readTheme', () => {
  it('主 key v2_theme 优先', () => {
    localStorage.setItem(LEGACY_KEY, 'dark');
    localStorage.setItem(THEME_KEY, 'light');
    setMatchMedia(true);
    expect(readTheme()).toBe('light');
  });

  it('主 key 缺失时回退兼容 key wenflow-theme', () => {
    localStorage.setItem(LEGACY_KEY, 'dark');
    setMatchMedia(false);
    expect(readTheme()).toBe('dark');
  });

  it('双 key 均缺失时默认返回浅色（不随系统深色）', () => {
    setMatchMedia(true);
    expect(readTheme()).toBe('light');
    setMatchMedia(false);
    expect(readTheme()).toBe('light');
  });
});

describe('writeTheme', () => {
  it('双 key 同步写入（避免导航被旧 key 覆盖回系统偏好）', () => {
    writeTheme('light');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    expect(localStorage.getItem(LEGACY_KEY)).toBe('light');

    writeTheme('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(localStorage.getItem(LEGACY_KEY)).toBe('dark');
  });
});

describe('applyDocumentTheme', () => {
  it('data-theme 与 .dark class 同步设置', () => {
    applyDocumentTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    applyDocumentTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('主题状态机：点击切换 → 路由切换 → 刷新后保持一致（黑白闪回归）', () => {
    // 用户点击 ThemeToggle 切日间
    applyDocumentTheme('light');
    writeTheme('light');

    // 模拟路由 beforeEach 的 syncThemeForRoute 重新解析
    const resolved: ThemeMode = readTheme();
    applyDocumentTheme(resolved);
    expect(document.documentElement.dataset.theme).toBe('light');

    // 模拟 F5 后 index.html 首屏脚本按主 key 解析
    expect(readTheme()).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});

describe('applyDocumentThemeInstant（admin 主题切换延时一致）', () => {
  const originalRaf = window.requestAnimationFrame;
  let frames: FrameRequestCallback[] = [];

  beforeEach(() => {
    frames = [];
    window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    }) as typeof window.requestAnimationFrame;
    document.documentElement.classList.remove(THEME_SWITCHING_CLASS);
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    document.documentElement.classList.remove(THEME_SWITCHING_CLASS);
  });

  it('先挂瞬时类再落主题，两帧后摘类；主题本身立即生效', () => {
    applyDocumentThemeInstant('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains(THEME_SWITCHING_CLASS)).toBe(true);

    // 第一帧：外层 rAF 只负责再排一帧，瞬时类必须还在
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(document.documentElement.classList.contains(THEME_SWITCHING_CLASS)).toBe(true);

    // 第二帧：摘类
    expect(frames).toHaveLength(1);
    frames.shift()!(0);
    expect(document.documentElement.classList.contains(THEME_SWITCHING_CLASS)).toBe(false);
  });

  it('连点切换：只让最后一轮摘类，上一轮定时器不会提前放掉过渡', () => {
    applyDocumentThemeInstant('dark');
    const firstOuter = frames.shift()!;
    firstOuter(0); // 第一轮进入第二帧，尚未摘类
    expect(document.documentElement.classList.contains(THEME_SWITCHING_CLASS)).toBe(true);

    applyDocumentThemeInstant('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains(THEME_SWITCHING_CLASS)).toBe(true);

    // 把两轮剩余的 rAF 全部按序跑完：第一轮的 done 因 token 过期不摘类，最后一轮才摘
    let guard = 0;
    while (frames.length && guard < 20) {
      frames.shift()!(0);
      guard += 1;
    }
    expect(document.documentElement.classList.contains(THEME_SWITCHING_CLASS)).toBe(false);
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});
