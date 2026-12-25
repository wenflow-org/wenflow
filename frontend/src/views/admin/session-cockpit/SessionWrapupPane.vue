<template>
        <section role="tabpanel" :id="`cp-tabpanel-wrapup`" :aria-labelledby="`cp-tab-wrapup`" class="mk-card">
          <!-- 未进入：与其它页签共用 MkEmptyState 空态，不再手写两行小字（2026-12-18 用户走查） -->
          <CockpitEmpty v-if="stepState('wrapup') === 'idle'" title="还没有课后总结" description="课堂收尾后，这里会生成评估与总结。" />
          <template v-else>

          <!-- 2026-11-30 用户「顶部横排课表撑不住多课」：复用「学习」页签的左课表 / 右正文双栏。
               左侧列全路径课程（有总结的可点、没有的置灰），右侧只展示选中课的评估与总结。 -->
          <div class="cp-wrapup-layout" :class="{ 'cp-wrapup-layout--notree': !lessonTree.length }">
            <CockpitLessonTree
              v-if="lessonTree.length"
              class="cp-wrapup-tree"
              :groups="lessonTree"
              :active-task-id="selectedWrapupLesson?.taskId"
              label="选择课程总结"
              variant="wrapup"
              :number-of="lessonNumber"
              :is-disabled="wrapupLessonDisabled"
              :title-of="wrapupLessonTitle"
              @select="onWrapupSelect"
            />

            <div class="cp-wrapup-pane">
            <div v-if="selectedWrapupLesson" class="cp-wrapup-lesson">
              第 {{ lessonNumber(selectedWrapupLesson.taskId) }} 课 · {{ selectedWrapupLesson.title }}
              <span v-if="wrapupSourceLine" class="cp-wrapup-lesson__src">{{ wrapupSourceLine }}</span>
            </div>

            <!-- 路径调整建议（2026-12-05 归位）：建议本就是这节课的课后评估产物，
                 主阵地就该在这里。此前它被抬成横跨四阶段的全局黄条，出处断链。
                 三要素齐全：出处（第 X 课后 · 时间）+ 正文 + 处理状态。
                 配色按 Quiet UI：1px 中性细框，只有状态词用色，不刷黄底。 -->
            <section v-if="currentAdvisoryMeta" class="cp-advcard" aria-label="路径调整建议">
              <header class="cp-advcard__head">
                <span class="cp-advcard__origin">{{ currentAdvisoryMeta.origin }}</span>
                <span
                  class="cp-advcard__status"
                  :class="`cp-advcard__status--${currentAdvisoryMeta.statusKey}`"
                >{{ currentAdvisoryMeta.statusText }}</span>
              </header>
              <p v-if="currentAdvisoryMeta.title" class="cp-advcard__title">{{ currentAdvisoryMeta.title }}</p>
              <p v-if="currentAdvisoryMeta.text" class="cp-advcard__body">{{ currentAdvisoryMeta.text }}</p>
              <footer v-if="currentAdvisoryMeta.learnerNote" class="cp-advcard__foot">
                {{ currentAdvisoryMeta.learnerNote }}
              </footer>
            </section>

          <!-- 2026-11-30：顶部浅蓝读数条退役——全局课数已在步点右上角，本节轮次/理解率
               在下方卡片头；这里只保留「评估与控制态」这一块高信号信息。 -->

          <!-- 评估与控制态（2026-11-24）：四格核心指标 + 单行控制键值。
               本节评估与影子统计合并到同一张卡，避免同一组数字写两遍。 -->
          <div v-if="wrapupMetricCards.length || wrapupControlItems.length" class="cp-state">
            <div class="cp-state__head">
              <span class="cp-state__title">评估与控制态</span>
            </div>
            <div v-if="wrapupMetricCards.length" class="cp-state__metrics">
              <div v-for="card in wrapupMetricCards" :key="card.key" class="cp-metric">
                <div class="cp-metric__head">
                  <span class="cp-metric__label">{{ card.label }}</span>
                  <span v-if="card.tier" class="cp-metric__tier">{{ card.tier }}</span>
                </div>
                <strong class="cp-metric__value">{{ card.value }}</strong>
                <span v-if="card.note" class="cp-metric__note">{{ card.note }}</span>
              </div>
            </div>
            <div v-if="wrapupControlItems.length" class="cp-state__control">
              <span v-for="item in wrapupControlItems" :key="item.label" class="cp-state__kv">
                <span class="cp-state__k">{{ item.label }}</span>
                <b class="cp-state__v">{{ item.value }}</b>
              </span>
              <span v-if="wrapupDistressText" class="cp-state__flag" title="弃课锁最长生效 72 小时">{{ wrapupDistressText }}</span>
            </div>
          </div>

          <!-- 选中课的总结正文：课程切换条已在上方，这里不再重复列课，也不再另起一套「单课总结」。 -->
          <div v-if="wrapupLessonRows.length || summaryLessonWrapup" class="cp-wrapup-detail">
            <MkSkeleton v-if="teachingDetailLoading && !summaryLessonWrapup" variant="rows" :count="3" :h="12" :radius="4" />
                            <div v-else-if="summaryLessonWrapup" class="cp-lesson-wrapup" :class="{ 'is-degraded': summaryLessonWrapup.degraded }">
                  <div class="cp-lesson-wrapup__head">
                    <span class="cp-lesson-wrapup__badge" :class="{ 'is-degraded': summaryLessonWrapup.degraded }">
                      {{ summaryLessonWrapup.degraded ? '降级总结 · 本课未完整结束' : '本课总结' }}
                    </span>
                    <span class="cp-lesson-wrapup__scores">
                      <span v-if="summaryLessonWrapup.duration" class="cp-lesson-wrapup__score">{{ summaryLessonWrapup.duration }} 分钟</span>
                      <span v-if="summaryLessonWrapup.turnCount" class="cp-lesson-wrapup__score">{{ summaryLessonWrapup.turnCount }} 轮对话</span>
                      <span v-if="summaryLessonWrapup.avgUnderstanding !== null" class="cp-lesson-wrapup__score">理解 {{ Math.round(summaryLessonWrapup.avgUnderstanding * 100) }}%</span>
                      <span v-if="summaryLessonWrapup.avgEngagement !== null" class="cp-lesson-wrapup__score">参与 {{ Math.round(summaryLessonWrapup.avgEngagement * 100) }}%</span>
                      <!-- 正常态不挂标签：只有规则回退等非默认来源才在卡片右上角提示。 -->
                      <span v-if="wrapupSourceBadge" class="mk-badge mk-badge--sm mk-badge--muted">{{ wrapupSourceBadge }}</span>
                    </span>
                  </div>
                  <div class="cp-lesson-wrapup__body">
                    <p
                      v-if="summaryLessonWrapup.degraded"
                      class="cp-lesson-wrapup__notice"
                      title="超时或提前中断会使总结降级：仅保留基础学习记录，完整练习建议与课堂评价不生成。"
                    >
                      本节总结为降级版（未完整结束）
                    </p>
                    <!-- 桌面双栏（2026-12-01）：左栏只读长文本；右栏放知识点掌握度与练习建议，
                         两栏高度/密度持平，右缘不再留死白。 -->
                    <CockpitEmpty
                      v-if="!hasWrapupBody"
                      title="本课尚未生成总结正文"
                      description="当前仅有课次记录，暂无可展示的摘要、评估或知识点总结。"
                    />
                    <div v-else class="cp-lesson-wrapup__grid">
                      <div class="cp-lesson-wrapup__col">
                        <!-- 主题摘要 / 学习评估（2026-10-12 走查）：门槛读这两个字段、卡身却从未渲染——
                             真实课堂的 wrapup 恰好只有这几项，此前卡显示「✓ 本课总结」但正文空空 -->
                        <div v-if="summaryLessonWrapup.topicSummary" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">主题摘要</span>
                          <p class="cp-lesson-wrapup__text">{{ summaryLessonWrapup.topicSummary }}</p>
                        </div>
                        <!-- 学习评估拆成「亮点 / 改进」两条独立行：原文是一句 `亮点：…改进：…`，
                             混写后既分不出表扬还是纠偏，换行也横跨整个面板。 -->
                        <div v-if="lessonEvaluationParts.good || lessonEvaluationParts.improve || lessonEvaluationParts.unlabeled" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">学习评估</span>
                          <p v-if="lessonEvaluationParts.unlabeled" class="cp-lesson-wrapup__text">{{ lessonEvaluationParts.unlabeled }}</p>
                          <div v-if="lessonEvaluationParts.good" class="cp-lesson-wrapup__eval-block cp-lesson-wrapup__eval-block--good">
                            <span class="cp-lesson-wrapup__eval-label cp-lesson-wrapup__eval-label--good">亮点</span>
                            <p class="cp-lesson-wrapup__text">{{ lessonEvaluationParts.good }}</p>
                          </div>
                          <div v-if="lessonEvaluationParts.improve" class="cp-lesson-wrapup__eval-block cp-lesson-wrapup__eval-block--warn">
                            <span class="cp-lesson-wrapup__eval-label cp-lesson-wrapup__eval-label--warn">改进</span>
                            <p class="cp-lesson-wrapup__text">{{ lessonEvaluationParts.improve }}</p>
                          </div>
                        </div>

                        <!-- 关键收获 -->
                        <div v-if="summaryLessonWrapup.keyTakeaways.length" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">关键收获</span>
                          <ul class="cp-lesson-wrapup__takeaways">
                            <li v-for="(t, i) in summaryLessonWrapup.keyTakeaways" :key="i">{{ t }}</li>
                          </ul>
                        </div>
                      </div>

                      <aside class="cp-lesson-wrapup__col cp-lesson-wrapup__col--side">
                        <!-- 知识点掌握：概念名居左，状态 / 120px 进度条 / 百分比贴右缘单行排，
                             条不再整行铺开后在右栏留下大片死白 -->
                        <div v-if="summaryLessonWrapup.knowledgeItems.length" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">知识点掌握</span>
                          <div v-for="k in summaryLessonWrapup.knowledgeItems" :key="k.name" class="cp-lesson-wrapup__kp" :class="{ 'is-unverified': k.evidenceUnverified }">
                            <span class="cp-lesson-wrapup__kp-name">{{ k.name }}</span>
                            <!-- #134：wrapup skill 未找到回链证据时打的标记，首次有读取方（此前全库零消费） -->
                            <span v-if="k.evidenceUnverified" class="cp-lesson-wrapup__kp-unverified" title="完成时未找到该点的课内回链证据，掌握结论未经核实">证据未核实</span>
                            <span class="cp-lesson-wrapup__kp-status cp-know-state" :data-tone="knowledgeStateTone(k.status)">{{ knowledgeStatusText[k.status] || k.status }}</span>
                            <span class="mk-minibar cp-lesson-wrapup__kp-bar"><i class="mk-minibar__fill" :data-tone="knowledgeBarTone(k.status)" :style="{ width: Math.min(100, Math.max(0, k.progress || 0)) + '%' }"></i></span>
                            <!-- 口径（2026-12-08 外部走查 P1-3）：本格左侧状态与右侧百分比是两维，
                                 与上图「已掌握 d/t」同一判例。读作「学习中 90%」时容易被当成掌握度 90%，
                                 补一条 title 说明它只是进度读数。 -->
                            <span
                              class="cp-lesson-wrapup__kp-val mono"
                              :title="`进度 ${Math.round(k.progress || 0)}%（progress 读数，不是掌握度）；当前状态「${knowledgeStatusText[k.status] || k.status}」按平台 status 判定`"
                            >{{ Math.round(k.progress || 0) }}%</span>
                          </div>
                        </div>

                        <!-- 练习建议：从长文本左栏挪到知识点下方，让右栏密度与左栏持平 -->
                        <div v-if="summaryLessonWrapup.practiceAdvice" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">练习建议</span>
                          <p class="cp-lesson-wrapup__text">{{ summaryLessonWrapup.practiceAdvice }}</p>
                        </div>

                        <!-- 困惑点 -->
                        <div v-if="summaryLessonWrapup.confusionPoints.length" class="cp-lesson-wrapup__section">
                          <span class="cp-lesson-wrapup__section-title">困惑点</span>
                          <ul class="cp-lesson-wrapup__takeaways">
                            <li v-for="(c, i) in summaryLessonWrapup.confusionPoints" :key="i">{{ c }}</li>
                          </ul>
                        </div>
                      </aside>
                    </div>

                    <!-- 情绪 & 认知 -->
                    <div v-if="summaryLessonWrapup.dominantCognitiveLevel" class="cp-lesson-wrapup__meta-row">
                      <span v-if="summaryLessonWrapup.dominantCognitiveLevel">认知: {{ summaryLessonWrapup.dominantCognitiveLevel }} → {{ summaryLessonWrapup.lastCognitiveLevel }}</span>
                      <!-- 情绪计数：原为四个表情前缀（对应正面/中性/受挫/困惑四档），2026-10-14 与自动驾驶
                           状态行同批撤除——同行「认知」「疲劳风险」都是纯文字，表情只重复了后面的数字
                           含义；改词表后读者不必先认表情再对号。 -->
                      <span>情绪: 正面 {{ summaryLessonWrapup.positiveEmotions }} · 中性 {{ summaryLessonWrapup.neutralEmotions }} · 受挫 {{ summaryLessonWrapup.frustratedEmotions }} · 困惑 {{ summaryLessonWrapup.confusedEmotions }}</span>
                      <span v-if="summaryLessonWrapup.fatigueRisk">疲劳风险: {{ summaryLessonWrapup.fatigueRisk }}</span>
                    </div>
                  </div>
                </div>
            <CockpitEmpty v-else-if="teachingDetailFailed" tone="error" title="该课总结获取失败" description="请稍后重试。" />
            <CockpitEmpty v-else title="该课暂无可显示的总结" description="这节课的课后总结尚未生成，稍后会显示在这里。" />
          </div>

          <!-- 会话未加载先骨架；空态仅在确实加载完（session 存在）后给（2026-10-06 审核 #47） -->
          <div v-if="!session" class="cp-cardbody"><MkSkeleton variant="rows" :count="3" :h="12" :radius="4" /></div>
          <CockpitEmpty v-else-if="!summaryLessonWrapup && !wrapupLessonRows.length" title="还没有学习总结" :description="wrapupEmptyHint" />
            </div>
          </div>
          </template>
        </section>
