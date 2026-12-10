<!--
  学习组五张表（学习路径 / 教学会话 / 目标对话 / 学习状态 / 复习积压）共用的「学习者」单元格。

  背景（2026-12-02 用户走查）：同一个「学习者」格在五页里写出了三种字重与格式——
    · 学习路径 / 目标对话：作为第 2 列却和首列一样 600；
    · 教学会话：姓名变细变小，副行还多一行邮箱；
    · 复习积压：姓名 600 之外，无邮箱账号还漏出截断 UUID。
  组件把结构定死为「头像 + 昵称 + 可选测试标」，邮箱/UUID 只进 title（悬停仍可核对），
  不再逐行多一行副文本。字重按「单主列原则」由 primary 决定：
    · primary=true  （学习者本身是第 1 列：学习状态 / 复习积压）→ 600 + 主文本色；
    · primary=false （作为第 2 列：学习路径 / 教学会话 / 目标对话）→ 400 + 次级文本色。
  表格正文默认 400，层级靠颜色而不是字重——Windows 微软雅黑只有 400/700 两档，
  500 会掉回 400、600 会跳到 700，禁止再用中间档区分层级。
-->
<template>
  <div class="mk-learner-cell">
    <MkCellAvatar :name="name" :tone="tone" />
    <div class="mk-cell-main mk-learner-cell__main">
      <div class="mk-learner-cell__line">
        <button
          v-if="interactive"
          type="button"
          class="mk-learner-cell__name mk-learner-cell__name--link"
          :class="{ 'mk-learner-cell__name--primary': primary }"
          :title="fullTitle"
          @click.stop="$emit('select')"
          @keydown.enter.stop.prevent="$emit('select')"
        >{{ displayName }}</button>
        <span
          v-else
          class="mk-learner-cell__name"
          :class="{ 'mk-learner-cell__name--primary': primary }"
          :title="fullTitle"
        >{{ displayName }}</span>
        <span v-if="isTestAccount" class="mk-badge mk-badge--sm mk-badge--test">测试</span>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import MkCellAvatar from './MkCellAvatar.vue'
import { sanitizeDisplayName } from './avatarName'

const props = withDefaults(defineProps<{
  name?: string | null
  /** 只用于悬停核对，不渲染成副行（用户拍板：格内只留头像 + 昵称 + 测试标） */
  email?: string | null
  isTestAccount?: boolean
  isVirtualLearner?: boolean
  /** 学习者是否为该表第 1 列：决定 600 / 400 */
  primary?: boolean
  /** 姓名是否作为独立详情入口（第 2 列的三页可点） */
  interactive?: boolean
}>(), {
  name: '',
  email: '',
  isTestAccount: false,
  isVirtualLearner: false,
  primary: false,
  interactive: false
})

defineEmits<{ select: [] }>()

/* 昵称降级（2026-12-05 矩阵探针）：清洗后的名字 → 「未命名」。
   只处理「名字清洗后为空」这一种情况；有名字就永远显示名字，邮箱只进 title
   （2026-12-02 五页统一的既定口径，别在这里把邮箱铺成主行）。
   假名字（字面量 undefined/null）已被 sanitizeDisplayName 归空，所以也会落到这里。 */
const displayName = computed(() => sanitizeDisplayName(props.name) || '未命名')
const tone = computed(() => (
  props.isVirtualLearner ? 'virtual' : props.isTestAccount ? 'test' : 'default'
))
const fullTitle = computed(() => {
  const email = (props.email || '').trim()
  return email ? `${displayName.value}\n${email}` : displayName.value
})
</script>

<style scoped>
.mk-learner-cell { display: flex; align-items: center; gap: 9px; min-width: 0; font-size: var(--mk-admin-fs-body); }
.mk-learner-cell__main { min-width: 0; flex: 1; }
.mk-learner-cell__line { display: flex; align-items: center; gap: var(--wf-space-1); min-width: 0; }
.mk-learner-cell__line > .mk-badge { flex: none; }
.mk-learner-cell__name {
  display: block;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
  color: var(--mk-muted);
  text-align: left;
}
/* 第 1 列主标题是整张表唯一的 600 锚点 */
.mk-learner-cell__name--primary { font-weight: 600; color: var(--mk-ink); }
.mk-learner-cell__name--link {
  border: 0;
  background: transparent;
  /* 桌面命中区：21px 文本行补 4px 透明内衬到 25px，负外边距抵消，行高不变 */
  padding: 2px 0;
  margin-block: -2px;
  font: inherit;
  font-weight: inherit;
  color: var(--mk-muted);
  cursor: pointer;
}
.mk-learner-cell__name--link.mk-learner-cell__name--primary { color: var(--mk-ink); font-weight: 600; }
.mk-learner-cell__name--link:hover { color: var(--mk-blue-text); }
/* 触控热区（2026-12-03 多分辨率走查 P2-3）：姓名入口在手机 / 平板上只有 23px 高，手指点不中。
   触控档纵向补内边距到 39px（仓库触控地板：任何可点元素不低于 36），负外边距抵消增量，
   文字位置与行高不变；右侧「测试」徽章与名称只隔 6px，横向不扩。 */
@media (hover: none), (pointer: coarse), (max-width: 1024px) {
  .mk-learner-cell__name--link {
    padding-block: var(--mk-space-2);
    margin-block: calc(-1 * var(--mk-space-2));
  }
}
</style>
