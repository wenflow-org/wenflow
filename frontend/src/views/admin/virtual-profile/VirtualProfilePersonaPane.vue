<template>
  <!-- ===== 画像 pane（原型 portrait pane）=====
       人物背景通栏 + 画像字段与能力维度并排；能力维度无数据源 → 恒渲染空态（红线）。 -->
  <section class="mk-card vp-hero">
    <div class="mk-card__head">
      <h3 class="mk-card__title">人物背景</h3>
      <!-- 来源口径（2026-12-05 走查 P0）：这里写死「由身份卡派生」，而头卡的
           archetype 兜底值是「自定义样本」——同一份来历在同一屏说了两种。
           现在两处统一走 d.sourceCard：派生实例报「由身份卡派生」，
           非派生（自定义 / 导入）报「自定义样本」。 -->
      <span class="mk-card__meta">{{ vp.heroSourceLabel }}</span>
    </div>
    <div class="vp-hero__body">
      <div class="vp-profile-scene">
        <span>主测场景</span>
        <strong>{{ vp.topScene || vp.topSceneEmpty }}</strong>
      </div>
      <!-- 背景清理（2026-12-05 P0，与 CardDetailPage 同一口径）：
           合成卡背景是机械拼接句「「<学习目标>」诉求的虚拟学习者（<类型>型）。起点与卡点：<原文>」，
           前半句把学习目标又抄了一遍（页头、故事池都已给），读起来明显是代码拼的。
           展示层剥掉模板前缀，只留角色背景本身。 -->
      <p class="vp-hero__story">{{ vp.heroStoryText || '暂无人物背景' }}</p>
      <!-- 派生备注（2026-12-05 P0）：备注是「这批实例为什么建」的操作元信息，
           不是人物背景。此前它被当成背景兜底顶到大段落，原卡背景整段消失；
           现在单独一行轻量展示，与背景互不占位。 -->
      <p v-if="vp.d?.notes" class="vp-hero__notes" :title="vp.d?.notes">
        <span class="vp-hero__notes-k">备注</span>{{ vp.d?.notes }}
      </p>
      <div v-if="vp.d?.traits?.length" class="vp-traits">
        <span v-for="t in vp.d?.traits" :key="t" class="vp-trait">{{ t }}</span>
      </div>
      <div class="vp-goal">
        <!-- 「可选」是创建表单的语言，不是读者要的限定：画像页只看值本身（2026-10-23） -->
        <span title="影响模拟行为与学习需求">长期倾向</span>
        <strong>{{ vp.goalText || '由故事产生当次学习需求' }}</strong>
      </div>
    </div>
  </section>

  <!-- 画像字段与能力维度并排：用户侧画像页是多列参数卡，这边原先两张通栏卡
       在 1280 下各留半屏空白（2026-11-12 对齐 LearnerDetail 的 .ld-pf-grid） -->
  <div class="vp-profile-grid">
  <section class="mk-card">
    <div class="mk-card__head">
      <h3 class="mk-card__title">画像字段</h3>
    </div>
    <div class="vp-profile">
      <div v-for="p in vp.d?.aiProfile" :key="p.label" class="vp-profile__row">
        <span>{{ p.label }}</span>
        <strong>{{ p.value }}</strong>
      </div>
    </div>
  </section>

  <!-- 能力维度评分（原型 portrait pane，index.html 2416-2421）：meterrow + meter；
       画像接口目前只给身份/偏好类字段（知识水平、性格基线、personalityTraits 枚举），
       没有可计量的数值化维度 → 渲染空态，不硬造评分（红线） -->
  <section class="mk-card">
    <div class="mk-card__head">
      <h3 class="mk-card__title">能力维度评分</h3>
    </div>
    <div class="vp-cardbody">
      <div v-if="vp.abilityDimensions.length" class="lsm">
        <div v-for="row in vp.abilityDimensions" :key="row.label" class="lsm__row">
          <span class="lsm__label">{{ row.label }}</span>
          <span class="lsm__track"><i :data-tone="row.tone" :style="{ width: row.pct + '%' }"></i></span>
          <span class="lsm__end"><span class="lsm__val">{{ row.value }}</span></span>
        </div>
      </div>
      <MkEmptyState
        v-else
        title="暂无能力维度评分"
        compact
      />
    </div>
  </section>
  </div>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「画像」页签 pane 的展示——人物背景、画像字段键值、能力维度评分空态。
 * 数据与派生文案由主 SFC 的组合式函数单实例提供（vp 控制器），本组件不改任何状态；
 * DOM 结构与 class 与拆分前逐字一致（样式随区块一并迁入，避免父级 scoped 选择器失效）。
 */
import { reactive, type ComputedRef } from 'vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import type { AbilityDim, Detail } from './types'

export interface PersonaPaneController {
  d: ComputedRef<Detail | undefined>
  heroSourceLabel: ComputedRef<string>
  heroStoryText: ComputedRef<string>
  topScene: ComputedRef<string>
  topSceneEmpty: ComputedRef<string>
  goalText: ComputedRef<string>
  abilityDimensions: ComputedRef<AbilityDim[]>
}

const props = defineProps<{ vp: PersonaPaneController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)
</script>