</template>

<script setup lang="ts">
/**
 * 总结阶段页（从 SessionCockpit.vue 拆出，职责边界）：
 * 左课表（CockpitLessonTree 选课）+ 右正文：路径调整建议卡、评估与控制态四格、单课总结正文
 * （主题摘要 / 学习评估 / 关键收获 / 知识点掌握 / 练习建议 / 困惑点 / 情绪认知）。
 * 纯展示：选课经 select 事件回传工作区。
 */
import { computed } from 'vue'
import MkSkeleton from '@/components/mk/MkSkeleton.vue'
import CockpitEmpty from './CockpitEmpty.vue'
import CockpitLessonTree from '../CockpitLessonTree.vue'
import type { LearnLesson } from '@/views/admin/cockpitLessons'
import type { StageKey } from '@/views/admin/cockpitStages'
import type { buildLessonWrapup } from '@/views/admin/cockpitWrapup'
import type { buildLessonTree } from '@/views/admin/cockpitLessons'

const props = defineProps<{
  stepState: (st: StageKey) => 'done' | 'active' | 'idle'
  lessonTree: ReturnType<typeof buildLessonTree>
  selectedWrapupLesson: LearnLesson | null
  lessonNumber: (taskId: string) => number
  wrapupLessonDisabled: (l: LearnLesson) => boolean
  wrapupLessonTitle: (l: LearnLesson) => string
  onWrapupSelect: (taskId: string) => void
  wrapupSourceLine: string
  currentAdvisoryMeta: {
    origin: string
    statusKey: string
    statusText: string
    title: string
    text: string
    learnerNote: string
  } | null
  wrapupMetricCards: Array<{ key: string; label: string; value: string; tier: string; note: string }>
  wrapupControlItems: Array<{ label: string; value: string }>
  wrapupDistressText: string
  wrapupLessonRows: LearnLesson[]
  summaryLessonWrapup: ReturnType<typeof buildLessonWrapup> | null
  teachingDetailLoading: boolean
  wrapupSourceBadge: string
  lessonEvaluationParts: { good: string; improve: string; unlabeled: string }
  knowledgeStatusText: Record<string, string>
  knowledgeStateTone: (status: string) => string
  knowledgeBarTone: (status: string) => string
  teachingDetailFailed: boolean
  wrapupEmptyHint: string
  session: Record<string, unknown> | null
}>()

