<template>
  <div class="ld-tabpage" id="ld-panel-memory" role="tabpanel" aria-labelledby="ld-tab-memory">
    <section v-if="memoryPaneRows.length" class="mk-card">
      <div class="mk-card__head">
        <!-- 与侧栏「记忆与复习」同名不同粒度：这里按概念逐项做 FSRS 普查，那边按用户汇总待复习量 -->
        <h3 class="mk-card__title" :title="memoryPaneTitle">{{ MEMORY_PANE_TITLE }}</h3>
        <span class="mk-card__meta" :title="memMetaTitle">{{ memMetaText }}</span>
      </div>
      <!-- 视角（按复习状态分档）：把「待复习」这一档单独拎出来看，是这张表唯一的可动作子集。
           操作列已撤（2026-10-11）：后端无单点复习接口，每行按钮都是同一个学习者级深链、
           不携带该行身份——逐行重复按钮等于暗示不存在的单点复习功能，入口收归卡头单链接。 -->
      <div class="ld-filtbar" role="group" aria-label="按复习状态筛选">
        <div class="ld-filtbar__grp">
          <button
            v-for="v in memViews" :key="v.key" type="button" class="mk-pill"
            :class="{ 'mk-pill--active': memView === v.key }" :aria-pressed="memView === v.key"
            :title="v.title" @click="emit('update:view', v.key)"
          >{{ v.label }} · {{ v.count }}</button>
        </div>
      </div>
      <div class="mk-table-scroll">
        <table class="mk-table ld-memtable">
          <!-- 列宽契约（2026-12-05 Quiet UI 降噪 · P1）：此前「知识点」列吃光剩余宽度，
               与右侧读数之间裂开一大段纯黑空白；两列都画宽色条时整页又成了双排彩虹。
               现在：知识点列有上限、读数列定宽，掌握度留一根 56px 极细单色微条当强弱锚点，
               记忆强度只出右对齐等宽数字（不再画条——两列并排画条正是噪声主源）。 -->
          <colgroup>
            <col class="ld-memtable__col-concept" />
            <col class="ld-memtable__col-meter" />
            <col class="ld-memtable__col-num" />
            <col class="ld-memtable__col-due" />
            <col class="ld-memtable__col-extract" />
            <col class="ld-memtable__col-state" />
          </colgroup>
          <thead>
            <!-- 「来源」列名与取值不符（值是回忆次数与最近回忆时间，不是来源）→ 更名；
                 2026-11-11 用户「提取史是个什么说法」：「提取」是记忆学词汇，运营读起来像数据提取，
                 列名改成「回忆记录」——它回答的就是「这个概念被想起来几次、最后一次是什么时候」。
                 lastSeenAt 一并消费（原先只出计数，最近回忆时间被 title 藏着）。 -->
            <tr>
              <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('concept')"
                title="点列头排序：按知识点名称（中文拼音序）"
                @click="emit('toggle-sort', 'concept')"
              ><button type="button" class="mk-th__btn" @click.stop="emit('toggle-sort', 'concept')">知识点<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('mastery')"
                title="与证据 / 图谱使用同一概念记录。点列头排序：升序 = 掌握度最弱的在前（没有掌握读数的行恒排末尾）"
                @click="emit('toggle-sort', 'mastery')"
              ><button type="button" class="mk-th__btn" @click.stop="emit('toggle-sort', 'mastery')">掌握度<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('strength')"
                title="点列头排序：升序 = 记忆强度最弱的在前（没有强度读数的行恒排末尾）"
                @click="emit('toggle-sort', 'strength')"
              ><button type="button" class="mk-th__btn" @click.stop="emit('toggle-sort', 'strength')">记忆强度<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('due')"
                title="点列头排序：升序 = 逾期最久的在前（没有到期时间的行恒排末尾）"
                @click="emit('toggle-sort', 'due')"
              ><button type="button" class="mk-th__btn" @click.stop="emit('toggle-sort', 'due')">复习到期<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('extract')"
                title="点列头排序：降序 = 回忆次数最多的在前"
                @click="emit('toggle-sort', 'extract')"
              ><button type="button" class="mk-th__btn" @click.stop="emit('toggle-sort', 'extract')">回忆记录<span class="mk-th__caret" aria-hidden="true"></span></button></th>
              <th scope="col" class="mk-th--sortable" :aria-sort="memSortState('state')"
                title="点列头排序：按复习状态分档（待复习 → 稳固 → 学习中 → 薄弱 → 未初始化）"
                @click="emit('toggle-sort', 'state')"
              ><button type="button" class="mk-th__btn" @click.stop="emit('toggle-sort', 'state')">状态<span class="mk-th__caret" aria-hidden="true"></span></button></th>
            </tr>
          </thead>
          <tbody>
            <!-- 降透明度只标「未初始化」（无任何记忆痕迹），不标「无强度读数」：
                 待复习行可能同样没有 retrievability（FSRS 未算出），但它恰恰是最该看的一行 -->
            <tr v-for="r in memoryRowsFiltered" :key="r.key" :class="{ 'ld-memrow--uninit': r.uninit }">
              <td class="ld-strong ld-memtable__concept" :title="r.label">{{ r.label }}</td>
              <td class="ld-memtable__mastery">
                <!-- 掌握度：保留一根 56px 极细单色微条 + 右对齐等宽数值。
                     微条只表达强弱梯度（低掌握度用克制红），不再画成通栏宽条。 -->
                <span v-if="r.mastery != null" class="ld-metric" :title="`掌握度 ${r.mastery}%`">
                  <span class="ld-metric__bar"><i :data-tone="r.masteryTone" :style="{ width: r.mastery + '%' }"></i></span>
                  <em class="ld-metric__val" :class="{ 'ld-metric__val--low': r.mastery < 40 }">{{ r.mastery }}%</em>
                </span>
                <span v-else class="ld-none">—</span>
              </td>
              <td class="ld-memtable__num">
                <!-- 记忆强度：只出右对齐等宽数字（2026-12-05 Quiet UI）。
                     与掌握度并排各画一条宽色条是整页噪声的主源，且上下两表绿/蓝撞色。 -->
                <em
                  v-if="r.strength != null" class="ld-metric__val ld-metric__val--solo"
                  :class="{ 'ld-metric__val--low': r.strength < 40 }" :title="r.strengthTitle"
                >{{ r.strength }}%</em>
                <span v-else class="ld-none">—</span>
              </td>
              <td class="ld-sub" :class="{ 'ld-due--overdue': r.overdue }" :title="r.dueAbs || undefined">{{ r.due }}</td>
              <td class="ld-sub" :title="r.seenAbs || undefined">{{ r.extract }}</td>
              <td>
                <!-- 状态：实心彩标退回「圆点 + 文字」（2026-12-05 Quiet UI）——一列全是胶囊时色块盖过读数 -->
                <span class="ld-state" :data-tone="r.tone" :title="r.stateTitle">
                  <i class="ld-state__dot" aria-hidden="true"></i>{{ r.stateText }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <!-- 空态进卡（2026-11-06 用户「有的空态是这样有的空态又是图二这样」）：
         这一段平时是一张带卡头的 mk-card（含普查口径 meta），空态却裸在页面底色上，
         与相邻的「图谱」页签（空态在图卡里）读成两套。空态占据被替换内容的容器，
         卡头保留——它交代这张表是什么，不因没有数据而消失。 -->
    <section v-else class="mk-card">
      <div class="mk-card__head">
        <h3 class="mk-card__title" :title="memoryPaneTitle">{{ MEMORY_PANE_TITLE }}</h3>
        <span class="mk-card__meta" :title="memMetaTitle">{{ memMetaText }}</span>
      </div>
      <MkEmptyState title="暂无记忆数据" :description="memoryEmptyDesc" />
    </section>
    <!-- 调度与治理（温故计划 / 归并审计 / 同族重复 / 回滚）随 MemoryReview 一并进入本页签：
         到期清单预览与上方 FSRS 普查为同一概念集，故省略（omit-due-preview）；
         归并审计与同族重复在嵌入态压缩为单行轻量状态条（compact-audit），回滚动作仍可展开触达。 -->
    <!-- 空态已由宿主卡承担：无 FSRS 行时不再挂载子组件，否则同一「没有记忆数据」会出两套文案 -->
    <MemoryReview v-if="memoryPaneRows.length" :user-id="userId" :omit-due-preview="true" :compact-audit="true" />
  </div>
</template>

<script setup lang="ts">
/**
 * 学习者详情「记忆与调度」页签（来源：views/admin/LearnerDetail.vue，2026-12 拆分）。
 * FSRS 普查表由 useLearnerMemory 派生；调度面板复用 MemoryReview 子组件。
 */
import MkEmptyState from '@/components/mk/MkEmptyState.vue'
import MemoryReview from '@/views/admin/MemoryReview.vue'
import { MEMORY_PANE_TITLE, memoryPaneTitle } from '@/composables/admin/learnerDetailShared'
import type { MemoryRow } from '@/composables/admin/useLearnerMemory'

defineProps<{
  memoryPaneRows: MemoryRow[]
  memoryRowsFiltered: MemoryRow[]
  memMetaText: string
  memMetaTitle: string
  memViews: Array<{ key: string; label: string; count: number; title: string }>
  memView: string
  memSortState: (key: string) => 'ascending' | 'descending' | 'none'
  memoryEmptyDesc: string
  userId: string
}>()

const emit = defineEmits<{
  (e: 'update:view', v: string): void
  (e: 'toggle-sort', key: string): void
}>()
</script>

<style scoped>
/* 表头筛选工具栏（记忆页签的复习状态）：默认档把噪声挡在默认视野外。 */
.ld-filtbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--wf-space-1) 14px; padding: 12px 16px; }
.ld-filtbar__grp { display: flex; flex-wrap: wrap; gap: var(--wf-space-1); }
#ld-panel-memory .mk-table-scroll { padding-bottom: 12px; }
.ld-sub { color: var(--mk-muted); font-size: var(--mk-fs-micro); }
.ld-strong { font-weight: 600; }

