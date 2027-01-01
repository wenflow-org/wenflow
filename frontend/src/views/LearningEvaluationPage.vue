<template>
  <div class="evaluation-page v2-page">
    <div class="evaluation-shell" ref="reportRef" :class="{ 'is-exporting': exportingImage }">
      <header class="evaluation-head">
        <div>
          <h1>当前任务学习反馈</h1>
          <AiContentNote class="evaluation-head__ai-note" />
        </div>
        <!-- 窄屏收进 ⋮ 子菜单：三个并排按钮在 390px 下把头部撑到 154px 且换行凌乱（2026-09-25） -->
        <!-- 加载失败 / 会话不存在时收起整组动作（2026-12-03 多分辨率走查 P3-3）：错误态下
             没有报告可导出、也没有课堂可「继续练习 / 完成任务」，留着就是三颗点了只会报错的
             主按钮。退出路径由下方错误区自己给（重试 / 返回学习路径）。 -->
        <div v-if="!error && !loading" class="evaluation-head__actions">
          <button type="button" class="btn-ghost" :disabled="exportingImage" @click="exportImage">{{ exportingImage ? '导出中…' : '导出图片' }}</button>
          <button type="button" class="btn-ghost" @click="exportPdf">{{ EXPORT_PDF_LABEL }}</button>
          <!-- 推进动作从卡尾上移到固定操作栏（2026-11-06 走查）：卡尾那组「分割线 + 已计入进度的
               小字 + 孤零零一颗灰键」是报告最底下的 80px 尾巴，而页面顶部本来就常驻操作栏。
               主次口径与窄屏吸底条一致：有「完成任务」时它是唯一主按钮，「继续练习」让位；
               已结算（没有再推进的动作）时「继续练习」顶上主按钮位。 -->
          <button
            v-if="taskCompleted && nextTask"
            type="button"
            class="btn-primary evaluation-head__next"
            :title="nextTask.title"
            @click="goNextTask"
          >下一节 ›</button>
          <button
            type="button"
            :class="taskCompleted && !nextTask ? 'btn-primary evaluation-head__continue' : 'btn-ghost evaluation-head__continue'"
            :disabled="completeTaskBusy"
            @click="handleAction('continue-task')"
          >继续练习</button>
          <button
            v-if="!taskCompleted"
            type="button"
            class="btn-primary evaluation-head__complete"
            :disabled="completeTaskBusy"
            @click="handleAction('complete-task')"
          >{{ completeTaskBusy ? '提交中…' : '核验完成' }}</button>
          <button type="button" class="btn-ghost" @click="() => goBackToPath()">返回学习路径</button>
        </div>
        <ImmersiveMenu v-if="!error && !loading">
          <button type="button" class="evaluation-head__pop-item" :disabled="exportingImage" @click="pickHeadMenu('image')">{{ exportingImage ? '导出中…' : '导出图片' }}</button>
          <button type="button" class="evaluation-head__pop-item" @click="pickHeadMenu('pdf')">{{ EXPORT_PDF_LABEL }}</button>
          <button v-if="taskCompleted && nextTask" type="button" class="evaluation-head__pop-item" @click="pickHeadMenu('next')">下一节 ›</button>
          <button type="button" class="evaluation-head__pop-item" :disabled="completeTaskBusy" @click="pickHeadMenu('continue')">继续练习</button>
          <button v-if="!taskCompleted" type="button" class="evaluation-head__pop-item" :disabled="completeTaskBusy" @click="pickHeadMenu('complete')">{{ completeTaskBusy ? '提交中…' : '核验完成' }}</button>
          <button type="button" class="evaluation-head__pop-item" @click="pickHeadMenu('back')">返回学习路径</button>
        </ImmersiveMenu>
      </header>
      <!-- 长报告图片版提示（2026-12-16 按钮级走查 P2）：只在“展开全文会超出画布”的导出瞬间出现，
           让导出的摘要图自带说明；正常短报告仍整篇展开、不出现此提示。 -->
      <div v-if="exportTranscriptOmitted" class="evaluation-export-note" role="note">
        图片版仅导出报告摘要。课堂回看共 {{ transcriptTotalCount }} 条记录未展开，完整内容请用「打印或另存为 PDF」。
      </div>

      <!-- 页内目录条 2026-11-06 撤除：模块合并 + 高度压缩后报告只剩 ~1.5 屏，右侧常驻的
           9 项锚点条比它索引的内容还长；章节自己就在一屏内，滚动定位的价值不抵它的视觉噪声。 -->
      <section v-if="loading" class="evaluation-loading">
        <div class="evaluation-loading__inner">
          <div class="evaluation-loading__head">
            <span class="sk-bar" style="width: 32%"></span>
            <span class="sk-bar sk-bar--btn"></span>
            <span class="sk-bar sk-bar--btn"></span>
          </div>
          <div class="evaluation-loading__summary">
            <i v-for="n in 4" :key="n"></i>
          </div>
          <div class="evaluation-loading__card">
            <span class="sk-bar" style="width: 26%"></span>
            <i v-for="n in 3" :key="'a' + n"></i>
          </div>
          <div class="evaluation-loading__card">
            <span class="sk-bar" style="width: 18%"></span>
            <i v-for="n in 3" :key="'b' + n"></i>
          </div>
          <p class="evaluation-loading__text">
            <span class="evaluation-spinner" aria-hidden="true"></span>
            {{ finalizationRetrying ? '课堂已结束，结算遇到问题，正在自动重新结算…' : '正在整理本次学习反馈，请稍候…' }}
          </p>
        </div>
      </section>

      <section v-else-if="error" class="evaluation-error">
        <!-- 终态未完成（failed/discarded/superseded，2026-11-05 UX 审计）：重试只会重拉同一
             份空态、发不出任何生成类请求（走查 resource 实证）——明说「无产物可重试」并
             撤下误导性的「重试」按钮，退路给「返回学习路径」。进行中/结算中的错误态保留
             重试（重拉确实可能在课堂结束后拿到新结果）。 -->
        <template v-if="terminalIncompleteSession">
          <p>本次课堂未正常完成，暂无评估结果，已保存的进度不受影响。</p>
          <div class="evaluation-error__actions">
            <button type="button" class="btn-primary" @click="() => goBackToPath()">返回学习路径</button>
          </div>
        </template>
        <template v-else>
          <p>{{ error }}</p>
          <div class="evaluation-error__actions">
            <button type="button" class="btn-primary" @click="fetchEvaluation">重试</button>
            <button type="button" class="btn-ghost" @click="() => goBackToPath()">返回学习路径</button>
          </div>
        </template>
      </section>

      <template v-else-if="sessionDetail">
        <section v-if="evaluationDegraded || wrapupSummaryDegraded" class="evaluation-degraded" role="status">
          <strong v-if="!sessionDetail?.wrapup">本次会话未正常结束，未生成课堂总结</strong>
          <strong v-else-if="isTimeoutFallback">本次会话未正常结束，已为你保留基础学习记录</strong>
          <strong v-else-if="wrapupSummaryDegraded">本次课堂总结为简化版本，可重新生成完整版</strong>
          <strong v-else>课堂总结已生成，详细表现分析暂不可用</strong>
          <!-- 降级 ≠ 终点（2026-10-12）：重试守卫与管理端同源（完结+退化+冷却），后台执行立即返回，
               前端按 regeneratedAt 变化轮询收结果，不挂长请求 -->
          <div v-if="canRetryWrapup" class="evaluation-degraded__actions">
            <button
              type="button"
              class="evaluation-degraded__retry"
              :disabled="regenBusy || regenPolling"
              @click="retryWrapup"
            >{{ regenBusy || regenPolling ? '正在重新生成…' : '重新生成完整总结' }}</button>
            <span v-if="regenNotice" class="evaluation-degraded__notice" role="status">{{ regenNotice }}</span>
          </div>
        </section>

        <CompletionCard
          :topic="sessionDetail.topic"
          :mastered-count="masteredCount"
          :total-count="knowledgePoints.length"
          :duration="formatTime(durationSeconds)"
          :wrapup="wrapup"
          :advisory="sessionDetail.advisory || null"
          :busy="completeTaskBusy"
          :blocked="!!settleBlocked"
          :knowledge-points="knowledgePoints"
          :final-board="finalBoardFigure"
          @advisory-action="handleAdvisoryAction"
        />

        <!-- 结算门禁恢复：会话已结束但老师最后一问未答时，后端会 409 FINALIZATION_OPEN_QUESTION。
             不能再让「完成任务」按钮静默报错——直接给「回课堂回答」与「先结束」两条明路。 -->
        <section v-if="settleBlocked" class="settle-block" role="alert">
          <div>
            <strong>{{ settleBlocked.title }}</strong>
            <p>{{ settleBlocked.message }}</p>
          </div>
          <div class="settle-block__actions">
            <!-- 与课堂页同一套「下一步」口径：先给学员自己能推进的动作（回答/作答/继续学习），
                 再给同一颗持久出口「结束学习（不计入完成）」。服务端 end_only 豁免全部收束判据。 -->
            <button type="button" class="btn-primary" :disabled="completeTaskBusy" @click="goAnswerLastQuestion">
              {{ settleBlockedCopy?.actionLabel || '回到课堂继续' }}
            </button>
            <button type="button" class="btn-ghost" :disabled="completeTaskBusy" @click="handleAction('end-only')">
              {{ END_WITHOUT_FINISH_LABEL }}
            </button>
            <button type="button" class="btn-ghost" :disabled="completeTaskBusy" @click="handleAction('end')">暂不完成，返回学习路径</button>
          </div>
        </section>

        <!-- 移动端吸底动作条：卡内动作条在完成卡末尾，滚到反馈/对话区（约 2 屏后）
             就无法直接决策（2026-09-25 移动框架：核心 CTA 不能藏在长内容底部）。
             ≤640 与卡内动作行互斥显示，桌面不受影响；写操作与卡内共用 handleAction -->
        <div v-if="!settleBlocked" class="evaluation-ctabar">
          <!-- CL-05（2027-01-01 走查）：移动端主操作对齐桌面页头口径——已完成且有下一节时
               「下一节 ›」是唯一主按钮（此前只在 ⋮ 菜单里，主按钮反而给了回到已学内容的
               「继续练习」）；没有下一节时「继续练习」才是主按钮；未结算时由「核验完成」当主按钮。
               CL-06：同一返回动作在桌面页头 / ⋮ 菜单 / 吸底条统一写「返回学习路径」。 -->
          <button
            v-if="taskCompleted && nextTask"
            type="button"
            class="evaluation-ctabar__btn evaluation-ctabar__btn--primary evaluation-ctabar__next"
            :title="nextTask.title"
            @click="goNextTask"
          >下一节 ›</button>
          <button
            type="button"
            class="evaluation-ctabar__btn"
            :class="{ 'evaluation-ctabar__btn--primary': taskCompleted && !nextTask }"
            :disabled="completeTaskBusy"
            @click="handleAction('continue-task')"
          >继续练习</button>
          <!-- 已结算的任务不再给「完成任务」（2026-11-04 移动吸底条与桌面卡对齐）：桌面卡已在 taskCompleted 时
               收起该按钮，此处若常驻会与「下面两项不会重复推进」提示矛盾并允许重复提交结算 -->
          <button v-if="!taskCompleted" type="button" class="evaluation-ctabar__btn evaluation-ctabar__btn--primary" :disabled="completeTaskBusy" @click="handleAction('complete-task')">{{ completeTaskBusy ? '提交中…' : '核验完成' }}</button>
          <button type="button" class="evaluation-ctabar__btn evaluation-ctabar__btn--link" aria-label="返回学习路径" :disabled="completeTaskBusy" @click="handleAction('end')">返回学习路径</button>
        </div>

        <!-- 你的感受移到课堂回看之后（2026-11-28 用户反馈）：评价动作放在页面最末——
             先看完学到了什么、回看了对话，再打分才有着落点；插在回看前会打断
             「总结 → 回看」的阅读流。反顺序页面见 admin SessionCockpit 同步核对。 -->

        <section v-if="missedCheckpoints.length || reviewScheduleItems.length" class="evaluation-mistakes-card">
          <div class="evaluation-mistakes-card__head">
            <div>
              <h2>本节错题与巩固</h2>
            </div>
          </div>
          <ul v-if="missedCheckpoints.length" class="evaluation-mistakes-list">
            <li v-for="(mk, mi) in missedCheckpoints" :key="mk.checkpointId || mi" class="evaluation-mistakes-item">
              <p class="evaluation-mistakes-item__q">{{ mk.question || mk.title }}</p>
              <p class="evaluation-mistakes-item__a">
                当时作答：{{ formatChosenOptions(mk) }}
                <!-- 推断来源必须可见（2026-12-08 外部走查 P0-2）：存量会话没有 checkpointId，
                     按时间邻近捞到的那句话有可能是别的题、甚至追问/表情。把它当事实写
                     「当时作答」就是在给用户错误信息，至少要说清这是从对话里推的。 -->
                <span v-if="answerIsInferred(mk)" class="evaluation-mistakes-item__inferred">（从课堂对话推断）</span>
              </p>
              <button type="button" class="evaluation-mistakes-item__jump" @click="jumpToTranscript">查看当时讲解 ↓</button>
            </li>
          </ul>
          <div v-if="reviewScheduleItems.length" class="evaluation-review-plan">
            <p class="evaluation-review-plan__title">待巩固知识点</p>
            <ul class="evaluation-review-plan__list">
              <li v-for="item in reviewScheduleItems" :key="item.label">
                <span>{{ item.label }}</span>
                <span class="evaluation-review-plan__date">{{ item.scheduleText }}</span>
              </li>
            </ul>
          </div>
        </section>

        <!-- A10 学习者决定：有 pathId 时展示课后采纳卡（无候选/请求失败/接口缺失时整卡不渲染，不阻塞页面） -->
        <EmergentAdoptionCard v-if="evaluationPathId" :path-id="evaluationPathId" :session-id="sessionId" />

        <section id="sec-transcript" class="evaluation-transcript-card">
          <div class="evaluation-transcript-card__head">
            <div class="evaluation-transcript-card__intro">
              <p class="evaluation-transcript-card__kicker">本次学习</p>
              <h2>课堂回看</h2>
              <div v-if="transcriptEntries.length" class="evaluation-transcript-card__stats">
                <span>{{ transcriptTotalCount }} 条对话</span>
                <span v-if="transcriptBoardCount">白板更新 {{ transcriptBoardCount }} 次</span>
                <span v-if="transcriptCheckpointCount">小测 {{ transcriptCheckpointCount }} 道</span>
              </div>
            </div>
            <!-- 折叠触发器进卡头（2026-11-06 走查）：原来卡头是一颗静态「56 条记录」胶囊，
                 卡片里又单摆一根 100% 满宽、亮蓝描边的长条按钮——比页面任何按钮都抢戏，
                 还把「记录数」和「展开入口」拆成两处。现在合成一颗轻量按钮：数量即入口。 -->
            <button
              v-if="transcriptEntries.length"
              type="button"
              class="evaluation-transcript-toggle"
              :aria-expanded="transcriptExpanded"
              @click="transcriptExpanded = !transcriptExpanded"
            >
              <span>{{ transcriptToggleLabel }}</span>
              <span
                class="evaluation-transcript-toggle__caret"
                :class="{ 'is-open': transcriptExpanded }"
                aria-hidden="true"
              ></span>
            </button>
          </div>

          <!-- 卡头的「本次学习 / 当堂对话 / N 条消息」已经说明这是本次课堂的对话回看，
               不再补一句同义提要（2026-10-29 全站副文审计） -->

          <div v-if="transcriptEntries.length" class="evaluation-transcript-list">
            <template v-for="(entry, index) in visibleTranscriptEntries" :key="entry.key">
              <div v-if="entry.stage" class="evaluation-transcript-stage">
                <span class="evaluation-transcript-stage__dot" aria-hidden="true"></span>
                <span class="evaluation-transcript-stage__label">{{ entry.stage }}</span>
              </div>
              <article
                v-if="entry.kind === 'message'"
                class="evaluation-transcript-item"
                :class="[
                  `evaluation-transcript-item--${entry.message.role}`,
                  { 'evaluation-transcript-item--peer': entry.message.peer === true }
                ]"
                :style="{ animationDelay: Math.min(index * 40, 500) + 'ms' }"
              >
                <div
                  class="evaluation-transcript-avatar"
                  :class="[
                    `evaluation-transcript-avatar--${entry.message.role}`,
                    { 'evaluation-transcript-avatar--peer': entry.message.peer === true }
                  ]"
                  aria-hidden="true"
                >{{ entry.message.peer === true ? '伴' : entry.message.role === 'assistant' ? '师' : '你' }}</div>
                <div class="evaluation-transcript-item__main">
                  <div class="evaluation-transcript-item__meta">
                    <strong>{{ entry.message.peer === true ? (entry.message.role === 'user' ? '你 · 伴学' : '伴学') : getMessageRoleLabel(entry.message.role) }}</strong>
                    <span v-if="entry.message.timestamp">{{ formatMessageTime(entry.message.timestamp) }}</span>
                  </div>
                  <div class="evaluation-transcript-item__body">
                    <MarkdownRenderer :content="entry.message.content" />
                    <!-- 2026-11-04 走查：当堂对话此前只回放文字，课堂里老师真出过的结构图
                         （mermaid）与白板图（figure）全部丢失——回看时讲解引用「图里/左栏」
                         同样找不到所指。与学习页同款双通道内联渲染。 -->
                    <TeachingDiagram
                      v-for="(d, di) in (entry.message.diagrams || [])"
                      :key="'d' + index + '-' + di"
                      :code="d.code"
                      :caption="d.caption"
                    />
                    <!-- 普通教学配图（board !== true）：内联画图，不冒充「白板更新」（2026-12-24 走查：matrix 等配图也挂了白板标签） -->
                    <template
                      v-for="(f, fi) in splitMessageFigures(entry.message.figures).inline"
                      :key="'f' + index + '-' + fi"
                    >
                      <div v-if="f.supersededBy" class="evaluation-transcript-superseded">
                        白板 v{{ f.boardRevision ?? '?' }} 已被 v{{ f.supersededBy }} 替代；旧版仅作历史快照，不参与课后结论。
                      </div>
                      <TeachingFigure v-else :figure="f" />
                    </template>
                    <!-- 共享白板版本（board === true）：才挂「白板更新」标签；版本数与卡头 transcriptBoardCount 同口径（transcriptBoards.ts） -->
                    <template v-if="splitMessageFigures(entry.message.figures).boards.length">
                      <div class="evaluation-transcript-board-label">
                        <span>白板更新</span>
                        <span v-if="splitMessageFigures(entry.message.figures).boards.some((f) => f.supersededBy)">含已作废版本</span>
                      </div>
                      <template
                        v-for="(f, fi) in splitMessageFigures(entry.message.figures).boards"
                        :key="'b' + index + '-' + fi"
                      >
                        <div v-if="f.supersededBy" class="evaluation-transcript-superseded">
                          白板 v{{ f.boardRevision ?? '?' }} 已被 v{{ f.supersededBy }} 替代；旧版仅作历史快照，不参与课后结论。
                        </div>
                        <TeachingFigure v-else :figure="f" />
                      </template>
                    </template>
                  </div>
                  <!-- 伴学插话（2026-11-20 走查）：课堂里伴学会在老师回合旁插一句，
                       存成 assistant.peerMessage；当堂对话此前只回放老师主文，回看时这段互动直接消失。 -->
                  <aside
                    v-if="entry.message.peerMessage && entry.message.peer !== true"
                    class="evaluation-transcript-peer"
                  >
                    <div class="evaluation-transcript-peer__meta">
                      <strong>伴学</strong>
                    </div>
                    <div class="evaluation-transcript-peer__body">
                      <MarkdownRenderer :content="entry.message.peerMessage" />
                    </div>
                  </aside>
                </div>
              </article>
              <!-- 小测回放卡（2026-11-04 走查）：题面/选项/学生选择/对错都在
                   teachingState.checkpointHistory（服务端已剥答案键），此前评估页完全不回放。
                   只读展示：高亮学生所选，给通过/未通过判定；正确答案不展示（服务端不下发）。 -->
              <article
                v-else
                class="evaluation-transcript-item evaluation-transcript-item--checkpoint"
                :style="{ animationDelay: Math.min(index * 40, 500) + 'ms' }"
              >
                <div class="evaluation-transcript-avatar evaluation-transcript-avatar--checkpoint" aria-hidden="true">题</div>
                <div class="evaluation-transcript-item__main">
                  <div class="evaluation-transcript-item__meta">
                    <strong>小测</strong>
                    <span v-if="entry.checkpoint.submittedAt">{{ formatMessageTime(entry.checkpoint.submittedAt) }}</span>
                  </div>
                  <div class="evaluation-transcript-checkpoint">
                    <p class="evaluation-transcript-checkpoint__q">{{ entry.checkpoint.question || entry.checkpoint.title }}</p>
                    <ul v-if="entry.checkpoint.options && entry.checkpoint.options.length" class="evaluation-transcript-checkpoint__options">
                      <li
                        v-for="opt in entry.checkpoint.options"
                        :key="opt.id"
                        class="evaluation-transcript-checkpoint__opt"
                        :class="{ 'is-picked': (entry.checkpoint.selectedOptionIds || []).includes(opt.id) }"
                      >
                        <span class="evaluation-transcript-checkpoint__opt-id">{{ opt.id }}</span>
                        <span class="evaluation-transcript-checkpoint__opt-text">{{ opt.text }}</span>
                      </li>
                    </ul>
                    <p
                      v-if="typeof entry.checkpoint.passed === 'boolean'"
                      class="evaluation-transcript-checkpoint__verdict"
                      :class="entry.checkpoint.passed ? 'is-pass' : 'is-fail'"
                    >
                      {{ entry.checkpoint.passed ? '通过' : '未通过' }}
                    </p>
                  </div>
                </div>
              </article>
            </template>
          </div>

          <div v-else class="evaluation-transcript-empty">
            暂无可回看的课堂对话。
          </div>
        </section>

        <div id="sec-feedback">
          <SessionFeedbackPanel
            v-if="canSubmitSessionFeedback"
            :session-id="sessionId"
            :task-id="taskId"
            @difficulty-change="subjectiveDifficulty = $event"
          />
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import CompletionCard from '@/components/CompletionCard.vue';
import MarkdownRenderer from '@/components/MarkdownRenderer.vue';
import TeachingDiagram from '@/components/TeachingDiagram.vue';
import TeachingFigure from '@/components/TeachingFigure.vue';
import SessionFeedbackPanel from '@/components/learning/SessionFeedbackPanel.vue';
import EmergentAdoptionCard from '@/components/learning/EmergentAdoptionCard.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import ImmersiveMenu from '@/components/ImmersiveMenu.vue';
import { END_WITHOUT_FINISH_LABEL } from '@/views/learner/closureGate';
import { countMasteredKnowledgePoints } from '@/views/learner/learningKp';
import { EXPORT_PDF_LABEL, EVAL_NOT_FOUND_MSG, useEvaluationState } from './learningEvaluation/useEvaluationState';
import { useEvaluationTranscript } from './learningEvaluation/useEvaluationTranscript';
import { splitMessageFigures } from './learningEvaluation/transcriptBoards';
import { useEvaluationPolling } from './learningEvaluation/useEvaluationPolling';
import { useEvaluationActions } from './learningEvaluation/useEvaluationActions';