const hasWrapupBody = computed(() => {
  const w = props.summaryLessonWrapup
  if (!w) return false
  const ev = props.lessonEvaluationParts
  return Boolean(
    w.topicSummary
    || ev.good || ev.improve || ev.unlabeled
    || w.keyTakeaways.length
    || w.knowledgeItems.length
    || w.practiceAdvice
    || w.confusionPoints.length
    || w.dominantCognitiveLevel
  )
})

</script>

<style scoped>
/* ===== 课时总结 =====
   2026-12-09 框套框审计：原先整块是一张完整卡片（描边 + 圆角 + 白底 + overflow:hidden），
   嵌在「总结」页签那张 .mk-card 里——卡中卡。现在它只是卡内的一段：顶部 1px 线起头，
   段内的头/体/读数用既有细线分区，边界交给宿主卡。 */
.cp-lesson-wrapup {
  border-top: 1px solid var(--mk-line);
  padding-top: 10px;
  margin-bottom: 10px;
}
.cp-lesson-wrapup__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
  padding: 0 0 8px;
  background: transparent;
  border-bottom: 1px solid var(--mk-line);
}
.cp-lesson-wrapup__badge {
  font-size: var(--mk-fs-body);
  font-weight: 800;
  color: var(--mk-ink);
}
.cp-lesson-wrapup__badge.is-degraded { color: var(--mk-amber); }
.cp-lesson-wrapup.is-degraded .cp-lesson-wrapup__head {
  background: transparent;
  border-bottom-color: var(--mk-line);
}
.cp-lesson-wrapup__notice {
  margin: 0;
  padding: 8px 10px;
  border-radius: var(--wf-radius-sm);
  font-size: var(--mk-fs-micro);
  line-height: 1.6;
  color: var(--mk-amber);
  background: var(--mk-amber-bg);
}
.cp-lesson-wrapup__scores {
  display: flex;
  gap: var(--wf-space-2);
  flex-wrap: wrap;
}
.cp-lesson-wrapup__score {
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
  background: var(--mk-surface);
  padding: 2px 8px;
  border-radius: var(--wf-radius-xs);
  border: 1px solid var(--mk-line);
}
.cp-lesson-wrapup__score--primary {
  color: var(--mk-blue-text);
  border-color: rgba(47, 106, 224, 0.3);
  background: var(--mk-blue-bg);
}
.cp-lesson-wrapup__body {
  padding: 14px;
  display: grid;
  gap: var(--wf-space-4);
}
/* 桌面双栏：左读长文本（1.35fr），右放知识点 + 练习建议（至少 380px）。
   两栏都吃满卡宽，不再用 max-width 锁阅读区而在右缘留白。 */
