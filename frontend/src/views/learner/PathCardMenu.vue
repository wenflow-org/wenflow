<template>
  <span class="pcard__more-wrap">
    <button
      ref="triggerEl"
      type="button"
      class="pcard__more"
      :class="{ 'is-open': open }"
      title="更多操作"
      aria-label="更多操作"
      aria-haspopup="menu"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="open ? menuId : undefined"
      :data-path-actions-trigger="card.id"
      @click.stop="toggleMenu"
      @keydown.down.prevent="openMenu('first')"
      @keydown.up.prevent="openMenu('last')"
    >
      <MoreHorizontal :size="17" aria-hidden="true" />
    </button>
    <!-- 防误触（2026-09-27）：菜单开着时全屏透明遮罩吃掉「关菜单的那一tap」，
         不让它落到「删除路径」或卡片导航上（卡片已无 hover transform，fixed 遮罩直接铺满视口） -->
    <div v-if="open" class="pcard__menu-scrim" @click.stop="closeMenu(false)"></div>
    <div
      v-if="open"
      :id="menuId"
      ref="menuEl"
      class="pcard__menu"
      :class="{ 'pcard__menu--up': placement === 'up' }"
      role="menu"
      :aria-label="`路径操作：${card.title}`"
      @click.stop
      @keydown="onMenuKeydown"
    >
      <button v-if="card.kind === 'failed'" type="button" class="pcard__menu-item" role="menuitem" @click="runAction('retry')">
        <RotateCcw :size="15" aria-hidden="true" />{{ card.retryLabel }}
      </button>
      <div v-if="card.kind === 'failed'" class="pcard__menu-sep" role="separator"></div>
      <button type="button" class="pcard__menu-item" role="menuitem" @click="runAction('pin')">
        <PinOff v-if="card.pinned" :size="15" aria-hidden="true" /><Pin v-else :size="15" aria-hidden="true" />{{ card.pinned ? '取消置顶' : '置顶' }}
      </button>
      <button
        type="button"
        class="pcard__menu-item"
        :class="{ 'pcard__menu-item--disabled': !canRename }"
        role="menuitem"
        :disabled="!canRename"
        :title="canRename ? undefined : GENERATING_HINT"
        @click="runAction('rename')"
      >
        <Pencil :size="15" aria-hidden="true" />重命名
      </button>
      <button
        type="button"
        class="pcard__menu-item"
        :class="{ 'pcard__menu-item--disabled': !canArchive }"
        role="menuitem"
        :disabled="!canArchive"
        :title="canArchive ? undefined : GENERATING_HINT"
        @click="runAction('archive')"
      >
        <Archive :size="15" aria-hidden="true" />归档
      </button>
      <p v-if="card.kind === 'generating'" class="pcard__menu-note">{{ GENERATING_HINT }}</p>
      <div class="pcard__menu-sep" role="separator"></div>
      <button type="button" class="pcard__menu-item pcard__menu-item--danger" role="menuitem" @click="runAction('delete')">
        <Trash2 :size="15" aria-hidden="true" />删除路径
      </button>
    </div>
  </span>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { Archive, MoreHorizontal, Pencil, Pin, PinOff, RotateCcw, Trash2 } from 'lucide-vue-next';
import type { PathCard } from './learningPathCardModel';

const props = defineProps<{ card: PathCard }>();
const emit = defineEmits<{ retry: []; pin: []; rename: []; archive: []; delete: [] }>();

/* 生成中路径：标题会被生成收尾覆盖、归档会与后台 run 竞争 → 两项禁用并说明原因（服务端同样拒绝 409）。 */
const GENERATING_HINT = '路径正在生成中，完成后再重命名或归档';

const open = ref(false);
/** 菜单展开方向：触发器下方空间不足且上方更宽裕时向上展开（移动端底部长卡不被视口裁切） */
const placement = ref<'down' | 'up'>('down');
const triggerEl = ref<HTMLButtonElement | null>(null);
const menuEl = ref<HTMLElement | null>(null);
const menuId = computed(() => `pcard-menu-${props.card.id}`);
const canRename = computed(() => props.card.kind !== 'generating');
const canArchive = computed(() => props.card.kind !== 'generating');

function enabledItems(): HTMLButtonElement[] {
  const root = menuEl.value;
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).filter((el) => !el.disabled);
}

async function openMenu(position: 'first' | 'last') {
  open.value = true;
  placement.value = 'down';
  await nextTick();
  const trigger = triggerEl.value;
  const menu = menuEl.value;
  if (trigger && menu) {
    const triggerRect = trigger.getBoundingClientRect();
    const menuHeight = menu.getBoundingClientRect().height;
    const spaceBelow = window.innerHeight - triggerRect.bottom - 6;
    const spaceAbove = triggerRect.top - 6;
    if (menuHeight > spaceBelow && spaceAbove > spaceBelow) {
      placement.value = 'up';
      await nextTick();
    }
  }
  const items = enabledItems();
  // preventScroll：聚焦菜单项不得触发页面滚动，否则会被「滚动即收起」立即关掉（移动端底部长卡）
  (position === 'last' ? items[items.length - 1] : items[0])?.focus({ preventScroll: true });
}

function closeMenu(restoreFocus: boolean) {
  if (!open.value) return;
  open.value = false;
  if (restoreFocus) void nextTick(() => triggerEl.value?.focus({ preventScroll: true }));
}

function toggleMenu() {
  if (open.value) closeMenu(false);
  else void openMenu('first');
}

type MenuAction = 'retry' | 'pin' | 'rename' | 'archive' | 'delete';
function runAction(action: MenuAction) {
  // 重命名由父组件的弹层接管焦点（打开即聚焦输入框）；其余动作把焦点还给「⋯」触发器。
  closeMenu(action !== 'rename');
  if (action === 'retry') emit('retry');
  else if (action === 'pin') emit('pin');
  else if (action === 'rename') emit('rename');
  else if (action === 'archive') emit('archive');
  else emit('delete');
}

