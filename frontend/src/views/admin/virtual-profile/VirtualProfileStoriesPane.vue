<template>
  <section class="mk-card">
    <div class="mk-card__head">
      <!-- 计数取池总数（tab 角标同源）；筛选命中数在筛选行与本卡 meta 里另给，
           避免筛 0 时标题读成「池子里 0 条」而与页签角标打架（2026-12-01 走查）。 -->
      <h3 class="mk-card__title">故事池 · {{ vp.stories.length }}
        <span v-if="vp.storyFilter" class="mk-card__meta">命中 {{ vp.displayStories.length }}</span>
      </h3>
      <span class="vp-stories__budget-rule" title="故事单独设置的预算优先于默认运行预算；留空的字段沿用默认值">预算规则：故事单独设置优先，留空按默认预算</span>
    </div>
    <!-- 2026-12-09 文案降噪：原有一句「故事决定这一轮模拟的学习需求。行内「运行此故事」会预选该故事，
         发起后可在「运行记录」看阶段与结果。」——它把行内按钮的行为与页签去向整段说明了一遍，
         属卡内常驻 E 类。行内按钮文案本身已自明，整句撤除。 -->
    <!-- 批量条（2026-12-01 走查）：全选与复选框同侧，不再甩到卡头最右端跨屏对齐。
         2026-12-05：只有 1 条故事时「全选」没有任何选择意义（勾了也只能得到它本身），
         悬空摆一个全选框反而让人以为还有别的故事没显示。单条时不出批量条。 -->
    <div v-if="isLive && vp.displayStories.length > 1" class="vp-stories__bulk">
      <label class="vp-story-select-all" :title="vp.allStoriesSelected ? '取消全选' : '全选所有故事'">
        <input type="checkbox" :checked="vp.allStoriesSelected" @change="vp.toggleAllStories()" aria-label="全选故事" />
        <span>{{ vp.selectedStoryKeys.size ? `已选 ${vp.selectedStoryKeys.size}` : '全选' }}</span>
      </label>
      <template v-if="vp.selectedStoryKeys.size">
        <button type="button" class="mk-btn mk-btn--sm mk-btn--primary" :disabled="vp.running" title="为每个勾选的故事启动一次新的实验运行" @click="vp.batchRunStories()">批量发起实验</button>
        <button type="button" class="mk-btn mk-btn--sm" :disabled="vp.storyBusy" title="对勾选故事的最新运行开启自动运行（不新建运行，已运行的自动跳过）" @click="vp.batchAutopilotStories('start')">开启自动运行</button>
        <button type="button" class="mk-btn mk-btn--sm" :disabled="vp.storyBusy" title="停止勾选故事最新运行的自动运行（学习进度保留）" @click="vp.batchAutopilotStories('stop')">停止自动运行</button>
        <button type="button" class="mk-btn mk-btn--sm mk-btn--danger" :disabled="vp.storyBusy" title="删除勾选的故事（不可恢复）" @click="vp.batchRemoveStories()">批量删除</button>
      </template>
    </div>
    <!-- 故事池三态：加载失败（接口挂了，不是没故事）/ 底层无故事 / 筛选无匹配 -->
    <MkEmptyState
      v-if="isLive && vp.storiesLoadFailed"
      tone="error"
      title="故事池加载失败"
      description="暂时无法读取该虚拟学习者的故事列表，可重试；这不是「没有故事」。"
      action-text="重试"
      compact
      @action="vp.retryStories()"
    />
    <MkEmptyState
      v-else-if="isLive && !vp.stories.length"
      title="故事池为空"
      description="还没有为这个虚拟学习者生成故事。"
      compact
    />
    <!-- 卡内列表筛选后 0 行 / 空列表：一行式内联空态（MkEmptyState + --line 修饰），
         不再用页私有 .vp-none（审核 2026-10-06 低 [97]） -->
    <!-- 筛选后 0 行：一行式内联提示（2026-12-01 走查：此前用块级空态承载文案+链接，
         图标被拉去居中、文案贴左边，读作两个残块） -->
    <p
      v-else-if="isLive && !vp.displayStories.length && vp.storyFilter"
      class="mk-empty--line vp-filter-empty"
    >
      当前筛选无匹配
      <button type="button" class="mk-link" @click="vp.storyFilter = ''">查看全部故事</button>
    </p>
    <MkEmptyState v-else-if="!isLive && !vp.displayStories.length" :class="LINE_EMPTY" title="还没有故事。" />
    <div v-if="vp.displayStories.length" class="vp-stories">
      <div
        v-for="(s, i) in vp.displayStories"
        :key="s.id || i"
        class="vp-story"
        :class="{ 'is-selected': vp.selectedStoryId === (s.id || String(i)) }"
      >
        <!-- 列表行（#72）：整行点击已退役（内嵌 checkbox 与按钮，整行 role=button 会把
             可聚焦后代包进可点区域造成误触，判例见 VirtualLearners 名称格）；入口收敛到
             标题格 role=button + Enter/Space，checkbox 与操作区不再落在 role=button 之内 -->
        <div class="vp-story__row">
          <label class="vp-story__checkbox" :class="{ 'is-checked': vp.selectedStoryKeys.has(storyKey(s, i)) }" :title="vp.selectedStoryKeys.has(storyKey(s, i)) ? '取消勾选' : '勾选（可批量发起实验 / 删除）'" @click.stop>
            <input
              type="checkbox"
              :checked="vp.selectedStoryKeys.has(storyKey(s, i))"
              :aria-label="`勾选 ${s.title}`"
              @change="vp.toggleStorySelect(s, i)"
            />
          </label>
          <div class="vp-story__main">
            <div class="vp-story__meta">
              <strong
                class="vp-story__title"
                role="button"
                tabindex="0"
                :aria-pressed="vp.selectedStoryId === (s.id || String(i))"
                :title="s.latestRun?.sessionId ? '打开该故事最新运行的详情' : '选中该故事。还没有运行，可用「运行此故事」开一次实验'"
                @click="vp.selectStory(s, i)"
                @keydown.enter.prevent="vp.selectStory(s, i)"
                @keydown.space.prevent="vp.selectStory(s, i)"
              >{{ s.title }}</strong>
              <!-- 故事模板生命周期只在「还没有运行」时出：一旦有 latestRun（哪怕旧数据
                   没带 sessionId），下方 RunStateBadge 就是这一行唯一的状态，
                   避免同一行出现两个一模一样的绿色「✓ 已完成」（走查 2026-11-12 / 2026-12-05）。 -->
              <span v-if="!s.latestRun && storyStatusMeta(s).text" class="mk-badge" :class="storyStatusMeta(s).cls">
                {{ storyStatusMeta(s).text }}
              </span>
              <span v-if="storyBudgetBadge(s)" class="vp-story__budget-badge" :title="'故事单独预算：' + storyBudgetBadge(s) + '；优先于默认运行预算（留空字段按默认）'">已设故事预算</span>
            </div>
            <p class="vp-story__outline" :title="s.outline || undefined">
              {{ s.outline || '还没有概述。' }}
              <button
                v-if="isLive && !s.outline"
                type="button"
                class="mk-link"
                @click.stop="vp.openEditStory(i, poolIndex(s, i))"
              >补充</button>
            </p>
            <div class="vp-story__stats">
              <span v-if="(s.runCount || 0) > 0" class="vp-story__stats-item" title="共运行次数">运行 {{ s.runCount }} 次</span>
              <span v-if="stageCountsText(s)" class="vp-story__stats-item" title="运行进度：目标对话 / 路径规划 / 教学回合 的累计运行数（0 段省略）">{{ stageCountsText(s) }}</span>
              <!-- 双轴状态：生命周期徽章（轴 A）+ 阶段条（轴 B）；与一级页同源组件。
                   判据用 latestRun 而不是 sessionId：旧数据里终态运行可能没写会话指针，
                   只看 sessionId 会把它读成「未运行」。 -->
              <template v-if="s.latestRun">
                <RunStateBadge :status="vp.storyRunState(s)" :label="vlabRunLabel(vp.storyRunState(s))" :hint="`${formatRunResult(s.latestRun?.status || '')} · ${runTimeTitle(s.latestRun)}`" :pulse="false" />
                <RunStageBar
                  :stage="s.latestRun?.currentStage || null"
                  :status="vp.storyRunState(s)"
                  :task-progress="null"
                  :show-task-text="false"
                />
              </template>
              <span v-else class="vp-story__latest">未运行</span>
            </div>
          </div>
          <div class="vp-story__ops">
            <!-- 2026-12-05 入口收口：故事行不再亮实心蓝主按钮——
                 行内只留「运行此故事」（细线次按钮，预填该故事开抽屉）与
                 「进入座舱」（已有会话时查看进度）。主操作全页唯一，在页头。 -->
            <button
              v-if="['running', 'paused'].includes(vp.storyRunState(s)) && s.latestRun?.sessionId"
              type="button"
              class="mk-btn mk-btn--sm"
              :title="vp.storyRunState(s) === 'paused' ? '打开运行详情查看进度或继续' : '打开运行详情查看实时进度'"
              @click="vp.openSessionCockpit(String(s.latestRun.sessionId))"
            >查看运行</button>
            <button v-else type="button" class="mk-btn mk-btn--sm" :disabled="vp.running" :title="'用这个故事发起一次新实验：弹窗里已预选该故事'" @click="vp.runStory(s, i)">
              {{ vp.running ? '进行中…' : '运行此故事' }}
            </button>
            <!-- 低频操作收进 ⋯ 菜单：卡片只留上面这一颗主操作 -->
            <div class="mk-menu">
              <button
                type="button"
                class="mk-menu__btn"
                aria-label="更多故事操作"
                aria-haspopup="menu"
                :aria-expanded="menu.openMenu === `story-${storyKey(s, i)}`"
                @click.stop="menu.toggleMenu(`story-${storyKey(s, i)}`)"
              >⋯</button>
              <div v-if="menu.openMenu === `story-${storyKey(s, i)}`" class="mk-menu__pop" :style="menu.popStyle" @click.stop>
                <button type="button" class="mk-menu__item" :disabled="vp.storyBusy" title="编辑故事：标题、概述、本故事单独预算（留空按默认运行预算）" @click="vp.openEditStory(i, poolIndex(s, i)); menu.closeMenu()">编辑</button>
                <!-- 场景诊断（#73）：scenario-designer 的隐藏字段此前直接铺在行内（含原始 JSON），
                     每行都多一块噪声；收进弹窗，列表只留标题/概述/运行态 -->
                <button v-if="hasStoryDiagnostics(s)" type="button" class="mk-menu__item" title="查看场景设计诊断：易误诊、隐藏细节、行为钩子、目标种子与披露计划" @click="vp.openStoryDiag(s); menu.closeMenu()">场景诊断</button>
                <!-- 深链到真实教学对象（#73）：projection 由后端逐故事产出（真实 Goal/Path/Learn 绑定），
                       此前映射了却不渲染，页面没有「从故事跳到真实教学对象」的入口 -->
                <button v-if="s.projection?.formal?.goal" type="button" class="mk-menu__item" title="打开该故事最新运行绑定的真实目标对话（以该虚拟学习者身份浏览）" @click="vp.openProjection(s.projection?.formal?.goal)">看真实目标对话</button>
                <button v-if="s.projection?.formal?.path" type="button" class="mk-menu__item" title="打开该故事最新运行绑定的真实学习路径" @click="vp.openProjection(s.projection?.formal?.path)">看学习路径</button>
                <button v-if="s.projection?.formal?.learning" type="button" class="mk-menu__item" title="打开该故事最新运行绑定的真实学习任务" @click="vp.openProjection(s.projection?.formal?.learning)">看学习任务</button>
                <button type="button" class="mk-menu__item mk-menu__item--danger" :disabled="vp.storyBusy" title="删除该故事（不可恢复）" @click="vp.removeStory(poolIndex(s, i), s.title); menu.closeMenu()">删除</button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * 从 frontend/src/views/admin/VirtualProfile.vue 拆出（2026-12-14 结构拆分）。
 * 职责边界：「故事池」页签 pane 的列表展示与行内交互（筛选结果、多选批量条、故事行、
 * 行内 ⋯ 菜单、场景诊断入口、投影深链入口）。
 * 筛选/选择/批量/编辑/生成状态由主 SFC 的组合式函数单实例提供（vp 控制器）；
 * ⋯ 菜单状态同样来自主 SFC 的 useRowMenu（menu 控制器），与页头菜单共用同一份 openMenu，
 * 保证「同时只有一个菜单打开」的既有行为。DOM 结构与 class 与拆分前逐字一致。
 */