<style scoped>
/* 卡片内容区节拍（与概览 pane 同一条；区块迁出后父级 scoped 选择器不再命中，故随区块迁入） */
.vp-cardbody { padding: 4px 16px 16px; }
/* 能力维度评分的行式读数（原型 meterrow）；本页无数据源恒走空态，样式与拆分前一致 */
.lsm { display: grid; gap: var(--wf-space-2); }
.lsm__label { font-size: var(--mk-fs-micro); color: var(--mk-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lsm__track {
  display: block; height: 4px; border-radius: var(--wf-radius-pill);
  background: var(--mk-minibar-bg); overflow: hidden;
}
.lsm__track i { display: block; height: 100%; border-radius: var(--wf-radius-pill); background: var(--mk-blue); }
.lsm__track i[data-tone='ok'] { background: var(--mk-green); }
.lsm__track i[data-tone='warn'] { background: var(--mk-amber); }
.lsm__track i[data-tone='bad'] { background: var(--mk-red); }
/* 画像页人物背景：先给「主测场景」这个可核对的事实，再读故事与倾向 */
.vp-profile-scene { display: flex; gap: var(--wf-space-2); align-items: baseline; }
.vp-profile-scene span { color: var(--mk-faint); font-size: var(--mk-fs-micro); }
.vp-profile-scene strong { color: var(--mk-ink); font-size: var(--mk-fs-body); font-weight: 600; }
.vp-hero__body {
  padding: 18px 20px 20px;
  display: grid;
  gap: var(--wf-space-4);
}
.vp-hero__story {
  margin: 0;
  color: var(--mk-muted);
  font-size: var(--mk-fs-body);
  line-height: 1.8;
}
/* 派生备注：操作元信息，比人物背景轻一档（小字 + 淡色），不抢正文 */
.vp-hero__notes {
  margin: 6px 0 0;
  color: var(--mk-faint);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
}
.vp-hero__notes-k { margin-right: 6px; color: var(--mk-muted); }
.vp-traits { display: flex; gap: var(--wf-space-2); flex-wrap: wrap; }
/* 特征标签（原型 .chip 词汇：胶囊描边 + surface 底 + muted 字） */
.vp-trait {
  padding: 4px 11px;
  border-radius: var(--wf-radius-sm);
  border: 1px solid var(--mk-line);
  background: var(--mk-surface);
  color: var(--mk-muted);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
}
.vp-goal {
  display: grid;
  gap: var(--wf-space-1);
  padding: 12px 14px;
  border-radius: var(--wf-radius-xl);
  background: var(--mk-blue-bg);
}
.vp-goal span { font-size: var(--mk-fs-micro); color: var(--mk-faint); font-weight: 700; }
/* 2026-10-31 三轮评审 P3：蓝底蓝字读作超链接（「二战上岸」被当成可点）——
   静态陈述回归正文墨色，重点靠加粗与蓝底面板承载，不借链接色 */
.vp-goal strong { color: var(--mk-ink); font-size: var(--mk-fs-body); line-height: 1.45; }

/* 画像页：人物背景通栏，画像字段与能力维度并排（同 LearnerDetail 的多列参数卡） */
.vp-profile-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--wf-space-4); align-items: stretch; }
/* 拉伸到同高后，卡内内容区也吃掉剩余高度：否则等高只体现在边框上，
   内容仍贴顶，短卡内部一大片空白、长卡把卡撑高——视觉上还是「长短腿」。 */
.vp-profile-grid > .mk-card { display: flex; flex-direction: column; }
.vp-profile-grid > .mk-card > :last-child { flex: 1 1 auto; }
/* 画像字段键值对（原型 dl.kv 词汇：96px 标签列网格、行间不画线、标签 12px muted、值常规字重；
   __row 以 display:contents 透传，模板不动） */
.vp-profile {
  --kv-label: 96px;
  display: grid;
  grid-template-columns: var(--kv-label) minmax(0, 1fr);
  gap: 8px var(--wf-space-3);
  align-items: baseline;
  padding: 14px 16px;
}
.vp-profile__row { display: contents; }
.vp-profile__row span { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.vp-profile__row strong { font-weight: 400; font-size: var(--mk-fs-body); line-height: 1.55; word-break: break-word; }

/* 窄屏两栏堆叠（与 LearnerDetail 1100px 断点同档） */
@media (max-width: 1100px) {
  .vp-profile-grid { grid-template-columns: 1fr; }
}

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  .vp-hero__story { font-size: var(--mk-fs-emphasis); }
  .vp-trait { font-size: var(--mk-fs-body); }
  .vp-goal span { font-size: var(--mk-fs-micro); }
  .vp-goal strong { font-size: var(--mk-fs-emphasis); }
  .vp-trait { padding: 5px 13px; }
  .vp-goal { padding: 14px 16px; }
  .vp-profile { --kv-label: 112px; padding: 16px 18px; }
}
@media (min-width: 2800px) {
  /* zoom 1.15 档：字号升到 2800 级（17px 级） */
  .vp-hero__story { font-size: var(--mk-fs-emphasis); }
  .vp-trait { font-size: var(--mk-fs-body); }
  .vp-goal span { font-size: var(--mk-fs-micro); }
  .vp-goal strong { font-size: var(--mk-fs-emphasis); }
  .vp-trait { padding: 6px 15px; }
  .vp-goal { padding: 16px 19px; }
  .vp-profile { --kv-label: 128px; padding: 18px 21px; }
}
@media (min-width: 3600px) {
  /* zoom 1.3 档：4K 屏幕字号继续放大（≈2800 档的 1.17×，对齐 19-20px 级） */
  .vp-hero__story { font-size: calc(var(--mk-fs-body) * 1.25); }
  .vp-trait { font-size: var(--mk-fs-emphasis); }
  .vp-goal span { font-size: var(--mk-fs-emphasis); }
  .vp-goal strong { font-size: calc(var(--mk-fs-body) * 1.25); }
  .vp-trait { padding: 7px 18px; }
  .vp-goal { padding: 19px 22px; }
  .vp-profile { --kv-label: 152px; padding: 21px 25px; }
  .vp-profile__row strong { font-size: var(--mk-fs-emphasis); }
}
</style>