.cp-lesson-wrapup__grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(380px, 1fr);
  gap: var(--wf-space-8);
  align-items: stretch;
}
.cp-lesson-wrapup__col { display: grid; gap: var(--wf-space-4); min-width: 0; }
.cp-lesson-wrapup__col--side {
  padding-left: 24px;
  border-left: 1px solid var(--mk-line);
}
.cp-lesson-wrapup__section {
  display: grid;
  gap: var(--wf-space-1);
}
@media (max-width: 1180px) {
  .cp-lesson-wrapup__grid { grid-template-columns: minmax(0, 1fr); gap: var(--wf-space-4); }
  .cp-lesson-wrapup__col--side { padding-left: 0; border-left: 0; padding-top: 14px; border-top: 1px solid var(--mk-line); }
}
.cp-lesson-wrapup__section-title {
  font-size: var(--mk-fs-micro);
  font-weight: 800;
  color: var(--mk-faint);
  letter-spacing: 0.04em;
  }
.cp-lesson-wrapup__text {
  margin: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  line-height: 1.7;
  white-space: pre-wrap;
}
.cp-lesson-wrapup__takeaways {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 3px;
}
.cp-lesson-wrapup__takeaways li {
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  line-height: 1.5;
}

/* 知识点：概念名居左，状态 / 120px 条 / 百分比贴右缘排成单行。
   旧版条整行铺在名字下方，右栏宽 492px 时条只占 220px，右侧空出近三分之一屏。 */