/* 键盘可达：↑/↓ 循环、Home/End、Esc 关闭并还原焦点、Tab 关闭（先回到触发器，再按 Tab 继续走）。 */
function onMenuKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeMenu(true);
    return;
  }
  if (event.key === 'Tab') {
    event.preventDefault();
    closeMenu(true);
    return;
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = enabledItems();
  if (!items.length) return;
  event.preventDefault();
  const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
  let nextIndex = currentIndex;
  if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = items.length - 1;
  else if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1 + items.length) % items.length;
  else nextIndex = (currentIndex - 1 + items.length) % items.length;
  items[nextIndex]?.focus({ preventScroll: true });
}

/* 滚动即收起菜单：它悬在卡片之上，滚动后停留位置不可预期，是误触来源（2026-09-27）。
   窄屏滚动发生在 .v2-page 内部（scroll 不冒泡到 window），所以用 document 捕获阶段监听。 */
function onPageScroll() {
  if (open.value) closeMenu(false);
}

onMounted(() => {
  document.addEventListener('scroll', onPageScroll, { passive: true, capture: true });
});
onBeforeUnmount(() => {
  document.removeEventListener('scroll', onPageScroll, { capture: true });
});
</script>

<style scoped>
/* 2026-09-27 防误触：⋯ 从裸文本字形升级成实体幽灵按钮——有边界、有 hover/open 态。
   两档统一 36×36（视觉盒给足，自动化量测读到的就是可点区）；窄屏再叠 ::before 外扩。 */
.pcard__more-wrap { position: relative; }
.pcard__more {
  position: relative;
  width: 36px; height: 36px; padding: 0;
  display: inline-flex; align-items: center; justify-content: center;
  border: 0; border-radius: var(--wf-radius-md);
  background: none; color: var(--faint); cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.pcard__more:hover,
.pcard__more.is-open { background: color-mix(in srgb, var(--ink) 7%, transparent); color: var(--ink); }
.pcard__more:focus-visible,
.pcard__menu-item:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
@media (max-width: 1100px) {
  /* 窄屏在 36 的盒上再外扩热区到 50+：它贴在卡片右上角、周边没有别的手势目标，扩热区无副作用 */
  .pcard__more::before { content: ''; position: absolute; inset: -8px -7px; }
}
.pcard__menu-scrim {
  position: fixed; inset: 0; z-index: 9;
  background: transparent;
  cursor: default;
}
.pcard__menu {
  /* 与触发器隔开 6px 空隙：指尖停在 ⋯ 上时不在任何菜单项里；原来贴着是误触的另一来源 */
  position: absolute; top: calc(100% + 6px); right: 0; z-index: 10;
  background: var(--surface); border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl); padding: 6px;
  box-shadow: var(--shadow-md);
  display: grid; min-width: 152px; max-height: calc(100vh - 24px); overflow-y: auto;
  transform-origin: top right;
}
/* 底部空间不足时向上展开（移动端长列表底部卡片不被视口裁切 / 不触发聚焦滚动） */
.pcard__menu--up { top: auto; bottom: calc(100% + 6px); transform-origin: bottom right; }
@media (prefers-reduced-motion: no-preference) {
  .pcard__menu { animation: pcard-menu-in var(--wf-duration-fast, 120ms) var(--wf-ease-out, ease) both; }
  .pcard__menu--up { animation-name: pcard-menu-up-in; }
}
@keyframes pcard-menu-in {
  from { opacity: 0; transform: translateY(-4px) scale(0.97); }
  to { opacity: 1; transform: none; }
}
@keyframes pcard-menu-up-in {
  from { opacity: 0; transform: translateY(4px) scale(0.97); }
  to { opacity: 1; transform: none; }
}
.pcard__menu-item {
  /* 2026-09-27 防误触重设计：加高到 40（移动 44）、拉开间距、加分隔线、配 lucide 图标，
     让「删除路径」与其他操作在触觉上就不是一个量级。 */
  min-height: 40px; padding: 0 11px; border-radius: var(--wf-radius-md);
  border: 0; background: transparent;
  font-size: calc(13px * var(--mk-fs-scale)); font-weight: 600; color: var(--muted);
  cursor: pointer; white-space: nowrap;
  text-align: left;
  display: flex; align-items: center; gap: var(--wf-space-2);
  transition: background 0.15s ease, color 0.15s ease;
}
.pcard__menu-sep { height: 1px; background: var(--line); margin: 5px 4px; }
.pcard__menu-item:hover { background: color-mix(in srgb, var(--surface) 96%, var(--ink)); color: var(--ink); }
.pcard__menu-item--danger { color: var(--red); }
.pcard__menu-item--danger:hover { background: color-mix(in srgb, var(--red) 8%, transparent); color: var(--red); }
.pcard__menu-item:disabled,
.pcard__menu-item--disabled { opacity: 0.5; cursor: not-allowed; }
.pcard__menu-item:disabled:hover { background: transparent; color: var(--muted); }
.pcard__menu-note {
  margin: 0; padding: 2px 11px 6px; max-width: 216px;
  font-size: calc(11.5px * var(--mk-fs-scale)); line-height: 1.55; color: var(--faint);
  white-space: normal;
}
/* 放在基座规则之后（同权重后者胜）：窄屏菜单项进 44 触控带，弹出层悬浮、点偏没有 hover 兜底 */
@media (max-width: 1100px) {
  .pcard__menu { min-width: 168px; }
  .pcard__menu-item { min-height: 44px; }
}
</style>
