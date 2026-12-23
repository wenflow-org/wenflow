<script setup lang="ts">
/** 开关原语（Switch）：**开/关型的配置**用一枚开关，不用并排双按钮。
 *
 *  来历（2026-10-14 用户评审）：「开放注册 / 关闭注册」「启用 / 关闭」这类并排两段，
 *  读者分不清它是**分段视图切换器**还是**点击即生效的动作按钮**——两枚按钮都长得像按钮、
 *  都带选中态，语义靠猜。开关型配置的正确形态是「一个控件 + 一个当前状态词」。
 *
 *  为什么是组件：role=switch / aria-checked / 键盘 Space·Enter / busy 禁用 / 状态词跟随，
 *  每个调用点重写一遍就会各处分叉（本仓已有多处 checkbox 与 mk-seg 混用，即此病）。
 *
 *  分工：**布尔**用 MkSwitch；**多档枚举**用 mk-seg 分段器（如「全部 / 仅看异常」）；
 *  表单里的多项勾选仍用 `mk-field--switch` 的 checkbox（那是在填表，不是在开关一个功能）。
 *
 *  无障碍：根是真 <button role="switch">，原生吃 Enter/Space；焦点环走 mk token。
 */
withDefaults(
  defineProps<{
    modelValue: boolean
    /** 可见标签（可选）；只给状态词时用 ariaLabel 提供无障碍名 */
    label?: string
    /** 状态词（可见，跟随开关翻转）——例：「任何人均可注册 / 仅管理员创建」 */
    stateText?: string
    /** 无障碍名（label 缺失时必给，否则读屏只有「开关」两字） */
    ariaLabel?: string
    /** 悬停全文（口径、生效范围、风险提示等） */
    title?: string
    disabled?: boolean
    /** 请求在途：禁用 + 半透明，避免连点 */
    busy?: boolean
    /** 已开启但尚未就绪（如主用服务缺密钥）：轨道转琥珀 + 状态词同色，
        与「已停用」区分，也不把「开着但跑不起来」画成全绿 */
    tone?: 'default' | 'warn'
  }>(),
  { label: '', stateText: '', ariaLabel: '', title: '', disabled: false, busy: false, tone: 'default' }
)

const emit = defineEmits<{ 'update:modelValue': [boolean] }>()

function toggle(e: MouseEvent, on: boolean) {
  // 在途时按钮已被 disabled 拦住；此处只做语义翻转，真实写盘由父级承担
  if ((e.currentTarget as HTMLButtonElement).disabled) return
  emit('update:modelValue', !on)
}
</script>

<template>
  <button
    type="button"
    class="mk-switch"
    :class="{ 'mk-switch--on': modelValue, 'mk-switch--busy': busy, 'mk-switch--warn': tone === 'warn' }"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="ariaLabel || label || undefined"
    :title="title || undefined"
    :disabled="disabled || busy"
    @click="toggle($event, modelValue)"
  >
    <span class="mk-switch__track" aria-hidden="true"><span class="mk-switch__knob"></span></span>
    <span v-if="label" class="mk-switch__label">{{ label }}</span>
    <span v-if="stateText" class="mk-switch__state">{{ stateText }}</span>
  </button>
</template>

<style scoped>
.mk-switch {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 2px 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
  border-radius: var(--wf-radius-sm);
  /* 2026-12-06 用户走查：开态原先是高饱和荧光绿轨道 + 暗色旋钮，像霓虹灯。
     改为低饱和轨道（与中性面混色），旋钮亮色；绿色只做「开」的语义提示，不抢视线。
     2026-12-12 用户走查「右下角启用为什么有个灰色」：28% 混色在浅色下算出来是
     #b3d2c1 的灰绿，粗看就是一枚浅灰轨，与「关」的 #f0f2f5 只差一点；状态词是绿的、
     轨道是灰的，读起来自相矛盾。提到 52%（≈#7eb695）才是一眼能认出的「开」，
     暗色主题下同理（#305f4e → #388a5f），同时仍不是荧光色。 */
  --mk-switch-track-on: color-mix(in srgb, var(--mk-green) 52%, var(--mk-surface-3));
  --mk-switch-track-warn: color-mix(in srgb, var(--mk-amber) 52%, var(--mk-surface-3));
  /* 轨道描边（2026-12-13 对比度复核）：原先只剩 --mk-line，对白卡 1.21:1，关态开关
     几乎读成空白。50% 墨混线约 #808b9c，对白卡 3.45:1，两种状态共用一道清晰边界。 */
  --mk-switch-track-line: color-mix(in srgb, var(--mk-ink) 50%, var(--mk-line));
  /* 旋钮恒为亮面：用「实心底上的白色」（--mk-on-fill，明暗同值）兑一点墨，两个主题都近似白。
     不能拿 --mk-ink 与 --mk-surface 混色——暗色下两者都是深色，会混出一颗黑芯（2026-12-06 走查实测 #353638）。 */
  --mk-switch-knob: color-mix(in srgb, var(--mk-on-fill) 90%, var(--mk-ink));
}
.mk-switch:disabled { cursor: not-allowed; opacity: 0.55; }
.mk-switch:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; }
/* 轨道/旋钮：只走 token（暗色自动翻转；颜色不写死，硬编码色值会被 design:check 计入棘轮） */
.mk-switch__track {
  position: relative;
  flex: none;
  width: 36px;
  height: 20px;
  border-radius: var(--wf-radius-pill);
  border: 1px solid var(--mk-switch-track-line);
  background: var(--mk-surface-3);
  transition: background 0.15s var(--wf-ease-out), border-color 0.15s var(--wf-ease-out);
}
.mk-switch__knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: var(--wf-radius-pill);
  background: var(--mk-switch-knob);
  /* 旋钮边界同样要能看见：12% 只有 1.07:1，55% 墨在轨道上约 3.2:1。 */
  border: 1px solid color-mix(in srgb, var(--mk-ink) 55%, transparent);
  box-sizing: border-box;
  transition: transform 0.15s var(--wf-ease-out);
}
.mk-switch--on .mk-switch__track {
  background: var(--mk-switch-track-on);
}
.mk-switch--on .mk-switch__knob { transform: translateX(16px); }
/* 2026-12-11 用户走查「启用颜色不对」：轨道是绿的，状态词却还是 muted 灰——
   读起来像「开关开着，但状态是未知」。开态状态词与轨道同源给绿；
   警告档（开了但缺配置）仍由下面的琥珀规则覆盖。 */
.mk-switch--on .mk-switch__state { color: var(--mk-green); font-weight: 600; }
/* 已开启但未就绪：仍是「开」，颜色改琥珀——绿色只留给「开了且能跑」 */
.mk-switch--warn.mk-switch--on .mk-switch__track {
  background: var(--mk-switch-track-warn);
}
.mk-switch--warn .mk-switch__state { color: var(--mk-amber); font-weight: 700; }
.mk-switch__label { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-ink); }
.mk-switch__state { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; }
/* 4K：跟随全站字号节奏（轨道只放大一档，别在大屏上缩成一点） */
@media (min-width: 2000px) {
  .mk-switch__track { width: 40px; height: 22px; }
  .mk-switch__knob { width: 16px; height: 16px; }
  .mk-switch--on .mk-switch__knob { transform: translateX(18px); }
  .mk-switch__label, .mk-switch__state { font-size: var(--mk-fs-body); }
}
</style>