import { reactive, type Ref } from 'vue'
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import RunStateBadge from '../RunStateBadge.vue'
import RunStageBar from '../RunStageBar.vue'
import { isLive } from '../store'
import { LINE_EMPTY } from './constants'
import { storyKey, poolIndex } from './mapping'
import {
  formatRunResult,
  hasStoryDiagnostics,
  runTimeTitle,
  stageCountsText,
  storyBudgetBadge,
  storyStatusMeta,
  vlabRunLabel
} from './format'
import type { useVirtualProfileStories } from '@/composables/admin/useVirtualProfileStories'

export type StoriesPaneController = ReturnType<typeof useVirtualProfileStories>

/** 行内 ⋯ 菜单（主 SFC 的 useRowMenu 单实例） */
export interface RowMenuController {
  openMenu: Ref<string>
  toggleMenu: (id: string) => void
  closeMenu: (restoreFocus?: boolean) => void
  popStyle: Ref<Record<string, number | string>>
}

const props = defineProps<{ vp: StoriesPaneController; menu: RowMenuController }>()
/** 控制器里的 ref 在模板中按值使用（reactive 顶层解包），state 仍只有主 SFC 一份 */
const vp = reactive(props.vp)
const menu = reactive(props.menu)
</script>

<style scoped>
.vp-stories__budget-rule { margin-left: auto; max-width: 58%; font-size: var(--mk-fs-micro); line-height: 1.5; color: var(--mk-muted); text-align: right; }
/* 批量条：全选与下面的行复选框同一条左基线（2026-12-01 走查） */
.vp-stories__bulk {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--wf-space-2);
  padding: 0 16px 10px;
}
/* 筛选 0 行：一行内联提示 + 复位链接 */
.vp-filter-empty { display: flex; align-items: center; flex-wrap: wrap; gap: var(--wf-space-2); }
/* ===== 故事池：列表（选中 → 运行目标；展开 → 详情区） ===== */
.vp-stories { display: grid; gap: 0; padding: 12px; }