.cp-lesson-wrapup__kp {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  min-width: 0;
  padding: 9px 0;
}
.cp-lesson-wrapup__kp + .cp-lesson-wrapup__kp { border-top: 1px solid var(--mk-line); }
/* 带「证据未核实」的行比常规行多一枚 79px 徽标：宽屏（右栏 ≥446px）仍单行；
   1536 等窄桌面若继续挤一行会把概念名压成 4 行，改概念名独占首行、徽标与读数排第二行。 */
@media (max-width: 1700px) {
  .cp-lesson-wrapup__kp.is-unverified { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .cp-lesson-wrapup__kp.is-unverified > .cp-lesson-wrapup__kp-name { flex: 1 1 100%; }
}
.cp-lesson-wrapup__kp-name {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--mk-fs-micro);
  color: var(--mk-ink);
  font-weight: 600;
  line-height: 1.5;
}
.cp-lesson-wrapup__kp-val {
  flex: none;
  min-width: 36px;
  text-align: right;
  font-size: var(--mk-fs-micro);
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
.cp-lesson-wrapup__kp-bar { flex: 0 0 120px; width: 120px; }
.cp-lesson-wrapup__kp-status {
  flex: none;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  padding: 1px 8px;
  border-radius: var(--wf-radius-xs);
}
/* 颜色由 .cp-know-state[data-tone] 统一给出（与学习页本课状态胶囊同一套软胶囊） */
.cp-lesson-wrapup__kp-unverified {
  flex: none;
  white-space: nowrap;
  font-size: var(--mk-fs-micro);
  padding: 1px 8px;
  border-radius: var(--wf-radius-xs);
  background: var(--mk-surface-2);
  color: var(--mk-faint);
}
/* 进度条本体已走 .mk-minibar（尺寸/轨道/填充/暗色都在原语里），此处不再重写 */

/* 学习评估：亮点 / 改进两条独立行，用极淡底色 + 左缘色条区分。 */
.cp-lesson-wrapup__eval-block {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: var(--wf-space-2);
  align-items: start;
  padding: 2px 0;
  background: transparent;
}
.cp-lesson-wrapup__eval-block--good,
.cp-lesson-wrapup__eval-block--warn { background: transparent; }
/* 学习评估：亮点 / 改进两条独立行。
   2026-12-05 Quiet UI：原「亮绿底亮点 + 亮黄底改进」是两块实心彩标，在总结页刷成一片荧光。
   评估是正文不是告警——现在两条都用 1px 中性细框 + 中性字，靠「亮点 / 改进」这两个词
   本身区分语义，不再靠颜色。 */
.cp-lesson-wrapup__eval-label {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  padding: 1px 8px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-sm);
  text-align: center;
  height: fit-content;
  white-space: nowrap;
  color: var(--mk-muted);
  background: transparent;
}
/* 改进项保留一点点琥珀：它是唯一「可以更好」的提示，但只染字不铺底 */
.cp-lesson-wrapup__eval-label--good { border-color: var(--mk-line); }
.cp-lesson-wrapup__eval-label--warn { border-color: var(--mk-line); color: var(--mk-amber); }