const state = useEvaluationState();
const {
  route, router, taskId, sessionId, learningPathDetailBasePath, learningPathsPath, learnBasePath,
  loading, error, taskCompleted, nextTask, finalizationRetrying, sessionDetail, reportRef,
  exportingImage, completeTaskBusy, settleBlocked, settleBlockedCopy, subjectiveDifficulty,
  wrapup, knowledgePoints, evaluationDegraded, isTimeoutFallback, wrapupSummaryDegraded,
  canRetryWrapup, terminalIncompleteSession, canSubmitSessionFeedback, mainDialogueMessages,
} = state;

/** 掌握数（2026-12-22 R19）：与课内要点条、完成弹窗同一口径 —— 看板 mastered + 结算 wrapup.progress
 *  已确认掌握的点名（旧数据看板未及时回写时仍与课内/弹窗一致）。只做展示对账，不改评分语义。 */
const masteredCount = computed(() => countMasteredKnowledgePoints(knowledgePoints.value, {
  masteredNames: [
    ...(wrapup.value?.progress?.newlyMastered || []),
    ...(wrapup.value?.progress?.unchangedMastered || []),
  ],
}));

/** A10：仅当课后页带着 pathId（从路径/课堂结算进入）时才展示采纳卡；历史页无 pathId → 不渲染。 */
const evaluationPathId = computed(() => {
  const raw = route?.query?.pathId;
  return typeof raw === 'string' ? raw.trim() : '';
});