.vp-story {
  position: relative;
  display: grid;
  min-width: 0;
  border-top: 1px solid var(--mk-line);
}
.vp-story:first-child { border-top: 0; }

/* 列表行（#72）：整行点击已退役——行容器不再是可点元素（内嵌 checkbox/按钮，
   整行 pointer 光标是对「点了没反应」的假承诺）；入口收敛到标题格 */
.vp-story__row {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  padding: 12px 14px;
  min-width: 0;
  transition: background 0.12s ease;}
/* 行悬停中性底（原型 .tbl tbody tr:hover 词汇），选中才上蓝。
   选中态此前还画了一个 radio 圈，与左侧批量 checkbox 并排成「两个圆」；
   单选用标题可点 + 行底色表达，圆点撤除（2026-10-24 用户「故事池设计得太乱」）。 */
.vp-story__row:hover { background: var(--mk-hover-surface); }
/* 「当前故事」标记（2026-12-06 走查 P1 二次）：底色与蓝描边全部撤掉，只保留 2px
   左侧蓝轨——「正在看的这一条」是位置标记，「已勾选」是复选框，两种选态不再共用蓝色语言。
   唯一一条故事也不再自动选中（见 loadDetail 里的 selectedStoryId 处理）。 */
.vp-story.is-selected::before {
  content: '';
  position: absolute;
  inset-block: 8px;
  inset-inline-start: 0;
  width: 2px;
  border-radius: var(--wf-radius-xs);
  background: var(--mk-blue);
}
/* 多选 checkbox（对齐一级页批量操作） */
.vp-story__checkbox {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.vp-story__checkbox input {
  width: 15px;
  height: 15px;
  accent-color: var(--mk-blue, var(--mk-blue-fill));
  cursor: pointer;
}
.vp-story-select-all {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  cursor: pointer;
  white-space: nowrap;
}
.vp-story-select-all input { width: 14px; height: 14px; accent-color: var(--mk-blue, var(--mk-blue-fill)); cursor: pointer; }
/* 主区：标题行 + 简述 + 统计行 */
.vp-story__main {
  display: grid;
  gap: var(--wf-space-1);
  min-width: 0;
  flex: 1 1 auto;
}
.vp-story__meta {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
}
.vp-story__title {
  font-size: var(--mk-fs-body);
  font-weight: 800;
  line-height: 1.4;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  /* 标题格 = 该故事的入口（#72）：可点 + 键盘焦点环 */
  cursor: pointer;
  border-radius: var(--wf-radius-xs);
}
.vp-story__title:hover { color: var(--mk-blue-text); }
.vp-story__title:focus-visible { outline: 2px solid var(--mk-blue); outline-offset: 1px; }
.vp-story__budget-badge {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-amber);
  background: var(--mk-amber-bg);
  border: 1px solid transparent;
  padding: 1px 8px;
  border-radius: var(--wf-radius-sm);
  flex-shrink: 0;
  white-space: nowrap;
}
/* 简述：单行截断，次要文字色 */
.vp-story__outline {
  margin: 0;
  /* 宽屏（2K/4K）下故事概述不再横跨整屏：76ch 是中文约 38 个字的扫读上限 */
  /* 76ch → 76em（ch 在中文下只有汉字的 0.58 倍，原值实际只放 44 字） */
  max-width: 76em;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 统计行：运行次数 / 阶段进度（中文术语）/ 最近结果 */
.vp-story__stats {
  display: flex;
  align-items: center;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  min-width: 0;
}
.vp-story__stats-item {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-weight: 600;
  white-space: nowrap;
}
/* 统计项图标已撤（2026-10-14 用户质询「怎么会有 emoji」）：原 --runs/--stages 两个修饰类只为挂
   时钟 / 折线 emoji 前缀，而文案本身已写明「运行 N 次」与「会话进度」，前缀纯装饰。管理端不用
   emoji（判例 AchIcon：2026-09-14 摘除后端成就图标那批）；修饰类随之从模板摘掉，不留空类。 */
/* 最近结果占位：与运行次数/阶段计数同属统计行，不再 margin-left:auto 甩到最右
   （此前「未运行」浮在运行按钮旁，和左侧统计脱节）。 */
.vp-story__latest {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-faint);
  white-space: nowrap;
  flex-shrink: 0;
}
/* 行内操作 */
.vp-story__ops {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  flex-shrink: 0;
}
.vp-story__ops .mk-link { font-size: var(--mk-fs-micro); }