/* FSRS 表：未初始化行整行降噪（状态列徽章已说明原因）；逾期到期日琥珀色呼应「待复习」pill。
   2026-12-13 对比度复核：整行 opacity .55 把单元格文字压到 2.3:1，改为文字转 faint（5.07:1）。 */
.ld-memrow--uninit > td { color: var(--mk-faint); }
.ld-due--overdue { color: var(--mk-amber); font-weight: 600; }

/* ---------------- 记忆与调度总表：Quiet UI 收敛（2026-12-05 用户走查 P1） ----------------
   改前三宗噪声：
   ① 掌握度与记忆强度并排各画一条通栏宽色条（绿/蓝/琥珀共两排），整屏是彩虹；
   ② 「知识点」列吃掉剩余宽度，与右侧读数之间裂开一大段纯黑空白；
   ③ 状态列一列实心彩胶囊，色块面积压过读数本身。
   改后：知识点列留上限、读数右对齐等宽；掌握度只保一根 56px 单色微条当强弱锚点，
   记忆强度纯数字；状态退回圆点 + 文字。 */
.ld-memtable { table-layout: fixed; width: 100%; }
/* 概念列设一个实在的上限：table-layout:fixed 下 auto 会把剩余宽度全给这一列。 */
.ld-memtable__col-concept { width: 300px; }
.ld-memtable__col-meter { width: 132px; }
.ld-memtable__col-num { width: 76px; }
.ld-memtable__col-due { width: 104px; }
.ld-memtable__col-extract { width: 148px; }
.ld-memtable__col-state { width: 112px; }
/* 知识点列不设 min-width（fixed 布局里它就是弹性列），但必须有上限。 */
.ld-memtable__concept { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ld-memtable__mastery, .ld-memtable__num { text-align: right; font-variant-numeric: tabular-nums; }
.ld-memtable__mastery > .ld-metric { width: 100%; }

/* 单色微条 + 右对齐数值（掌握度列；记忆强度列只用 __val 段） */
.ld-metric { display: inline-flex; align-items: center; justify-content: flex-end; gap: var(--wf-space-2); }
.ld-metric__bar {
  flex: 0 0 56px;
  width: 56px;
  height: 4px;
  border-radius: var(--wf-radius-pill);
  background: var(--mk-minibar-bg);
  overflow: hidden;
}
.ld-metric__bar > i {
  display: block;
  height: 100%;
  border-radius: var(--wf-radius-pill);
  /* 微条不再跟着状态上色：低掌握度用红、其余统一中性蓝（单色锚点，不做三色交通灯） */
  background: var(--mk-blue);
  transition: width 0.15s ease;
}
.ld-metric__bar > i[data-tone='bad'] { background: var(--mk-red); }
.ld-metric__val {
  font-style: normal;
  font-weight: 400;
  font-size: var(--mk-admin-fs-body);
  color: var(--mk-ink-soft);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ld-metric__val--solo { display: inline-block; }
/* 低于警戒值才用克制红字点出；其余保持中性，避免一整列红绿黄的交通灯 */
.ld-metric__val--low { color: var(--mk-red); }

/* 状态：圆点 + 文字（中性灰 / 轻琥珀 / 暗灰），不再用实心彩胶囊 */
.ld-state {
  display: inline-flex;
  align-items: center;
  gap: var(--wf-space-1);
  font-size: var(--mk-admin-fs-body);
  color: var(--mk-ink-soft);
  white-space: nowrap;
}
.ld-state__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--mk-faint);
}
.ld-state[data-tone='ok'] { color: var(--mk-muted); }
.ld-state[data-tone='ok'] .ld-state__dot { background: var(--mk-faint); }
.ld-state[data-tone='warn'] .ld-state__dot { background: var(--mk-amber); }
.ld-state[data-tone='bad'] .ld-state__dot { background: var(--mk-red); }
.ld-state[data-tone='bad'] { color: var(--mk-red); }
.ld-state[data-tone='muted'] { color: var(--mk-faint); }
.ld-state[data-tone='muted'] .ld-state__dot { background: transparent; border: 1px solid var(--mk-faint); }
</style>
