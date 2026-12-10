<!--
  阶段机制卡（2026-12-05 用户走查 Request D）。

  病根：三层机制（主 LLM / 代码硬闸 / 可选决策门）此前只活在右侧检视抽屉里——
  点开才看得到，收起来就忘，而它恰恰是理解「这个阶段的字段由谁产出、谁在把关」
  的第一性问题。现提到阶段页顶部，三张结构化卡片平铺，一处讲完。

  视觉原语全部走 Quiet UI（.mk-card / .mk-badge），不画彩色块：
  颜色只作为「层」的语义标识（蓝 / 青 / 紫），不承担信息量。
-->
<template>
  <section v-if="stage" class="smc" aria-label="本阶段三层机制">
    <header class="smc__head">
      <h3 class="smc__title">本阶段三层机制</h3>
      <span class="smc__meta" :title="countHint">{{ stage.name }} · {{ stage.skills.length }} 个 Skill</span>
    </header>

    <div class="smc__grid">
      <article v-for="layer in layers" :key="layer.id" class="smc__card" :class="`smc__card--${layer.id}`">
        <header class="smc__card-head">
          <span class="smc__card-label">
            <!-- 语义色点（2026-12-05 第四轮）：三张卡此前全是中性灰，并排时读不出
                 「这是三类不同的机制」。6px 色点 + 卡左 2px 竖条，三色一眼分开，
                 但都不做底、不做框——Quiet UI 的克制就在这里。 -->
            <i class="smc__dot" aria-hidden="true"></i>
            <span class="mk-badge" :class="layer.badgeClass">{{ layer.label }}</span>
            <!-- 通用定义（「确定性代码，不放行就不往下走…」）每次切阶段都是同一句，
                 正文里反复占两行只会把本阶段真正的编排项往下推。改挂问号。
                 2026-12-07 走查：原先只有原生 title，点击零反应——触屏点不出悬停提示，
                 键盘也拿不到解释，问号成了纯装饰。现在点一下在卡内摊开这句定义。 -->
            <button
              type="button"
              class="smc__help"
              :class="{ 'smc__help--on': !!helpOpen[layer.id] }"
              :title="layer.role"
              :aria-label="`${layer.label} 是什么`"
              :aria-expanded="!!helpOpen[layer.id]"
              @click="toggleHelp(layer.id)"
            >?</button>
          </span>
          <b class="smc__card-count">{{ layer.count }} 项</b>
        </header>

        <p v-if="helpOpen[layer.id]" class="smc__help-note">{{ layer.role }}</p>

        <ul v-if="layer.items.length" class="smc__list">
          <li v-for="it in visibleItems(layer)" :key="it.key" class="smc__item">
            <span class="smc__item-name">{{ it.label }}</span>
            <span v-if="it.note" class="smc__item-note">{{ it.note }}</span>
          </li>
        </ul>
        <p v-else class="smc__empty">{{ layer.empty }}</p>
        <!-- 条目折叠（2026-12-05 收尾第 3 轮）：teaching 阶段有 5 个决策门，三张卡平铺后
             整块 302px 高，在 1000px 视口里吃掉三分之一，表格被推成一屏 8 行——区块成了
             「页头的第二屏」。卡头的计数始终写全（5 项），默认只铺前 3 条，
             其余一键展开：常态紧凑，需要逐个读的时候仍然一条不少。 -->
        <button
          v-if="hiddenCount(layer) > 0"
          type="button"
          class="smc__more"
          :aria-expanded="!!expanded[layer.id]"
          @click="toggle(layer.id)"
        >{{ expanded[layer.id] ? '收起' : `还有 ${hiddenCount(layer)} 项` }}</button>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { GateTelemetryOverview } from './OrchestratorInspectorDrawer.vue'

interface StageLike {
  id: string
  name: string
  skills: Array<{ id: string; name: string }>
}

const props = defineProps<{
  stage: StageLike | null
  gateOverview: GateTelemetryOverview | null
}>()