const transcript = useEvaluationTranscript({ sessionDetail, mainDialogueMessages, wrapup });
const {
  missedCheckpoints, loadRetentionProbeSchedule, reviewScheduleItems,
  answerIsInferred, formatChosenOptions, jumpToTranscript,
  transcriptExpanded, transcriptEntries, transcriptTotalCount, transcriptBoardCount,
  transcriptCheckpointCount, finalBoardFigure, visibleTranscriptEntries, transcriptToggleLabel,
  expandTranscriptForExport, durationSeconds, getMessageRoleLabel, formatMessageTime,
} = transcript;

const polling = useEvaluationPolling({
  sessionId, taskId, pathId: evaluationPathId, loading, error, taskCompleted, nextTask, finalizationRetrying,
  sessionDetail, EVAL_NOT_FOUND_MSG, loadRetentionProbeSchedule,
});
const { regenBusy, regenPolling, regenNotice, retryWrapup, fetchEvaluation } = polling;

const actions = useEvaluationActions({
  route, router, taskId, sessionId, nextTask, learningPathDetailBasePath, learningPathsPath, learnBasePath,
  sessionDetail, reportRef, exportingImage, completeTaskBusy, settleBlocked,
  subjectiveDifficulty, durationSeconds, transcriptExpanded, expandTranscriptForExport,
});
const {
  exportTranscriptOmitted, goBackToPath, goNextTask, goAnswerLastQuestion, handleAction, handleAdvisoryAction,
  formatTime, exportImage, exportPdf, pickHeadMenu,
} = actions;
</script>

<style scoped src="./learningEvaluation/eval-shell.css"></style>
<style scoped src="./learningEvaluation/eval-mistakes.css"></style>
<style scoped src="./learningEvaluation/eval-transcript.css"></style>
<style scoped src="./learningEvaluation/eval-responsive.css"></style>