/* 底部元信息 */
.cp-lesson-wrapup__meta-row {
  display: flex;
  gap: var(--wf-space-3);
  flex-wrap: wrap;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  padding-top: 4px;
  border-top: 1px solid var(--mk-line);
}

/* ===== 总结页：左课表 / 右正文（2026-11-30 与「学习」页签同一双栏手感） =====
   左侧列全路径课程，已有总结的可点、未生成的置灰；右侧只展示选中课的评估与总结。
   不再用顶部横排标签：3 节课标题就开始截断，7 节课只能折行或横向溢出。
   2026-12-05：与「学习」页签统一为整页单层滚动 + 左目录吸顶。
   此前外框 height:auto 且无兜底，切到只有几行字的降级总结时整卡缩到半屏、下面空出大片底灰，
   每切一节课外框都在上下跳。min-height 兜住视口底线，内容长时自然延展。 */
.cp-wrapup-layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  gap: 0;
  align-items: start;
  /* 只写 vh：`min(800px, 100%)` 里的 100% 相对父级（高度 auto → 解析成 auto）等于没兜住，
     实测极短总结仍会塌到 340px。280px ≈ 顶栏 + hero + 步条，与四页签共用的外壳同一条口径。 */
  min-height: calc(100vh - 280px);
}
.cp-wrapup-layout--notree { grid-template-columns: minmax(0, 1fr); }
/* 课次栏（CockpitLessonTree）的选中/完成语法与学习页共用，本页不再覆写。
   左目录吸顶：往下翻长总结时课次表常驻可见，不再随正文滚飞。 */
.cp-wrapup-tree {
  background: transparent;
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}
/* 右正文不再自带滚动与滚动隔离（2026-12-05）：滚轮交给页面主容器，
   鼠标停在哪一栏都能顺畅滚完整页——此前 contain 会把滚轮吞在栏内。 */
.cp-wrapup-pane {
  min-width: 0;
  display: grid;
  align-content: start;
}
.cp-wrapup-detail { padding: 12px 20px 16px; }
/* 右侧正文顶部补一行课名：左侧课表选中项之外，总结正文自身也说明「看的是哪一课」 */
.cp-wrapup-lesson {
  padding: 12px 20px 0;
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-muted);
}
/* 总结出处（2026-12-12）：总结未必由当前查看的课堂产出——同一节课常有重开后的空会话。
   来源课堂时间单独一行弱化显示；课名本身可能很长，挤在同一行会在窄屏折成孤字。 */
.cp-wrapup-lesson__src {
  display: block;
  margin-top: 2px;
  font-weight: 400;
  color: var(--mk-faint);
}
.cp-wrapup-detail .cp-lesson-wrapup { margin-bottom: 0; }

/* 路径调整建议卡（2026-12-05 归位）：1px 中性细框，只有状态词带色。
   它是这节课的产物，长在这节课的总结里——不再横跨四阶段当全局黄条。 */
.cp-advcard {
  margin: 10px 20px 0;
  padding: 10px 12px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-md);
  background: transparent;
  display: grid;
  gap: var(--wf-space-2);
}
.cp-advcard__head {
  display: flex; align-items: baseline; gap: var(--wf-space-2); flex-wrap: wrap;
}
/* 出处是本卡的身份：比正文略重，但不抢标题 */
.cp-advcard__origin {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-muted);
  font-variant-numeric: tabular-nums;
}
/* 处理状态：唯一带色的元素。待确认用琥珀，已采纳用中性（已办完不用催），
   已确认待重排保留琥珀（还差一步），保持原计划用灰（是结论不是待办）。 */