const stageGates = computed(() => {
  if (!props.stage || !props.gateOverview?.gates) return []
  return props.gateOverview.gates.filter((g) => g.stage === props.stage?.id)
})

const layers = computed(() => {
  const skills = props.stage?.skills || []
  const code = stageGates.value.filter((g) => g.kind === 'code-gate')
  const decision = stageGates.value.filter((g) => g.kind === 'decision-gate')
  return [
    {
      id: 'llm',
      label: '主 LLM',
      badgeClass: 'mk-badge--muted',
      count: skills.length,
      role: '由模型读字段、写字段的步骤。名字里的「Skill」是编排里的调用单元，不是插槽位。',
      items: skills.map((s) => ({ key: s.id, label: s.name, note: s.id })),
      empty: '本阶段没有挂载 LLM Skill',
    },
    {
      id: 'code',
      label: '代码硬闸',
      badgeClass: 'mk-badge--muted',
      count: code.length,
      role: '确定性代码，不放行就不往下走。不调模型、不看配额，行为可逐行复核。',
      items: code.map((g) => ({ key: g.id, label: g.label, note: g.description })),
      empty: '本阶段没有登记代码硬闸',
    },
    {
      id: 'decision',
      label: '可选决策门',
      badgeClass: 'mk-badge--muted',
      count: decision.length,
      role: '可由平台开关的模型判定。关掉就按回退路径走，不阻断主链。',
      items: decision.map((g) => ({
        key: g.id,
        label: g.label,
        note: `${g.description} · 调用 ${g.calls} · 回退 ${g.fallbacks}`,
      })),
      empty: '本阶段没有可选决策门',
    },
  ]
})

/* 每层默认展示条数：三张卡并排时，最多那层决定整块高度。
   3 条既能看清是什么，又不至于把表格推出首屏。 */
const VISIBLE_LIMIT = 3
const expanded = ref<Record<string, boolean>>({})
/** 问号摊开的层定义（点开才显示；同一时刻可多开，读者可能想对照两层） */
const helpOpen = ref<Record<string, boolean>>({})

/* 切阶段时全部收起：上一个阶段展开过，新阶段不该继承（读者对它是全新的） */
watch(() => props.stage?.id, () => {
  expanded.value = {}
  helpOpen.value = {}
})

function visibleItems(layer: { id: string; items: Array<{ key: string; label: string; note?: string }> }) {
  if (expanded.value[layer.id]) return layer.items
  return layer.items.slice(0, VISIBLE_LIMIT)
}

function hiddenCount(layer: { id: string; items: unknown[] }) {
  const total = layer.items.length
  if (total <= VISIBLE_LIMIT) return 0
  return total - VISIBLE_LIMIT
}

function toggle(id: string) {
  expanded.value = { ...expanded.value, [id]: !expanded.value[id] }
}

function toggleHelp(id: string) {
  helpOpen.value = { ...helpOpen.value, [id]: !helpOpen.value[id] }
}

/* 三处数字口径不同源，卡头 title 一次讲清，避免读者拿它们互相对账 */
const countHint = computed(() => {
  const skills = props.stage?.skills.length ?? 0
  return `${props.stage?.name || ''}：名册里挂在本阶段的 LLM Skill ${skills} 个。`
    + '代码硬闸与可选决策门来自栅栏遥测，与 Skill 名册不同源，三处数字不可直接相加。'
})
</script>

<style scoped>
/* 宽度交给页面容器（2026-12-05 收尾第 3 轮）：原先这里与 StageFieldTable 各挂一份
   max-width: 2000px + margin: auto，超宽屏下两块的收窄点不同，页面出现两条右缘基准线。
   全页宽度上限现在只在 Orchestrator 定义一次（--orch-max），组件内不自钉宽度。 */
.smc { display: grid; gap: var(--wf-space-2); min-width: 0; }
.smc__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); }
.smc__title { margin: 0; font-size: var(--mk-fs-body); font-weight: 700; color: var(--mk-ink); }
.smc__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }

