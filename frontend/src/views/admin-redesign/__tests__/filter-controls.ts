import type { ComponentPublicInstance } from 'vue';
import type { VueWrapper } from '@vue/test-utils';

/**
 * 卡头「带标签的胶囊下拉」（MkPillSelect）的测试助手。
 *
 * 2026-10-27 表头统一后，**单选维度**不再是 `.mk-pill` chip 组，而是
 * `<div class="mk-pillselect-wrap">` 里一枚 `button[role=combobox]` + 自绘 listbox
 * （原生 `<select>` 的弹层无法与页面浮层同语言，2026-10-27 用户「这个下拉，完全没有设计」）。
 * 计数进入 option 文案（如「管理员（2）」）。查询统一走这里，避免每个测试文件各写一套。
 *
 * 弹层用 fixed 定位（不被 modal / 滚动容器裁剪）；这里按触发器的 `aria-controls`
 * 取菜单节点，避免依赖 DOM 层级。
 */

/**
 * 某维的包裹层（含触发器与弹层）：按维度名定位。
 *
 * 维度名有两种落位（2026-12-05 页头统一后）：
 * - 卡头工具条：可见前缀 `.mk-pillselect__k`（「状态」「归属」…）；
 * - 页头动作区：**不渲染可见前缀**（按钮本身已显示当前值，再加维度名会把右排挤满），
 *   维度名只进 `aria-label`。
 * 所以先按可见前缀找，找不到再退回 aria-label——否则同一枚「时间范围」在页头、
 * 在卡头要写两套查询，测试也跟着分裂。
 */
function filterWrap<T extends ComponentPublicInstance>(w: VueWrapper<T>, dimLabel: string) {
  const wraps = w.findAll('.mk-pillselect-wrap');
  const wrap = wraps.find((x) => {
    const k = x.find('.mk-pillselect__k');
    if (k.exists() && k.text() === dimLabel) return true;
    return x.find('button.mk-pillselect').attributes('aria-label') === dimLabel;
  });
  if (!wrap) throw new Error(`filter select not found: ${dimLabel}`);
  return wrap;
}

/** 触发器本身（`data-value` 携带当前值，等价于旧原生 select 的 .value） */
export function filterTrigger<T extends ComponentPublicInstance>(w: VueWrapper<T>, dimLabel: string) {
  return filterWrap(w, dimLabel).find('button.mk-pillselect');
}

/** 菜单节点：优先组件子树（测试默认挂载），再按 aria-controls 到 document 上兜底 */
function filterMenu<T extends ComponentPublicInstance>(w: VueWrapper<T>, dimLabel: string): HTMLElement {
  const wrap = filterWrap(w, dimLabel);
  const inTree = wrap.find('ul.mk-listbox-pop');
  if (inTree.exists()) return inTree.element as HTMLElement;
  const id = filterTrigger(w, dimLabel).attributes('aria-controls');
  const menu = id ? document.getElementById(id) : null;
  if (!menu) throw new Error(`filter menu not found: ${dimLabel}`);
  return menu;
}

/** 当前选中值；未选任何档时为空串（「全部…」的 value 由页面给） */
export function filterValue<T extends ComponentPublicInstance>(w: VueWrapper<T>, dimLabel: string): string {
  return filterTrigger(w, dimLabel).attributes('data-value') ?? '';
}

/** 全部选项文案（v-show 只改 display，选项始终在 DOM 里，无需先展开）。
 *  只读主标签——2026-11-11 起选项可带一行释义（hint），它渲染在同项的第二个 span 里，
 *  按整项 textContent 取会把释义拼进选项名。 */
export function filterOptions<T extends ComponentPublicInstance>(w: VueWrapper<T>, dimLabel: string): string[] {
  return Array.from(filterMenu(w, dimLabel).querySelectorAll('.mk-listbox-opt')).map(
    (o) => (o.querySelector('.mk-listbox-opt__label')?.textContent ?? o.textContent ?? '').trim()
  );
}

export interface FilterOptionHandle {
  text: () => string;
  element: HTMLElement;
}

/** 取某维某档的 option（文案含计数，按前缀匹配）。text() 只取主标签，不含释义 */
export function filterOption<T extends ComponentPublicInstance>(
  w: VueWrapper<T>,
  dimLabel: string,
  optionLabelPrefix: string
): FilterOptionHandle {
  const el = Array.from(filterMenu(w, dimLabel).querySelectorAll<HTMLElement>('.mk-listbox-opt')).find(
    (o) => (o.querySelector('.mk-listbox-opt__label')?.textContent?.trim() ?? o.textContent?.trim() ?? '').startsWith(optionLabelPrefix)
  );
  if (!el) throw new Error(`option not found: ${dimLabel} / ${optionLabelPrefix}`);
  return { text: () => (el.querySelector('.mk-listbox-opt__label')?.textContent ?? el.textContent ?? '').trim(), element: el };
}

/** 展开下拉并点选某档 —— 等价于真实用户的开弹层 + 点选项。 */
export async function chooseFilter<T extends ComponentPublicInstance>(
  w: VueWrapper<T>,
  dimLabel: string,
  optionLabelPrefix: string
): Promise<void> {
  const opt = filterOption(w, dimLabel, optionLabelPrefix);
  await filterTrigger(w, dimLabel).trigger('click');
  opt.element.click();
  await w.vm.$nextTick();
}