.cp-advcard__status {
  font-size: var(--mk-fs-micro);
  font-weight: 600;
  color: var(--mk-faint);
  padding: 0 6px;
  border-radius: var(--wf-radius-xs);
  background: var(--mk-surface-2);
}
.cp-advcard__status--pending,
.cp-advcard__status--adopt_pending { color: var(--mk-amber); }
.cp-advcard__title {
  margin: 0;
  font-size: var(--mk-fs-body);
  font-weight: 600;
  color: var(--mk-ink);
}
.cp-advcard__body {
  margin: 0;
  font-size: var(--mk-fs-micro);
  line-height: 1.7;
  color: var(--mk-muted);
}
/* 学习者侧动作作为补充事实（与运营视角状态不是一回事，二者并存） */
.cp-advcard__foot {
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
}
/* 评估与控制态（2026-11-30）：四格核心指标 + 单行控制键值。
   主值放大加粗做视觉锚点；统计/偏差降为浅灰副行，不再把三个数写成一条长句。 */
.cp-state {
  display: grid;
  gap: var(--wf-space-3);
  padding: 16px 20px;
  border-bottom: 1px solid var(--mk-line);
}
.cp-state__head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--wf-space-2); flex-wrap: wrap; }
.cp-state__title { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); letter-spacing: 0.04em; }
/* 四格指标收成一条白底读数带：外框 1px，内部仅用 3 条竖线均分。
   单格不再各自套灰底小卡（2026-12-03 材质收口：白卡内不铺大面积灰块）。 */
.cp-state__metrics {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface);
  overflow: hidden;
}
.cp-metric {
  display: grid;
  gap: var(--wf-space-1);
  min-width: 0;
  padding: 12px 16px;
  border: 0;
  border-left: 1px solid var(--mk-line);
  border-radius: 0;
  background: transparent;
}
.cp-metric:first-child { border-left: 0; }
.cp-metric__head { display: flex; align-items: center; gap: var(--wf-space-2); min-width: 0; }
.cp-metric__label { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-muted); }
.cp-metric__tier {
  flex: none;
  padding: 0 7px;
  border-radius: var(--wf-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-blue-text);
  background: var(--mk-blue-bg);
}
.cp-metric__value {
  font-size: var(--mk-fs-metric);
  line-height: 1;
  font-weight: 800;
  color: var(--mk-ink);
  font-variant-numeric: tabular-nums;
}
.cp-metric__note {
  min-height: 1.5em;
  font-size: var(--mk-fs-micro);
  color: var(--mk-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 控制键值：白底文本行，项间用 1px 竖线分隔；不再整条铺灰底。 */
.cp-state__control {
  display: flex;
  align-items: center;
  gap: 0;
  flex-wrap: wrap;
  padding: 9px 0;
  border: 0;
  border-top: 1px solid var(--mk-line);
  border-bottom: 1px solid var(--mk-line);
  border-radius: 0;
  background: transparent;
}
.cp-state__kv { display: inline-flex; align-items: baseline; gap: var(--wf-space-1); flex: 1 1 0; min-width: 96px; padding: 0 16px; }
.cp-state__kv:first-child { padding-left: 0; }
.cp-state__kv + .cp-state__kv { border-left: 1px solid var(--mk-line); }
.cp-state__k { font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-state__v { font-size: var(--mk-fs-micro); font-weight: 700; color: var(--mk-ink); }
.cp-state__flag {
  flex: none;
  margin-left: auto;
  padding: 1px 8px;
  border-radius: var(--wf-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 700;
  color: var(--mk-amber);
  background: var(--mk-amber-bg);
}
@media (max-width: 900px) {
  .cp-state__metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .cp-metric:nth-child(3) { border-left: 0; }
  .cp-metric:nth-child(n + 3) { border-top: 1px solid var(--mk-line); }
}

.cp-wrapup-cards {
  display: grid;
  gap: var(--wf-space-3);
  padding: 16px 20px;
}
.cp-wrapup-card {
  display: flex;
  gap: var(--wf-space-3);
  padding: 14px 16px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-surface-2);
  transition: border-color 0.12s ease;
}
.cp-wrapup-card:hover { border-color: rgba(47, 106, 224, 0.25); }
.cp-wrapup-card__icon {
  /* 图标从 emoji 字（font-size 20px）改为 lucide 线性图标：色块尺寸不变，
     字色改蓝档（--mk-blue 压 --mk-blue-bg 实测 4.4:1，非文本图形需 3:1） */
  color: var(--mk-blue-text);
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--wf-radius-sm);
  background: var(--mk-blue-bg);
  flex-shrink: 0;
}
.cp-wrapup-card__body { display: grid; gap: var(--wf-space-1); min-width: 0; }
.cp-wrapup-card__label { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); letter-spacing: 0.04em; }
.cp-wrapup-card__text { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-ink); line-height: 1.7; white-space: pre-wrap; word-break: break-word; }

