<template>
  <!-- 详情页头（newui/admin hero 形态，MkDetailHero）：返回钮在壳层顶栏，页内不重复 -->
  <MkDetailHero
    :avatar="d.name.charAt(0)"
    :title="d.name"
    :sub="accountFields.some((f) => f.label === '邮箱') ? '' : d.email"
  >
    <template #pills>
      <!-- 稀疏详情（虚拟学习者常态：无路径/无概念/无课堂）不展示趋势与疲劳：
           这两项在没有学习数据时是默认值（稳定 / 低），画出来等于把「没数据」说成读数。
           2026-12-02：0 课量账号连「档案置信」也不展示——先验置信度同样不是实测；
           页头只留一条安静的「尚未开始学习」。 -->
      <span v-if="sparseAccount" class="mk-badge mk-badge--muted">尚未开始学习</span>
      <template v-else>
        <span class="mk-badge" :class="trendBadge">趋势：{{ trendText }}</span>
        <span class="mk-badge" :class="fatigueBadge">疲劳：{{ d.fatigue }}</span>
        <!-- 「档案 置信 100%」会读成两个并列词；snapshotLabel 已以「置信」开头，直接拼成「档案置信」 -->
        <span class="mk-badge" :class="snapshotBadge" :title="snapshotHint">档案{{ snapshotLabel }}</span>
      </template>
    </template>
    <template #actions>
      <LearnerUserEditButton
        :user-id="userId"
        :name="d.name"
        :email="accountEmail"
        :admin="isAdmin"
        @saved="emit('user-saved', $event)"
      />
      <button v-if="linkedVirtualProfile" type="button" class="mk-btn" title="同一账号的仿真档案视图（故事池 / 运行 / 默认预算）" @click="emit('open-virtual-profile')">
        虚拟档案 →
      </button>
      <!-- 2026-11-11（困惑测试 #15）：按钮无说明，读者不知道重算什么、会不会覆盖画像。 -->
      <button
        type="button"
        class="mk-btn"
        :disabled="recomputing"
        title="从学习记录重新生成该学习者的档案快照：同步执行（通常几秒），只重建派生快照，原始学习数据不动。结果会覆盖现有快照"
        @click="emit('recompute')"
      >
        {{ recomputing ? '重算中…' : '重算档案' }}
      </button>
    </template>
    <!-- 账号事实行（2026-12-05 六页签去重）：原先概览右栏有一张 225px 的「账号信息」卡，
         六项都是账号级静态属性——不随页签、不随路径范围变，页头才是它们的位置。
         邮箱本来就已在 hero 的 sub 里出现过一次，卡里再列一遍是同一事实两处。
         复制入口跟着搬：只给邮箱与用户 ID 两项，不逐行铺。 -->
    <template #facts>
      <div v-for="f in accountFields" :key="f.label" class="ld-hero-fact">
        <dt>{{ f.label }}</dt>
        <dd :title="f.title || undefined">
          <span :class="{ 'ld-hero-fact__mono': f.label === '用户 ID' }">{{ f.value }}</span>
          <button
            v-if="f.copy"
            type="button"
            class="ld-copy"
            :title="`复制${f.label}到剪贴板`"
            :aria-label="`复制${f.label}`"
            @click="emit('copy-account-field', f.label, f.copy)"
          >{{ copyBtnText(f.label) }}</button>
        </dd>
      </div>
    </template>
  </MkDetailHero>
</template>

<script setup lang="ts">
/**
 * 学习者详情页头（来源：views/admin/LearnerDetail.vue 的 hero 区块，2026-12 拆分）。
 * 只渲染身份 / 趋势疲劳徽章 / 账号事实行与两个页头动作；数据与动作由主 SFC 提供。
 */
import { computed } from 'vue'
import MkDetailHero from '@/components/mk/MkDetailHero.vue'
import type { Detail } from '@/composables/admin/learnerDetailShared'
import LearnerUserEditButton from './LearnerUserEditButton.vue'

const props = defineProps<{
  d: Detail
  /** 当前详情对应的账号 ID（由 LearnerDetail 的 subPage.id 传入；空串时不渲染编辑入口） */
  userId: string
  sparseAccount: boolean
  trendText: string
  trendBadge: string
  fatigueBadge: string
  snapshotLabel: string
  snapshotBadge: string
  snapshotHint: string
  accountFields: Array<{ label: string; value: string; title?: string; copy?: string }>
  copyBtnText: (key: string) => string
  linkedVirtualProfile: unknown | null
  recomputing: boolean
}>()

const emit = defineEmits<{
  (e: 'open-virtual-profile'): void
  (e: 'recompute'): void
  (e: 'copy-account-field', key: string, text?: string): void
  (e: 'user-saved', payload: { mode: 'create' } | { mode: 'edit'; id: string; name: string; email: string; admin: boolean }): void
}>()

/** 账号事实行里的邮箱（空值时退回详情 email）；角色按账号事实行读，与页面展示同源 */
const accountEmail = computed(() => {
  const fromFacts = props.accountFields.find((f) => f.label === '邮箱')?.value || ''
  return props.d.email || (fromFacts === '—' ? '' : fromFacts)
})
const isAdmin = computed(() => props.accountFields.some((f) => f.label === '角色' && f.value === '管理员'))
</script>

<style scoped>
/* 账号事实行（2026-12-05 六页签去重）：原概览右栏「账号信息」卡搬进页头 hero。
   卡里的六项都是账号级静态属性，不随页签/路径范围变；hero 的 #facts 槽承接一排内联 kv。 */
.ld-hero-fact { display: inline-flex; align-items: baseline; gap: var(--wf-space-1); min-width: 0; }
.ld-hero-fact dt { flex: none; color: var(--mk-faint); }
.ld-hero-fact dd { margin: 0; display: inline-flex; align-items: baseline; gap: var(--wf-space-1); min-width: 0; }
.ld-hero-fact dd > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--mk-muted); }
.ld-hero-fact__mono { font-family: var(--mk-mono); }
/* 值 + 复制按钮同一行：值自己省略，按钮不参与压缩（只有邮箱 / 用户 ID 有按钮） */
.ld-copy {
  flex: none;
  /* 桌面命中区：21px 复制文本补 2px 透明内衬到 25px，负外边距抵消，行高不变 */
  padding: 2px;
  margin-block: -2px;
  border: 0;
  background: none;
  color: var(--mk-blue-text);
  font: inherit;
  font-family: var(--font-sans);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  cursor: pointer;
  border-radius: var(--wf-radius-sm);
}
.ld-copy:hover { text-decoration: underline; }
.ld-copy:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 2px; }
</style>