.smc__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--wf-space-3);
}
/* 机制卡压缩（2026-12-05 收尾第 3 轮）：原先每张卡 padding 12/14 + 条目 5px 竖距，
   goal 这种只有 1 项的阶段也要占 136px 高，把头部长到 4 层。现在：
   头行与首条并排的留白收紧（gap 8→6、padding 12→10、条目 5→4），
   单条目阶段实测压到 ~100px，同一屏能多出一行表格。 */
.smc__card {
  display: grid;
  align-content: start;
  gap: var(--wf-space-1);
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: transparent;
}
/* 三张卡的语义色（2026-12-05 第四轮）：与总览/连线图同一套 3+1 色板——
   主 LLM = 主干蓝，代码硬闸 = 底座青绿，可选决策门 = 旁路紫。
   只给两处颜色：卡左 2px 竖条 + 标题前的 6px 色点。卡片本身仍是中性卡面。 */
.smc__card--llm { border-left: 2px solid var(--mk-role-trunk); }
.smc__card--code { border-left: 2px solid var(--mk-role-base); }
.smc__card--decision { border-left: 2px solid var(--mk-role-bypass); }
.smc__card--llm { --smc-ink: var(--mk-role-trunk-ink); }
.smc__card--code { --smc-ink: var(--mk-role-base-ink); }
.smc__card--decision { --smc-ink: var(--mk-role-bypass-ink); }
.smc__dot {
  width: 6px; height: 6px; flex: none;
  border-radius: 50%;
  background: var(--smc-ink, var(--mk-faint));
}
/* 三层不再各挂一条彩边（2026-12-05 第二轮走查）：蓝 / 青 / 紫三色描边与全站
   1px 中性细线不一致，三张卡放在一起像三块不同来源的插件。现在统一中性细框，
   层次只靠标题文字与序号表达——颜色在这页不承担信息量。 */
.smc__card-head { display: flex; align-items: center; justify-content: space-between; gap: var(--wf-space-2); }
.smc__card-label { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
/* 问号：极轻的圆形描边，悬停才显形（Quiet UI 的惯例——不抢注意力，但一直都在）。
   字号用 micro 而非更小的字：14px 圆里 12px 的「?」仍居中可读，且守住 <12px 的基线。
   2026-12-07：点击要在卡内摊开定义，所以 cursor 从 help 改回 pointer（help 光标暗示
   「只能看」，会劝退点击）。 */
.smc__help {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: 1px solid var(--mk-line);
  border-radius: 50%;
  background: none;
  color: var(--mk-faint);
  font: inherit;
  font-size: var(--mk-fs-micro);
  line-height: 1;
  cursor: pointer;
}
.smc__help:hover { border-color: var(--mk-muted); color: var(--mk-muted); }
.smc__help--on { border-color: var(--mk-muted); color: var(--mk-ink); }
/* 摊开的层定义：与条目同一档微字，不抢列表；左缘细线与卡片语义色对齐 */
.smc__help-note {
  margin: 0;
  padding: 4px 0 2px 8px;
  border-left: 2px solid var(--smc-ink, var(--mk-line));
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
}
.smc__card-count { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }

.smc__list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--wf-space-1); }
.smc__item {
  display: grid;
  gap: 1px;
  padding: 5px 7px;
  border-radius: var(--mk-radius-sm);
  background: color-mix(in srgb, var(--mk-line) 24%, transparent);
}
.smc__item-name { font-size: var(--mk-fs-micro); font-weight: 600; color: var(--mk-ink); line-height: 1.4; }
.smc__item-note {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
}
.smc__empty { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
/* 「还有 N 项」：与空态同一档语气——它是列表的续行说明，不是行动号召 */
.smc__more {
  justify-self: start;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  text-align: left;
  cursor: pointer;
}
.smc__more:hover { color: var(--mk-blue-text); text-decoration: underline; }
</style>