.cp-wrapup-sections {
  display: grid;
  gap: var(--wf-space-3);
  padding: 0 20px 16px;
}
.cp-wrapup-section {
  display: grid;
  gap: var(--wf-space-1);
  padding: 12px 14px;
  border: 1px solid var(--mk-line);
  border-radius: var(--wf-radius-xl);
  background: var(--mk-table-head-bg);
}
.cp-wrapup-section__label { font-size: var(--mk-fs-micro); font-weight: 800; color: var(--mk-faint); letter-spacing: 0.04em; }
.cp-wrapup-section__text { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.7; white-space: pre-wrap; color: var(--mk-ink); }
.cp-wrapup__json { margin: 0; font-size: var(--mk-fs-micro); line-height: 1.6; white-space: pre-wrap; word-break: break-word; font-family: var(--mk-mono); color: var(--mk-muted); max-height: 240px; overflow: auto; }

.cp-wrapup-footer {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  padding: 10px 20px 16px;
  border-top: 1px solid var(--mk-line);
  margin: 0 20px;
}
.cp-wrapup-footer .mk-badge { margin: 0; }
/* 跨切面规则（原在主文件共享区 / 响应式 / 暗色 / fill 壳；随组件搬迁保持同序） */
.cp-cardbody { padding: 12px 14px 16px; }
.cp-none { margin: 0; font-size: var(--mk-fs-micro); color: var(--mk-faint); }
.cp-degrade {
  margin: 0; display: flex; align-items: center; gap: var(--wf-space-2); font-size: var(--mk-fs-micro);
  font-weight: 600; color: var(--mk-red); padding: 7px 10px; border-radius: var(--wf-radius-sm); background: var(--mk-red-bg);
}
.cp-degrade .mk-link { font-size: var(--mk-fs-micro); }
.cp-know-state {
  flex: none;
  padding: 0 7px;
  border-radius: var(--wf-radius-xs);
  font-size: var(--mk-fs-micro);
  font-weight: 400;
  line-height: 18px;
  white-space: nowrap;
  background: var(--mk-surface-2);
  color: var(--mk-muted);
}
.cp-know-state[data-tone='warn'] { color: var(--mk-amber); }
.cp-wrapup-pane > .cp-emptyfill { grid-column: 1 / -1; min-height: 320px; }
.cp.mk-page--fill .cp-wrapup-layout { align-items: start; }
.cp.mk-page--fill .cp-wrapup-tree {
  position: sticky;
  top: 16px;
  max-height: calc(100vh - 96px);
  overflow-y: auto;
}
.cp.mk-page--fill .cp-wrapup-pane { display: grid; align-content: start; }
/* 本课总结正文左对齐：原 margin-inline:auto 在宽屏把正文整体右推（顶栏徽标贴左、正文缩进 180px） */
.cp-lesson-wrapup__grid { margin-inline: 0; }
/* 控制态键值左对齐紧凑排布：flex:1 曾把 5 个短词甩开上千像素 */
.cp-state__control { gap: var(--wf-space-2) 28px; }
.cp-state__kv { flex: 0 0 auto; min-width: 0; }
@media (max-width: 900px) {
  .cp.mk-page--fill .cp-main > .mk-card > .cp-wrapup-layout { grid-template-columns: minmax(0, 1fr); }
  .cp.mk-page--fill .cp-wrapup-tree { position: static; max-height: none; }
}
@media (max-width: 640px) {
  /* 手机上单行横排会把概念名压成 3 行：概念名独占首行，状态/条/百分比右排第二行 */
  .cp-lesson-wrapup__kp { flex-wrap: wrap; row-gap: var(--wf-space-1); }
  .cp-lesson-wrapup__kp-name { flex: 1 1 100%; }
  .cp-lesson-wrapup__kp-status { margin-left: auto; }
  .cp-lesson-wrapup__kp-bar { flex: 0 0 96px; width: 96px; }
}
@media (min-width: 2000px) {
  .cp-wrapup-card__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-card__text { font-size: var(--mk-fs-body); }
  .cp-wrapup-section__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-section__text { font-size: var(--mk-fs-body); }
}
@media (min-width: 2800px) {
  .cp-wrapup-card__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-card__text { font-size: var(--mk-fs-body); }
  .cp-wrapup-section__label { font-size: var(--mk-fs-micro); }
  .cp-wrapup-section__text { font-size: var(--mk-fs-body); }
}
html[data-theme='dark'] {
  .cp-lesson-wrapup__score { background: #232325; color: var(--mk-muted); }
  .cp-lesson-wrapup__score--primary { background: color-mix(in srgb, var(--wf-color-primary) 16%, transparent); color: var(--mk-ghost-fg); }
  .cp-wrapup-card,
  .cp-wrapup-section { background: #19191a; border-color: var(--wf-border-light); }
  .cp-wrapup-card__icon { background: #252627; }
}

</style>