/* ========== 大屏/4K 适配（全站 mk 体系档位：≥2000px 字号放大；zoom 档 ≥2800px→1.15、≥3600px→1.3） ========== */
@media (min-width: 2000px) {
  .vp-story__title { font-size: var(--mk-fs-body); }
  .vp-story__outline { font-size: var(--mk-fs-micro); }
  .vp-story__stats-item { font-size: var(--mk-fs-micro); }
  .vp-story__latest { font-size: var(--mk-fs-micro); }
  .vp-stories { gap: var(--wf-space-2); padding: 14px; }
  .vp-story__row { padding: 10px 16px; }
}
@media (min-width: 2800px) {
  .vp-story__title { font-size: var(--mk-fs-body); }
  .vp-story__outline { font-size: var(--mk-fs-micro); }
  .vp-story__stats-item { font-size: var(--mk-fs-micro); }
  .vp-story__latest { font-size: var(--mk-fs-micro); }
  .vp-stories { gap: var(--wf-space-3); padding: 16px; }
  .vp-story__row { padding: 12px 20px; }
}
@media (min-width: 3600px) {
  .vp-story__title { font-size: var(--mk-fs-emphasis); }
  .vp-story__outline { font-size: var(--mk-fs-emphasis); }
  .vp-story__stats-item { font-size: var(--mk-fs-emphasis); }
  .vp-story__latest { font-size: var(--mk-fs-body); }
  .vp-stories { gap: var(--wf-space-3); padding: 19px; }
  .vp-story__row { padding: 15px 24px; }
}
</style>
