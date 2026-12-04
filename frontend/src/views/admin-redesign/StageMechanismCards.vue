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
            <span class="mk-badge" :class="layer.badgeClass">{{ layer.label }}</span>
            <!-- 通用定义（「确定性代码，不放行就不往下走…」）每次切阶段都是同一句，
                 正文里反复占两行只会把本阶段真正的编排项往下推。改挂问号，
                 想弄清这一层是什么的人悬停即读。 -->
            <button
              type="button"
              class="smc__help"
              :title="layer.role"
              :aria-label="`${layer.label} 是什么`"
            >?</button>
          </span>
          <b class="smc__card-count">{{ layer.count }} 项</b>
        </header>

        <ul v-if="layer.items.length" class="smc__list">
          <li v-for="it in layer.items" :key="it.key" class="smc__item">
            <span class="smc__item-name">{{ it.label }}</span>
            <span v-if="it.note" class="smc__item-note">{{ it.note }}</span>
          </li>
        </ul>
        <p v-else class="smc__empty">{{ layer.empty }}</p>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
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

/* 三处数字口径不同源，卡头 title 一次讲清，避免读者拿它们互相对账 */
const countHint = computed(() => {
  const skills = props.stage?.skills.length ?? 0
  return `${props.stage?.name || ''}：名册里挂在本阶段的 LLM Skill ${skills} 个。`
    + '代码硬闸与可选决策门来自栅栏遥测，与 Skill 名册不同源，三处数字不可直接相加。'
})
</script>

<style scoped>
/* 超宽屏上限（2026-12-05 4K 走查）：3495px 宽时三张卡各 1159px，
   每张只有两三行短内容，留白比正文还多。限 2000px 并居中。 */
.smc { display: grid; gap: 8px; max-width: 2000px; margin: 0 auto; width: 100%; }
.smc__head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; }
.smc__title { margin: 0; font-size: var(--mk-fs-body); font-weight: 700; color: var(--mk-ink); }
.smc__meta { font-size: var(--mk-fs-micro); color: var(--mk-faint); }

.smc__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}
.smc__card {
  display: grid;
  align-content: start;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--mk-radius-md);
  background: var(--mk-surface);
}
.smc__card--llm { border-top: 2px solid var(--mk-blue); }
.smc__card--code { border-top: 2px solid var(--mk-teal); }
.smc__card--decision { border-top: 2px dashed var(--mk-violet-fill); }
.smc__card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.smc__card-label { display: inline-flex; align-items: center; gap: 5px; min-width: 0; }
/* 问号：极轻的圆形描边，悬停才显形（Quiet UI 的惯例——不抢注意力，但一直都在）。
   字号用 micro 而非更小的字：14px 圆里 12px 的「?」仍居中可读，且守住 <12px 的基线。 */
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
  cursor: help;
}
.smc__help:hover { border-color: var(--mk-muted); color: var(--mk-muted); }
.smc__card-count { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-variant-numeric: tabular-nums; }

.smc__list { list-style: none; margin: 0; padding: 0; display: grid; gap: 4px; }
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
</style>
