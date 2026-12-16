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
        <div v-if="!error" class="evaluation-head__actions">
          <button type="button" class="btn-ghost" :disabled="exportingImage" @click="exportImage">{{ exportingImage ? '导出中…' : '导出图片' }}</button>
          <button type="button" class="btn-ghost" @click="exportPdf">{{ EXPORT_PDF_LABEL }}</button>
          <!-- 推进动作从卡尾上移到固定操作栏（2026-11-06 走查）：卡尾那组「分割线 + 已计入进度的
               小字 + 孤零零一颗灰键」是报告最底下的 80px 尾巴，而页面顶部本来就常驻操作栏。
               主次口径与窄屏吸底条一致：有「完成任务」时它是唯一主按钮，「继续练习」让位；
               已结算（没有再推进的动作）时「继续练习」顶上主按钮位。 -->
          <button
            type="button"
            class="btn-ghost evaluation-head__continue"
            :class="{ 'btn-primary': taskCompleted }"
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
        <ImmersiveMenu v-if="!error">
          <button type="button" class="evaluation-head__pop-item" :disabled="exportingImage" @click="pickHeadMenu('image')">{{ exportingImage ? '导出中…' : '导出图片' }}</button>
          <button type="button" class="evaluation-head__pop-item" @click="pickHeadMenu('pdf')">{{ EXPORT_PDF_LABEL }}</button>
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
          :mastered-count="knowledgePoints.filter(kp => kp.status === 'mastered').length"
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
          <!-- 已结算（taskCompleted）时条上不再有「完成任务」，此刻「继续练习」就是主操作，
               补上实心蓝；未结算时它让位给「完成任务」，保持次级外观（一屏只有一个主按钮） -->
          <button
            type="button"
            class="evaluation-ctabar__btn"
            :class="{ 'evaluation-ctabar__btn--primary': taskCompleted }"
            :disabled="completeTaskBusy"
            @click="handleAction('continue-task')"
          >继续练习</button>
          <button type="button" class="evaluation-ctabar__btn evaluation-ctabar__btn--link" aria-label="返回学习路径" :disabled="completeTaskBusy" @click="handleAction('end')">返回</button>
          <!-- 已结算的任务不再给「完成任务」（2026-11-04 移动吸底条与桌面卡对齐）：桌面卡已在 taskCompleted 时
               收起该按钮，此处若常驻会与「下面两项不会重复推进」提示矛盾并允许重复提交结算 -->
          <button v-if="!taskCompleted" type="button" class="evaluation-ctabar__btn evaluation-ctabar__btn--primary" :disabled="completeTaskBusy" @click="handleAction('complete-task')">{{ completeTaskBusy ? '提交中…' : '核验完成' }}</button>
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
            <p class="evaluation-review-plan__title">待巩固知识点与下次重练安排</p>
            <ul class="evaluation-review-plan__list">
              <li v-for="item in reviewScheduleItems" :key="item.label">
                <span>{{ item.label }}</span>
                <span class="evaluation-review-plan__date">{{ item.scheduleText }}</span>
              </li>
            </ul>
          </div>
        </section>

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
                    <div v-if="entry.message.figures?.length" class="evaluation-transcript-board-label">
                      <span>白板更新</span>
                      <span v-if="entry.message.figures.some((f) => f.supersededBy)">含已作废版本</span>
                    </div>
                    <template
                      v-for="(f, fi) in (entry.message.figures || [])"
                      :key="'f' + index + '-' + fi"
                    >
                      <div v-if="f.supersededBy" class="evaluation-transcript-superseded">
                        白板 v{{ f.boardRevision ?? '?' }} 已被 v{{ f.supersededBy }} 替代；旧版仅作历史快照，不参与课后结论。
                      </div>
                      <TeachingFigure v-else :figure="f" />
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
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { askConfirm } from '@/views/admin/useConfirm';
// html2canvas 体积大，仅导出图片时动态加载
import CompletionCard from '@/components/CompletionCard.vue';
import MarkdownRenderer from '@/components/MarkdownRenderer.vue';
import TeachingDiagram from '@/components/TeachingDiagram.vue';
import TeachingFigure from '@/components/TeachingFigure.vue';
import SessionFeedbackPanel from '@/components/learning/SessionFeedbackPanel.vue';
import AiContentNote from '@/components/AiContentNote.vue';
import ImmersiveMenu from '@/components/ImmersiveMenu.vue';
import { aiTeachingAPI, type SessionDetail, type WrapupArtifact } from '@/api/aiTeaching';
import { toast } from '@/utils/toast';
import api from '@/utils/api';
import { unwrap } from '@/views/learner/unwrap';
import { END_WITHOUT_FINISH_LABEL, isClosureGateCode, resolveClosureGateCopy, resolveClosureGateMessage } from '@/views/learner/closureGate';
import { isProjectionMode } from '@/utils/projection';
import { replanModeForRecommendation } from '@/utils/replanSignal';

/* 头部按钮与窄屏 ⋮ 菜单、两条加载路径各写一份的提示，收成单源避免改一处漏一处 */
const EXPORT_PDF_LABEL = '打印或另存为 PDF';
const EVAL_NOT_FOUND_MSG = '未找到该会话评估结果';

const route = useRoute();
const router = useRouter();

const taskId = computed(() => route.params.taskId as string);
const sessionId = computed(() => route.params.sessionId as string);

const learningPathDetailBasePath = computed(() => '/learning-path');
const learningPathsPath = computed(() => '/learning-paths');
const learnBasePath = computed(() => '/learn');

const loading = ref(true);
const error = ref('');
/** 课次是否已结算（见 probeTaskCompleted）：已结算则不再递「完成任务」入口 */
const taskCompleted = ref(false);
let taskProbeDone = false;
/** 结算失败时继续轮询：后端每 2 分钟自动重结算一次（预算 ≤3），前端不再让用户「重新进入」空等 */
const finalizationRetrying = ref(false);
let finalizationRetryPolls = 0;
const FINALIZATION_RETRY_MAX_POLLS = 6;
const FINALIZATION_RETRY_POLL_MS = 30_000;
const sessionDetail = ref<SessionDetail | null>(null);
const pollTimer = ref<number | null>(null);
const reportRef = ref<HTMLElement | null>(null);
const exportingImage = ref(false);
/** 仅图片导出瞬间为 true：长报告折叠课堂回看后，导出的摘要图里带一条说明。 */
const exportTranscriptOmitted = ref(false);
/* 单张 PNG 的保守安全上限：Chromium 单边约 32767px、总面积约 268M；
   这里留一半余量，也避开移动 WebKit 的 16M 像素上限。页面在 1920 视口
   实测 2735px 高 → ×2 = 5470px，正常摘要远低于上限。 */
const EXPORT_IMAGE_SCALE = 2;
const MAX_EXPORT_CANVAS_SIDE = 16000;
const MAX_EXPORT_CANVAS_AREA = 64_000_000;
const completeTaskBusy = ref(false);
/** 结算门禁（末问未答/小测未闭合/契约未达）时的可执行提示；null 表示无阻断。
 *  与课堂页共用同一份 code → 文案映射（见 views/learner/closureGate.ts）。 */
const settleBlocked = ref<{ code: string; title: string; message: string } | null>(null);
const settleBlockedCopy = computed(() => (settleBlocked.value ? resolveClosureGateCopy(settleBlocked.value.code) : null));
const subjectiveDifficulty = ref<number | undefined>(undefined);
const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 60000;
let pollStartedAt = 0;
let pollHiddenAt = 0;
let pollingActive = false;
let componentUnmounted = false;

const wrapup = computed<WrapupArtifact>(() => {
  return sessionDetail.value?.wrapup || {
    status: 'summary-only',
    sources: { summary: 'fallback', evaluation: 'failed' },
    summary: {
      topicSummary: '本次会话未正常结束，没有生成学习总结。',
      knowledgeSummary: '未生成知识点评估。',
      practiceAdvice: '完成一次完整的课堂学习后即可查看练习建议。',
      learningEvaluation: '未生成学习评价。',
      knowledgeItems: [],
      keyTakeaways: [],
      actionPlan: [],
      evaluationHighlights: null,
      metricInterpretation: {
        session: '未生成本节课堂表现。',
        longTerm: '未生成长期状态评估。'
      },
      summaryVersion: 'v2'
    },
    evaluation: null,
    progress: {
      newlyMastered: [],
      movedToReview: [],
      stillLearning: [],
      unchangedMastered: []
    },
    evidence: {
      turnCount: 0,
      avgUnderstanding: null,
      avgEngagement: null,
      dominantCognitiveLevel: null,
      lastCognitiveLevel: null,
      topConfusionPoints: [],
      emotionalSignals: { positive: 0, neutral: 0, frustrated: 0, confused: 0 },
      completionCandidateSeen: false
    }
  };
});

const knowledgePoints = computed(() => sessionDetail.value?.knowledgePoints || []);
const evaluationDegraded = computed(() => {
  const currentWrapup = sessionDetail.value?.wrapup;
  if (!currentWrapup) return true;
  return currentWrapup?.evaluationSource === 'failed'
    || currentWrapup?.evaluationSource === 'unavailable'
    || currentWrapup?.sources?.evaluation === 'failed'
    || currentWrapup?.sources?.evaluation === 'unavailable';
});
const isTimeoutFallback = computed(() => sessionDetail.value?.wrapup?.sources?.summary === 'timeout-fallback');
/** 总结本体退化（占位/兜底文案）：与 evaluation 降级并列的横幅触发条件 */
const wrapupSummaryDegraded = computed(() => {
  const w = sessionDetail.value?.wrapup;
  if (!w) return false;
  return w.status === 'summary-only'
    || w.sources?.summary === 'fallback'
    || w.summarySource === 'fallback';
});
/** 重试入口：仅完结会话且产物确实退化时给出（守卫在后端还有一层同源判定） */
const canRetryWrapup = computed(() => {
  const detail = sessionDetail.value;
  if (!detail?.wrapup) return false;
  return detail.status === 'completed' && (wrapupSummaryDegraded.value || evaluationDegraded.value);
});
/** 终态未完成（failed/discarded/superseded，2026-11-05 UX 审计）：这类错误态走 error
    分支渲染（shouldContinuePolling 置 error），降级横幅整块被 v-else-if 遮住——「重试」
    在此只会重拉同一空态（无生成类请求），据此在 error 分支明示并撤下重试按钮 */
const terminalIncompleteSession = computed(() => {
  const detail = sessionDetail.value;
  return !!detail && !detail.wrapup && ['failed', 'discarded', 'superseded'].includes(detail.status);
});
const canSubmitSessionFeedback = computed(() => !isProjectionMode());
const mainDialogueMessages = computed(() => (sessionDetail.value?.messages || []).filter((message) => message.role === 'user' || message.role === 'assistant'));

/* 小测回放条目（2026-11-04 走查）：题面/选项/学生选择/对错在 teachingState.checkpointHistory，
   服务端 getSessionDetail 已剥答案键（correctOptionIds 绝不下发）。按 submittedAt 编进对话
   时间线，旧课同样可回放。 */
interface TranscriptCheckpoint {
  checkpointId?: string;
  title?: string;
  question?: string;
  type?: string;
  options?: Array<{ id: string; text: string }>;
  selectedOptionIds?: string[];
  /** 简答作答原文（历史行不带：服务端按隐私约定不落原文；此处由对话回放兜底取） */
  answerText?: string;
  passed?: boolean;
  submittedAt?: string;
}
const transcriptCheckpoints = computed<TranscriptCheckpoint[]>(() => {
  const state = sessionDetail.value?.state as Record<string, unknown> | null | undefined;
  const history = Array.isArray(state?.checkpointHistory) ? state!.checkpointHistory : [];
  return (history as TranscriptCheckpoint[]).filter((c) => c && (c.question || c.title));
});

/** 同一道检查点可能重答多次：历史按时间追加，按 checkpointId 取最后一次。
    之前直接 filter(passed===false)，同题两次未通过会在「错题与巩固」里重复出现。 */
const missedCheckpoints = computed<TranscriptCheckpoint[]>(() => {
  const latest = new Map<string, TranscriptCheckpoint>();
  for (const checkpoint of transcriptCheckpoints.value) {
    if (checkpoint.passed !== false) continue;
    const key = checkpoint.checkpointId?.trim()
      || `${checkpoint.question || checkpoint.title || ''}`;
    if (!key) continue;
    latest.set(key, checkpoint);
  }
  return [...latest.values()];
});

const probeDueMap = ref<Record<string, string>>({});
async function loadRetentionProbeSchedule() {
  try {
    const probes = await aiTeachingAPI.getRetentionProbesDue();
    const map: Record<string, string> = {};
    for (const p of probes || []) {
      const key = String(p.label || p.conceptKey || '').trim();
      if (!key) continue;
      const dt = p.scheduledAt ? new Date(p.scheduledAt) : null;
      if (dt && !Number.isNaN(dt.getTime())) {
        map[key] = `预计 ${dt.getMonth() + 1}月${dt.getDate()}日 重练`;
      }
    }
    probeDueMap.value = map;
  } catch {
    // 复习计划读取失败不阻断反馈页主展示
  }
}

const reviewScheduleItems = computed(() => {
  const prog = wrapup.value?.progress;
  const names = Array.from(new Set([
    ...(Array.isArray(prog?.movedToReview) ? prog!.movedToReview : []),
    ...(Array.isArray(prog?.stillLearning) ? prog!.stillLearning : []),
  ])).filter((n) => typeof n === 'string' && n.trim());
  return names.map((label) => ({
    label,
    scheduleText: probeDueMap.value[label] || '已加入复习计划',
  }));
});

/** 简答作答是否只能从对话推断（无 checkpointId 或无精确命中）：模板据此标注来源 */
function answerIsInferred(cp: TranscriptCheckpoint): boolean {
  if (cp.answerText?.trim() || (cp.selectedOptionIds || []).length) return false;
  return answerWithSource(cp).inferred;
}

function formatChosenOptions(cp: TranscriptCheckpoint): string {
  const answerText = cp.answerText?.trim();
  if (answerText) return answerText;
  const chosen = cp.selectedOptionIds || [];
  if (chosen.length) {
    const opts = cp.options || [];
    return chosen
      .map((id) => opts.find((o) => o.id === id)?.text || id)
      .join('、');
  }
  // 简答题：服务端按隐私约定不落作答原文，但学员当时的原话就在课堂对话里
  //（提交时以「我的答案：…」落成 user 消息，并带该消息自己的 checkpointId）。
  // 优先按 id 精确配对；存量会话没有 id 才回退按时间邻近猜。
  return answerWithSource(cp).text || '已提交作答';
}

/**
 * 在课堂对话里回捞简答作答。
 *
 * 2026-12-08 外部走查 P0-2：此处原先是**纯按时间猜**——取「该检查点提交时间之前最近的一条
 * 学员消息」。重问（换表征后换了题面）之后这条猜法会捞到原题那次作答，于是报告里出现
 * 「学员没见过的题面 + 他对另一道题的回答」，比留占位更糟。
 * 现在先按消息上的 checkpointId 精确配对（写入侧 2026-12-08 起会带上），存量消息无 id 时
 * 才回退旧逻辑，且回退结果要标成推断来源，不得当作事实展示。
 */
function answerWithSource(cp: TranscriptCheckpoint): { text: string; inferred: boolean } {
  const messages = sessionDetail.value?.messages || [];
  const cpId = String(cp.checkpointId || '').trim();
  if (cpId) {
    const exact = messages.filter(
      (m) => m.role === 'user' && String((m as { checkpointId?: string }).checkpointId || '').trim() === cpId
    );
    // 同题重答会有多条，取最后一条（与 checkpointHistory 取最后一次的口径一致）
    const last = exact[exact.length - 1];
    const text = String(last?.content || '').trim().replace(/^我的答案[:：]\s*/, '');
    if (text) return { text, inferred: false };
  }
  const guessed = guessAnswerFromTranscript(cp);
  return { text: guessed, inferred: !!guessed };
}

/** 存量兜底：没有 checkpointId 时按提交时间邻近后捞，结果一律视为推断 */
function guessAnswerFromTranscript(cp: TranscriptCheckpoint): string {
  const messages = sessionDetail.value?.messages || [];
  const deadline = toTs(cp.submittedAt);
  const candidates = messages.filter((m) => m.role === 'user');
  if (!candidates.length) return '';
  const picked = (deadline
    ? [...candidates].reverse().find((m) => !toTs(m.timestamp) || toTs(m.timestamp) <= deadline)
    : candidates[candidates.length - 1]) || candidates[candidates.length - 1];
  const text = String(picked?.content || '').trim();
  if (!text) return '';
  // 去掉提交时加的内部模板前缀，只留学员自己的话。
  return text.replace(/^我的答案[:：]\s*/, '');
}

function jumpToTranscript() {
  transcriptExpanded.value = true;
  nextTick(() => {
    document.getElementById('sec-transcript')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}

type TranscriptEntry =
  | { kind: 'message'; key: string; ts: number; stage?: string; message: (typeof mainDialogueMessages.value)[number] }
  | { kind: 'checkpoint'; key: string; ts: number; stage?: string; checkpoint: TranscriptCheckpoint };

const toTs = (value: unknown): number => {
  const t = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

/* 当堂对话默认**整块折叠**（2026-11-06 走查）：用户刚从课堂出来，进报告页是看总结的，
   不是把聊天记录再读一遍。此前默认铺开最近两条（长讲解一条就几百字），底部这个模块
   仍然占掉小半屏且没有"可以收起来"的预期。现在只有标题行 + 一颗展开按钮。
   导出图片/打印前会临时全展开，避免导出的报告缺内容；若展开后超过单张 canvas
   上限，图片版折叠回看并在导出图顶部说明，完整内容由打印/PDF 承接。 */
const transcriptExpanded = ref(false);
const transcriptEntries = computed<TranscriptEntry[]>(() => {
  // 白板快照去重（2026-11-04 用户反馈「看图都是一张图」）：直播时每回合内联当前板快照
  // 是对的（学生始终看得到板），但回放时同版快照逐条重画——本例 6 条图只有 2 个版本，
  // 每版重复 3 次。回放语义改为「板变了才画新版」：按 boardRevision（缺省退回 spec 内容）
  // 与 mermaid code 去重，重复快照不再渲染，正文照常回放。
  const seenBoardSigs = new Set<string>();
  const boardSig = (figure: { boardRevision?: number; spec?: unknown }): string => (
    figure.boardRevision != null ? `r${figure.boardRevision}` : JSON.stringify(figure.spec ?? null)
  );
  /* 小测回放锚点（2026-11-08 外评 #1）：checkpointHistory 只带 submittedAt（结算时刻），
     直接按它全局排序，小测卡会排到学生作答气泡与 AI 点评之后——「先批改完、最后才出题卡」
     的因果倒置。回放改为按题面文本把小测卡锚回提问的那条 assistant 消息正下方（出题正文 →
     学生作答 → 判定卡的自然顺序）；题面对不上的旧数据退回 submittedAt 排序。 */
  const normForAnchor = (text: unknown): string => String(text ?? '').replace(/[\s*#>`「」『』]/g, '');
  const anchoredByMessage = new Map<number, TranscriptCheckpoint[]>();
  const unanchoredCheckpoints: TranscriptCheckpoint[] = [];
  let anchorCursor = 0;
  for (const checkpoint of transcriptCheckpoints.value) {
    const q = normForAnchor(checkpoint.question || checkpoint.title);
    let matchedAt = -1;
    if (q) {
      const messages = mainDialogueMessages.value;
      for (let i = anchorCursor; i < messages.length; i += 1) {
        const candidate = messages[i];
        if (candidate.role === 'assistant' && normForAnchor(candidate.content).includes(q)) {
          matchedAt = i;
          break;
        }
      }
    }
    if (matchedAt >= 0) {
      anchorCursor = matchedAt + 1;
      const bucket = anchoredByMessage.get(matchedAt) || [];
      bucket.push(checkpoint);
      anchoredByMessage.set(matchedAt, bucket);
    } else {
      unanchoredCheckpoints.push(checkpoint);
    }
  }
  const entries: TranscriptEntry[] = [];
  mainDialogueMessages.value.forEach((message, index) => {
    // 无条件过滤：filter 天然放行首次出现的快照（同时登记签名），其后同版快照被剔
    const freshFigures = (message.figures || []).filter((f) => {
      const sig = 'b' + boardSig(f);
      if (seenBoardSigs.has(sig)) return false;
      seenBoardSigs.add(sig);
      return true;
    });
    const freshDiagrams = (message.diagrams || []).filter((d) => {
      const sig = 'm' + d.code;
      if (seenBoardSigs.has(sig)) return false;
      seenBoardSigs.add(sig);
      return true;
    });
    const dropped = freshFigures.length !== (message.figures || []).length
      || freshDiagrams.length !== (message.diagrams || []).length;
    const view = dropped ? { ...message, figures: freshFigures, diagrams: freshDiagrams } : message;
    entries.push({
      kind: 'message' as const,
      key: `m-${index}-${message.timestamp || ''}`,
      ts: toTs(message.timestamp),
      message: view,
    });
    for (const checkpoint of anchoredByMessage.get(index) || []) {
      entries.push({
        kind: 'checkpoint' as const,
        key: `cp-${index}-${checkpoint.checkpointId || checkpoint.submittedAt || ''}`,
        ts: toTs(checkpoint.submittedAt),
        checkpoint,
      });
    }
  });
  // 锚不上的旧课数据：按 submittedAt 稳定插回时间线（同刻消息在前，与旧排序口径一致）。
  // 不能整体重排——锚定卡的真实位置（紧跟题面）优先于它的结算时间戳。
  const fallbackEntries: TranscriptEntry[] = unanchoredCheckpoints.map((checkpoint, index) => ({
    kind: 'checkpoint' as const,
    key: `cp-fb-${index}-${checkpoint.checkpointId || checkpoint.submittedAt || ''}`,
    ts: toTs(checkpoint.submittedAt),
    checkpoint,
  }));
  fallbackEntries.sort((a, b) => a.ts - b.ts);
  const merged: TranscriptEntry[] = [];
  let fallbackCursor = 0;
  for (const entry of entries) {
    while (fallbackCursor < fallbackEntries.length && fallbackEntries[fallbackCursor].ts < entry.ts) {
      merged.push(fallbackEntries[fallbackCursor]);
      fallbackCursor += 1;
    }
    merged.push(entry);
  }
  merged.push(...fallbackEntries.slice(fallbackCursor));

  /* 课堂回看的阶段锚点（2026-11-24）：回放此前只有一条条消息，读起来像聊天记录导出；
     这里给「开场 / 白板出现 / 检查点 / 收束」四个真实节点加分隔，和课堂页的节奏对齐。
     只标第一次出现的位置，不按每条消息重复；没有对应节点时自然不出现。 */
  const stageAt = new Map<number, string>();
  if (merged.length) stageAt.set(0, '开场');
  const firstVisual = merged.findIndex((entry) => entry.kind === 'message'
    && ((entry.message.figures?.length || 0) > 0 || (entry.message.diagrams?.length || 0) > 0));
  if (firstVisual > 0) stageAt.set(firstVisual, '白板出现');
  const firstCheckpoint = merged.findIndex((entry) => entry.kind === 'checkpoint');
  if (firstCheckpoint > 0) stageAt.set(firstCheckpoint, '课堂检查点');
  const lastIndex = merged.length - 1;
  if (lastIndex > 0 && merged[lastIndex].kind === 'message') stageAt.set(lastIndex, '完成');

  return merged.map((entry, index) => (
    stageAt.has(index) ? { ...entry, stage: stageAt.get(index) } : entry
  ));
});
/* 计数同源（2026-11-06 修 bug）：卡头此前报 mainDialogueMessages.length（只有 user/assistant
   消息），而展开按钮报 transcriptEntries.length - 2（消息 + 小测回放卡），于是出现过
   「47 条消息 / 展开更早的 54 条」这种总数小于分项的自相矛盾。现在两边都读 transcriptEntries，
   卡头也就是这一条时间线的总条数。 */
const transcriptTotalCount = computed(() => transcriptEntries.value.length);
/** 回看卡头的两个真实读数：白板只在版本变化时计一次（transcriptEntries 已去重），
    小测按时间线里的回放卡计。不用消息总数去凑。 */
const transcriptBoardCount = computed(() => transcriptEntries.value.filter((entry) => (
  entry.kind === 'message'
  && (
    (entry.message.figures?.some((f) => !f.supersededBy) || false)
    || (entry.message.diagrams?.length || 0) > 0
  )
)).length);
const transcriptCheckpointCount = computed(() => transcriptEntries.value.filter((entry) => entry.kind === 'checkpoint').length);
/** 本节终版知识白板：倒序取最后一次更新的板书/视觉画布，置顶到课后总结卡里帮助 1 秒回忆整课结构 */
const finalBoardFigure = computed(() => {
  const entries = transcriptEntries.value;
  let fallback: any = null;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.kind !== 'message') continue;
    const figs = entry.message.figures || [];
    for (let j = figs.length - 1; j >= 0; j -= 1) {
      const f = figs[j];
      if (!f) continue;
      if (f.kind === 'visual-canvas' || f.board) return f;
      if (!fallback) fallback = f;
    }
  }
  return fallback;
});
const visibleTranscriptEntries = computed(() => (
  transcriptExpanded.value ? transcriptEntries.value : []
));
// 折叠触发器只说动作（2026-11-28 文案查重）：卡头统计 Pill 已有「N 条对话 / 小测 N 道」，
// 按钮再写「展开 19 条对话」就把同一个数字说两遍。数量归 Pill，按钮只讲展开/收起。
const transcriptToggleLabel = computed(() => (
  transcriptExpanded.value ? '收起对话' : '展开对话'
));
/** 导出前展开全部对话（返回是否临时展开，便于导出后恢复用户原本的折叠状态） */
const expandTranscriptForExport = async () => {
  if (!transcriptTotalCount.value || transcriptExpanded.value) return false;
  transcriptExpanded.value = true;
  await nextTick();
  return true;
};

/* 会话活跃时长（分钟）：wrapup 缺省时用消息时间戳估算，间隔 > 30 分钟视为暂停 */
const activeDurationMinutes = computed(() => {
  const minutes = sessionDetail.value?.wrapup?.duration ?? sessionDetail.value?.duration;
  if (typeof minutes === 'number' && minutes > 0) return minutes;
  const times = mainDialogueMessages.value
    .map((m) => (m.timestamp ? new Date(m.timestamp).getTime() : NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b);
  if (times.length < 2) return 0;
  let active = 0;
  for (let i = 1; i < times.length; i++) {
    active += Math.min((times[i] - times[i - 1]) / 60000, 30);
  }
  return Math.max(0, Math.round(active));
});

const durationSeconds = computed(() => Math.max(0, Math.round(activeDurationMinutes.value * 60)));

const getMessageRoleLabel = (role: string) => (role === 'assistant' ? 'AI 导师' : '你');

const formatMessageTime = (value: string) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const stopPolling = () => {
  if (pollTimer.value) {
    clearTimeout(pollTimer.value);
    pollTimer.value = null;
  }
  pollingActive = false;
};

const shouldContinuePolling = (detail: SessionDetail | null) => {
  if (!detail) return true;
  // 终态/不可恢复状态：停止轮询，展示明确状态（不再空等 60s）
  if (['failed', 'discarded', 'superseded'].includes(detail.status)) {
    stopPolling();
    error.value = '课堂未能正常完成，暂无可展示的学习反馈。';
    return false;
  }
  if (detail.status === 'finalization_failed') {
    // 后端已有有界自愈（冷却 2 分钟、≤3 次）。这里跟着它多等几轮，
    // 而不是立刻让用户「重新进入」——那等于把自动重试藏起来（#115）。
    if (finalizationRetryPolls < FINALIZATION_RETRY_MAX_POLLS) {
      finalizationRetryPolls += 1;
      finalizationRetrying.value = true;
      error.value = '';
      return true;
    }
    stopPolling();
    finalizationRetrying.value = false;
    error.value = '课堂结算暂未完成，稍后重新进入仍可查看结果。';
    return false;
  }
  finalizationRetrying.value = false;
  finalizationRetryPolls = 0;
  if (['active', 'paused', 'initializing'].includes(detail.status)) {
    stopPolling();
    error.value = '课堂还在进行中，结束后才会生成学习反馈。';
    return false;
  }
  if (!detail.wrapup) return true;
  if (!detail.wrapup.summary?.topicSummary) return true;
  return false;
};

const schedulePoll = (delay = POLL_INTERVAL_MS) => {
  if (!pollingActive || componentUnmounted || document.hidden || pollTimer.value) return;
  pollTimer.value = window.setTimeout(() => {
    pollTimer.value = null;
    void pollEvaluation();
  }, delay);
};

const pollEvaluation = async () => {
  if (!pollingActive || componentUnmounted || document.hidden) return;
  // 结算自动重试期间不套用 60s 总超时：后端冷却 2 分钟/次，窗口由重试轮数约束
  if (!finalizationRetrying.value && Date.now() - pollStartedAt >= POLL_TIMEOUT_MS) {
    stopPolling();
    error.value = '评估生成超时，请稍后重试。';
    return;
  }

  try {
    const detail = await aiTeachingAPI.getSessionDetail(sessionId.value);
    if (componentUnmounted || !pollingActive) return;
    if (!detail) throw new Error(EVAL_NOT_FOUND_MSG);
    sessionDetail.value = detail;
    void probeTaskCompleted();
    if (shouldContinuePolling(detail)) {
      schedulePoll(finalizationRetrying.value ? FINALIZATION_RETRY_POLL_MS : POLL_INTERVAL_MS);
    } else {
      stopPolling();
    }
  } catch (err: any) {
    if (componentUnmounted) return;
    // 网络类错误跳过本轮继续轮询（会话可能仍在后台结算），仅确定性失败才终止。
    // 500/502/503 是后端瞬时故障（结算/总结生成期最常见），必须留在可重试分支：
    // 旧实现把 500 与 404/401 并列当终态，一次抖动就让用户看到「加载评估失败」并停轮询，
    // 与后端自动重试窗口相悖。POLL_TIMEOUT_MS 仍是最终兜底。
    const status = (err as any)?.status;
    if (status === 404 || status === 401) {
      stopPolling();
      error.value = err?.message || '加载评估失败';
      return;
    }
    schedulePoll();
  }
};

const handleVisibilityChange = () => {
  if (document.hidden) {
    if (pollingActive) {
      pollHiddenAt = Date.now();
      if (pollTimer.value) {
        clearTimeout(pollTimer.value);
        pollTimer.value = null;
      }
    }
    if (regenTimer) {
      clearTimeout(regenTimer);
      regenTimer = null;
    }
    return;
  }

  if (pollingActive) {
    if (pollHiddenAt) pollStartedAt += Date.now() - pollHiddenAt;
    pollHiddenAt = 0;
    schedulePoll(0);
  }
  if (regenPolling.value) scheduleRegenPoll(0);
};

/* 降级总结手动重试（2026-10-12）：后端守卫同步应答、重活后台执行（硬帽 480s+240s），
   这里触发后按 regeneratedAt 变化轮询收结果，不挂长请求；超时上限对齐后端硬帽留余量 */
const regenBusy = ref(false);
const regenPolling = ref(false);
const regenNotice = ref('');
const REGEN_POLL_INTERVAL_MS = 15000;
const REGEN_POLL_TIMEOUT_MS = 15 * 60 * 1000;
let regenTimer: number | null = null;
let regenStartedAt = 0;
let regenBaselineAt = '';

const stopRegenPolling = () => {
  if (regenTimer) {
    clearTimeout(regenTimer);
    regenTimer = null;
  }
  regenPolling.value = false;
};

const isWrapupDegradedState = (value: string | undefined) => value === 'failed' || value === 'unavailable';

const wrapupStillDegraded = (detail: SessionDetail | null) => {
  const w = detail?.wrapup;
  if (!w) return false;
  return w.status === 'summary-only'
    || w.sources?.summary === 'fallback'
    || w.summarySource === 'fallback'
    || isWrapupDegradedState(w.sources?.evaluation)
    || isWrapupDegradedState(w.evaluationSource);
};

const scheduleRegenPoll = (delay = REGEN_POLL_INTERVAL_MS) => {
  if (!regenPolling.value || componentUnmounted || document.hidden || regenTimer) return;
  regenTimer = window.setTimeout(() => {
    regenTimer = null;
    void pollRegenStatus();
  }, delay);
};

const pollRegenStatus = async () => {
  if (!regenPolling.value || componentUnmounted || document.hidden) return;
  if (Date.now() - regenStartedAt >= REGEN_POLL_TIMEOUT_MS) {
    stopRegenPolling();
    regenNotice.value = '重试耗时较长，可稍后刷新页面查看结果';
    return;
  }
  try {
    const detail = await aiTeachingAPI.getSessionDetail(sessionId.value);
    if (componentUnmounted || !regenPolling.value) return;
    if (detail) sessionDetail.value = detail;
    // regeneratedAt 出现/变化 = 后端一轮重生成已落库（时钟无关的落库信号），按产物质量收口
    const regenAt = String(detail?.wrapup?.regeneratedAt || '');
    if (regenAt && regenAt !== regenBaselineAt) {
      stopRegenPolling();
      if (wrapupStillDegraded(detail)) {
        regenNotice.value = '这次重试仍未生成完整总结，可再试一次';
      } else {
        regenNotice.value = '';
        toast.success('学习总结已重新生成');
      }
      return;
    }
    scheduleRegenPoll();
  } catch {
    // 网络抖动跳过本轮继续等（重生成在后台跑），超时分支负责终止
    scheduleRegenPoll();
  }
};

const retryWrapup = async () => {
  if (regenBusy.value || regenPolling.value || !sessionId.value) return;
  regenBusy.value = true;
  regenNotice.value = '';
  try {
    regenBaselineAt = String(sessionDetail.value?.wrapup?.regeneratedAt || '');
    const result = await aiTeachingAPI.regenerateWrapup(sessionId.value);
    if (result.started) {
      regenPolling.value = true;
      regenStartedAt = Date.now();
      // 首查走常规间隔：重生成硬帽 8 分钟起步，0ms 立即查必然拿到旧产物
      scheduleRegenPoll();
    } else {
      regenNotice.value = result.skipped || result.error || '暂时无法重试，请稍后再试';
    }
  } catch (err: any) {
    regenNotice.value = err?.message || '重试请求失败，请稍后再试';
  } finally {
    regenBusy.value = false;
  }
};

const fetchEvaluation = async () => {
  stopPolling();
  loading.value = true;
  error.value = '';
  pollStartedAt = Date.now();
  pollHiddenAt = 0;
  try {
    const detail = await aiTeachingAPI.getSessionDetail(sessionId.value);
    if (componentUnmounted) return;
    sessionDetail.value = detail;
    // 已结束的会话不会再进轮询，首屏这一跳是它唯一的机会（probeTaskCompleted 自带一次守卫）
    void probeTaskCompleted();
    void loadRetentionProbeSchedule();
    if (!detail) {
      error.value = EVAL_NOT_FOUND_MSG;
      return;
    }

    if (shouldContinuePolling(detail)) {
      pollingActive = true;
      if (document.hidden) pollHiddenAt = Date.now();
      schedulePoll();
    } else {
      stopPolling();
    }
  } catch (err: any) {
    // 与轮询分支同口径：5xx 是结算期瞬时故障，先转进轮询（含 60s 总超时兜底），
    // 只对 404/401 这类确定性失败直接报终态。
    const status = (err as any)?.status;
    if (status === 404 || status === 401) {
      error.value = err?.message || '加载评估失败';
    } else {
      pollingActive = true;
      pollStartedAt = Date.now();
      if (document.hidden) pollHiddenAt = Date.now();
      schedulePoll();
    }
  } finally {
    loading.value = false;
  }
};

const goBackToPath = (forceRefresh?: boolean) => {
  const pathId = (route.query.pathId as string) || '';
  if (pathId) {
    const query: Record<string, string> = {};
    if (forceRefresh) query.t = String(Date.now());
    router.push({ path: `${learningPathDetailBasePath.value}/${pathId}`, query });
    return;
  }
  /* 无 pathId（历史页等入口进来）：优先回到 SPA 来路，别把用户甩到路径列表（2026-09-23） */
  if (!forceRefresh) {
    const back = router.options.history.state.back;
    if (typeof back === 'string' && back.startsWith('/')) {
      router.back();
      return;
    }
  }
  router.push(learningPathsPath.value);
};

/**
 * 课次是否已在路径侧计入完成（2026-11-03 走查 S4-5 根因修复）。
 *
 * 实测：评估页顶部写「本次学习已结束」，同页底部却又递一颗「完成任务」并注明"会推进路径进度"，
 * 而路径页早已把这节算进完成（阶段 1 = 1/2）——同一件事像是没做完，还能再做一遍。
 * 判据不靠页面猜，直接用课次状态（`task.status === 'completed'`），
 * 与 handleAction('continue-task') 里的 P27 探针同源。只探一次，失败按未结算处理（保持原入口）。
 */
async function probeTaskCompleted() {
  if (taskProbeDone) return;
  taskProbeDone = true;
  try {
    const task = unwrap<{ status?: string } | null>(await api.get(`/learning/tasks/${taskId.value}`));
    taskCompleted.value = task?.status === 'completed';
  } catch { /* 探测失败：按未结算处理，不改变既有入口 */ }
}

const handleAction = async (action: 'end' | 'continue-task' | 'complete-task' | 'end-only') => {
  if (action === 'end-only') {
    /* 与课堂页同一颗持久出口：结束学习不计入完成（服务端 end_only）。
       服务端对 end_only 豁免全部收束判据，因此它就是「所有门禁都可用」的那条路。 */
    if (completeTaskBusy.value) return;
    completeTaskBusy.value = true;
    settleBlocked.value = null;
    try {
      const result = await aiTeachingAPI.finalizeSessionReliably(sessionId.value, {
        action: 'end_only',
        revision: sessionDetail.value?.revision || 0,
        reason: 'manual-end'
      });
      if (sessionDetail.value) sessionDetail.value.revision = result.revision;
      toast.success('本次学习已结束，本次不计入任务完成进度');
      goBackToPath(true);
    } catch (err: any) {
      const recoveredRevision = err?.finalization?.revision;
      if (sessionDetail.value && Number.isInteger(recoveredRevision)) {
        sessionDetail.value.revision = recoveredRevision;
      }
      toast.error(err?.response?.data?.error?.message || err?.message || '结束学习失败');
    } finally {
      completeTaskBusy.value = false;
    }
    return;
  }
  if (action === 'continue-task') {
    /* P27（2026-11-01 走查实锤）：任务已结算时直进课堂，boot() 会拿到 mode:'completed'
       并原路 replace 回本页（后端拒绝为已完成任务开新课的守卫），一来一回表现为
       「点了没反应」。先探任务态：已完成 → 带 ?mode=extension 进延伸课（课堂页既有通道，
       #124——基于本课加练，不结算任务）；未完成/探测失败 → 维持原语义回课堂继续本任务。 */
    try {
      const task = unwrap<{ status?: string } | null>(await api.get(`/learning/tasks/${taskId.value}`));
      if (task?.status === 'completed') {
        const pathId = route.query.pathId as string | undefined;
        router.push({
          path: `${learnBasePath.value}/${taskId.value}`,
          query: { mode: 'extension', ...(pathId ? { pathId } : {}) },
        });
        return;
      }
    } catch { /* 探测失败按未完成处理：常规课堂入口本来就能进 */ }
    router.push(`${learnBasePath.value}/${taskId.value}`);
    return;
  }

  if (action === 'complete-task') {
    if (completeTaskBusy.value) return;
    completeTaskBusy.value = true;
    settleBlocked.value = null;
    try {
      const result = await aiTeachingAPI.finalizeSessionReliably(sessionId.value, {
        action: 'complete_task',
        revision: sessionDetail.value?.revision || 0,
        // 仅作历史兼容/幂等请求身份：服务端以 computeEffectiveDurationMinutes 的有效时长
        // 作为台账/指标/报告的唯一口径（见 SessionFinalizationService.resolveEffectiveDurationMinutes）。
        actualMinutes: Math.ceil(durationSeconds.value / 60),
        subjectiveDifficulty: subjectiveDifficulty.value
      });
      if (sessionDetail.value) sessionDetail.value.revision = result.revision;
      toast.success('已将本任务标记为完成');
      goBackToPath(true);
    } catch (err: any) {
      const recoveredRevision = err?.finalization?.revision;
      if (sessionDetail.value && Number.isInteger(recoveredRevision)) {
        sessionDetail.value.revision = recoveredRevision;
      }
      const errorBody = err?.response?.data?.error;
      const code = String(err?.code || errorBody?.code || err?.finalization?.lastErrorCode || '');
      const message = String(errorBody?.message || err?.message || '');
      // 与课堂页同一组门禁、同一份文案与下一步入口（末问 / 小测 / 末次检查 / 课堂契约）。
      if (isClosureGateCode(code)) {
        settleBlocked.value = {
          code,
          title: resolveClosureGateCopy(code).title,
          message: resolveClosureGateMessage(code, message)
        };
      } else {
        toast.error(message || '标记任务完成失败');
      }
    } finally {
      completeTaskBusy.value = false;
    }
    return;
  }

  settleBlocked.value = null;
  goBackToPath();
};

/** 结算门禁恢复：回到课堂继续最后一次作答（路径 id 有则带上，返回时仍能回到路径详情） */
const goAnswerLastQuestion = () => {
  const pathId = (route.query.pathId as string) || '';
  router.push({
    path: `${learnBasePath.value}/${taskId.value}`,
    query: pathId ? { pathId } : undefined
  });
};

const handleAdvisoryAction = async (action: string) => {
  const detail = sessionDetail.value;
  const advisory = detail?.advisory;
  if (!detail || !advisory?.shouldSuggest) return;

  // 轻埋点：保留/稍后/预览/已采用此前零服务端记录（审计无法区分「没处置」与「点了保留」）。
  // 失败不影响提示与主流程，静默降级。
  const reportAdvisoryResponse = (a: 'keep' | 'later' | 'preview' | 'adopt') => {
    const sid = sessionId.value;
    if (!sid) return;
    void aiTeachingAPI.recordAdvisoryResponse(sid, a).catch(() => { /* 埋点失败静默 */ });
  };

  if (action === 'keep') {
    toast.success('已保留当前学习计划');
    // 本地同步已决策态：按钮区立即换成已保持提示，不用等重进页面拉 learnerResponse
    if (detail.advisory) {
      detail.advisory.learnerResponse = { action: 'keep', at: new Date().toISOString() };
    }
    reportAdvisoryResponse('keep');
    return;
  }
  if (action === 'later') {
    toast.info('已保留建议，你可以稍后再决定');
    reportAdvisoryResponse('later');
    return;
  }
  if (action === 'preview') {
    reportAdvisoryResponse('preview');
    await askConfirm({
      title: advisory.ui.title || '调整建议',
      // 2026-11-04 与 CompletionCard 同口径剥离已存库安抚句：模板已不再生成，弹窗不得再复现「不会覆盖/影响已完成内容」
      message: (advisory.ui.body || '')
        .replace(/该调整只会调整后续阶段的课程安排，(?:不会覆盖|不影响)你已完成的内容。/g, '')
        .trim() || advisory.rationale,
      confirmText: '知道了',
      danger: false,
    });
    return;
  }

  const resolvedAction = action === 'confirm' ? advisory.recommendation : action;
  if (!['reinforce', 'slow_down', 'resequence', 'accelerate'].includes(resolvedAction)) {
    toast.warning('当前建议不需要调整学习路径');
    return;
  }

  const learningPathId = route.query.pathId as string;
  if (!learningPathId) {
    toast.warning('当前会话缺少学习路径信息，暂无法调整下一阶段');
    return;
  }

  const ok = await askConfirm({
    title: '调整当前路径',
    message: '将调整当前路径的后续阶段，已完成任务不受影响。',
    confirmText: '调整路径',
    danger: false,
  });
  if (!ok) return;

  try {
    const reasonMap: Record<string, string> = {
      reinforce: '根据课后建议，为下一阶段补强关键薄弱点',
      resequence: '根据课后建议，调整下一阶段顺序以降低理解风险',
      accelerate: '根据课后建议，压缩下一阶段以加快推进',
      slow_down: '根据课后建议，放慢下一阶段节奏'
    };
    const res = await api.post(`/learning/paths/${learningPathId}/replan`, {
      triggerSource: 'ai-teaching',
      mode: replanModeForRecommendation(resolvedAction),
      reason: reasonMap[resolvedAction],
      // 用户已在本弹窗二次确认：跳过 awaiting-confirmation，直接执行重设计
      requireConfirmation: false,
      evidence: {
        advisoryAction: resolvedAction,
        advisory,
        wrapup: detail.wrapup,
        taskId: taskId.value,
        taskTitle: detail.topic
      }
    });
    const replanRes = (res as any)?.data || res;
    if (replanRes?.status === 'awaiting-confirmation' || replanRes?.enabled === false) {
      toast.warning('调整方案已生成，需在路径页确认后生效');
    } else {
      // P1-7：真执行也是漏斗的一档，此前只记保留/稍后/预览，执行永远显示为 0。
      reportAdvisoryResponse('adopt');
      toast.success('已调整当前路径的后续阶段');
    }
  } catch (err: any) {
    toast.error(err?.message || '调整下一阶段失败');
  }
};

const formatTime = (seconds: number) => {
  const totalMins = Math.round(seconds / 60);
  if (totalMins < 1) return '不足 1 分钟';
  if (totalMins < 60) return `${totalMins} 分钟`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return mins ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
};

const getExportFilename = () => {
  const topic = sessionDetail.value?.topic || '学习评估';
  const date = new Date().toISOString().slice(0, 10);
  // 过滤文件名非法字符，避免下载失败
  const safeTopic = topic.replace(/[\\/:*?"<>|]/g, '_');
  return `${safeTopic}-${date}`;
};


/** 展开全文后按 2× 截图会超过浏览器单张 canvas 上限？无布局的测试环境（0）按不超限处理。 */
const exportCanvasWouldOverflow = (el: HTMLElement) => {
  const width = el.scrollWidth;
  const height = el.scrollHeight;
  if (width <= 0 || height <= 0) return false;
  const canvasWidth = Math.ceil(width * EXPORT_IMAGE_SCALE);
  const canvasHeight = Math.ceil(height * EXPORT_IMAGE_SCALE);
  return canvasWidth > MAX_EXPORT_CANVAS_SIDE
    || canvasHeight > MAX_EXPORT_CANVAS_SIDE
    || canvasWidth * canvasHeight > MAX_EXPORT_CANVAS_AREA;
};

const exportImage = async () => {
  if (!reportRef.value || exportingImage.value) return;
  exportingImage.value = true;
  const transcriptWasExpanded = transcriptExpanded.value;
  const expandedForExport = await expandTranscriptForExport();
  let collapsedForCanvasLimit = false;
  /* html2canvas-pro 不识别 CSS zoom：报告在 .v2-page 内（≥1600 视口 zoom 1.08–1.3），
     它会拿视觉 rect 当布局坐标，导出图按 1/zoom 缩小、右侧留白或被裁。导出期间把
     页面 zoom 摘掉（还原后无痕），截完再恢复。 */
  const zoomHost = reportRef.value.closest('.v2-page') as HTMLElement | null;
  try {
    await nextTick();
    /* 2026-12-16 按钮级走查 P2：完整展开长课回看后（实测 66,385px 高），2× 画布达
       3150×131,638，超过浏览器上限，toDataURL 返回 data:,（下载 0 字节却提示成功）。
       超限时图片版退回摘要：临时折叠课堂回看并明确告知，仍保留摘要/掌握度/反馈等报告主体；
       完整对话继续走打印/PDF（支持分页，不受单张画布限制）。 */
    if (exportCanvasWouldOverflow(reportRef.value)) {
      if (transcriptExpanded.value) {
        transcriptExpanded.value = false;
        collapsedForCanvasLimit = true;
        await nextTick();
      }
      exportTranscriptOmitted.value = true;
      await nextTick();
    }
    if (zoomHost) {
      zoomHost.style.setProperty('zoom', '1');
      await nextTick();
    }
    const { default: html2canvas } = await import('html2canvas-pro');
    const canvas = await html2canvas(reportRef.value, {
      scale: EXPORT_IMAGE_SCALE,
      useCORS: true,
      // 取当前主题画布色（暗色下导出也跟随暗色）；--canvas 全局必有值，去掉了旧 hex 死兜底
      backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim(),
      logging: false,
    });
    const dataUrl = canvas.toDataURL('image/png');
    /* 空 canvas 的 toDataURL 是 data:,；绝不能继续触发下载并提示成功。 */
    if (!dataUrl || !dataUrl.startsWith('data:image/png')) {
      throw new Error('图片生成失败，请改用「打印或另存为 PDF」');
    }
    const link = document.createElement('a');
    link.download = `${getExportFilename()}.png`;
    link.href = dataUrl;
    link.click();
    toast.success(exportTranscriptOmitted.value ? '报告较长，已导出摘要图片；完整回看请用「打印或另存为 PDF」' : '图片已导出');
  } catch (err: any) {
    toast.error(err?.message || '导出图片失败');
  } finally {
    exportTranscriptOmitted.value = false;
    if (collapsedForCanvasLimit && transcriptWasExpanded) transcriptExpanded.value = true;
    else if (expandedForExport) transcriptExpanded.value = false;
    if (zoomHost) zoomHost.style.removeProperty('zoom');
    exportingImage.value = false;
  }
};

const exportPdf = async () => {
  const collapsedForExport = await expandTranscriptForExport();
  window.print();
  if (collapsedForExport) transcriptExpanded.value = false;
};

/* ── 头部 ⋮ 子菜单（ImmersiveMenu 接管开合/点外关闭/Esc） ── */

function pickHeadMenu(kind: 'image' | 'pdf' | 'back' | 'continue' | 'complete') {
  if (kind === 'image') void exportImage();
  else if (kind === 'pdf') void exportPdf();
  else if (kind === 'continue') void handleAction('continue-task');
  else if (kind === 'complete') void handleAction('complete-task');
  else goBackToPath();
}

onMounted(() => {
  document.addEventListener('visibilitychange', handleVisibilityChange);
  void fetchEvaluation();
});
onUnmounted(() => {
  componentUnmounted = true;
  stopPolling();
  stopRegenPolling();
  document.removeEventListener('visibilitychange', handleVisibilityChange);
});
</script>

<style scoped>
.evaluation-page {
  /* .v2-page 在 ≥1600 视口有 zoom（1.08–1.3），100vh 会被一起放大、凭空多出滚动 */
  min-height: calc(100vh / var(--vp-zoom, 1));
  background: var(--canvas);
  padding: 28px 0 64px;
}

.evaluation-shell {
  /* 与全站标准看板同一档（2026-11-07 全站巡检 准则1）：此前 1080 封顶，
     1280 占 84%、1536 只占 70%；1500+ 才拓到 1240，中间是空档。
     上限走全局 --vp-container（1360 基准；≥2000 抬 1480、≥2800 抬 1560），
     不在本组件重复写数字。 */
  width: min(92vw, var(--vp-container));
  margin: 0 auto;
  display: grid;
  /* minmax(0,1fr)：与下方 transcript-list 同因——auto 轨道会被宽表格的 max-content
     撑破（P0 修复的双保险层，根因注释见 .evaluation-transcript-list） */
  grid-template-columns: minmax(0, 1fr);
  gap: var(--wf-space-5);
}

/* 宽屏（≥1500px）：报告已在 1360 封顶，只把块间距松一档
   （原 1080→1240 的加宽由上面的弹性档接管）。 */
@media (min-width: 1500px) {
  .evaluation-shell {
    gap: var(--wf-space-6);
  }
}

/* 入场编排：数据就绪后各块依次上浮出现 */
@media (prefers-reduced-motion: no-preference) {
  .evaluation-head,
  .evaluation-degraded,
  .evaluation-shell :deep(.completion-card),
  .evaluation-shell :deep(.session-feedback),
  .evaluation-transcript-card {
    animation: eval-rise 0.55s cubic-bezier(0.16, 1, 0.3, 1) both;
  }
  .evaluation-degraded { animation-delay: 0.06s; }
  .evaluation-shell :deep(.completion-card) { animation-delay: 0.1s; }
  /* 对话转录：逐条上浮（动画延迟由行内 style 提供，最多 500ms） */
  .evaluation-transcript-item {
    animation: eval-rise 0.4s cubic-bezier(0.16, 1, 0.3, 1) both;
  }
  .evaluation-shell :deep(.session-feedback) { animation-delay: 0.2s; }
  .evaluation-transcript-card { animation-delay: 0.28s; }
}
@keyframes eval-rise {
  from { opacity: 0; transform: translateY(16px); }
  to { opacity: 1; transform: translateY(0); }
}

.evaluation-shell.is-exporting .evaluation-head,
.evaluation-shell.is-exporting .evaluation-degraded,
.evaluation-shell.is-exporting :deep(.completion-card),
.evaluation-shell.is-exporting :deep(.session-feedback),
.evaluation-shell.is-exporting .evaluation-transcript-card,
.evaluation-shell.is-exporting .evaluation-transcript-item {
  animation: none;
  opacity: 1;
  transform: none;
}

.evaluation-degraded {
  padding: 14px 18px;
  /* ≤1100 密度在下方媒体块覆写；1.2：平面 1px 提示，不做 4px 琥珀左条。 */
  border: 1px solid color-mix(in srgb, var(--amber) 38%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--amber) 8%, var(--surface));
  color: var(--ink);
}

/* 长报告图片版说明（只在导出瞬间显示并进入图片） */
.evaluation-export-note {
  margin: 0;
  padding: 12px 16px;
  border: 1px solid color-mix(in srgb, var(--blue) 30%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
  color: var(--ink);
  font-size: var(--mk-fs-body);
  line-height: 1.65;
}

.evaluation-degraded strong {
  display: block;
  margin-bottom: 4px;
  font-size: calc(14px * var(--mk-fs-scale));
}

.evaluation-degraded p {
  margin: 0;
  color: var(--muted);
  font-size: calc(13px * var(--mk-fs-scale));
}

/* 降级横幅重试行（2026-10-12）：按钮对齐卡内次级动作节奏，窄屏允许换行防撑爆 */
.evaluation-degraded__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 10px;
}

.evaluation-degraded__retry {
  padding: 7px 14px;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--amber-ink);
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--amber) 38%, var(--line));
  border-radius: var(--wf-radius-md);
  cursor: pointer;
  transition: background var(--wf-duration-fast) var(--wf-ease-out), transform var(--wf-duration-fast) var(--wf-ease-out);
}

.evaluation-degraded__retry:hover:not(:disabled) {
  background: color-mix(in srgb, var(--amber) 12%, transparent);
}

.evaluation-degraded__retry:active:not(:disabled) {
  transform: scale(0.98);
}

.evaluation-degraded__retry:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 2px;
}

.evaluation-degraded__retry:disabled {
  opacity: 0.6;
  cursor: default;
}

.evaluation-degraded__notice {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
}

.evaluation-head {
  /* position+z-index 建立层叠上下文：头部 ⋮ 弹层（absolute z-20）此前与后面的
     完成卡比较时被盖住，弹层首项不可点（2026-09-26 移动端 E2E 视觉走查） */
  position: relative;
  z-index: 30;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: var(--wf-space-4);
  padding: 20px 28px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
}

.evaluation-head__actions {
  display: flex;
  /* 5 颗键（导出图片 / 打印 / 继续练习 / 完成任务 / 返回）在 641–900 会换行，允许折行而不是横向溢出 */
  flex-wrap: wrap;
  gap: var(--wf-space-2);
  flex-shrink: 0;
}/* ⋮ 子菜单容器/触发器由 ImmersiveMenu 提供（≤640 才显示，见下方媒体块）；
   这里只保留菜单项样式（插槽内容编译在本组件作用域） */
.evaluation-head :deep(.imm-menu) { display: none; flex-shrink: 0; }
.evaluation-head__pop-item {
  display: block;
  width: 100%;
  text-align: left;
  padding: 9px 10px;
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--ink);
  background: none;
  border: 0;
  border-radius: var(--wf-radius-md);
  cursor: pointer;
  font-family: inherit;
  transition: background var(--wf-duration-fast) var(--wf-ease-out), color var(--wf-duration-fast) var(--wf-ease-out);
}
.evaluation-head__pop-item:hover:not(:disabled) {
  background: var(--mk-surface-2);
  color: var(--blue-deep);
}
.evaluation-head__pop-item:disabled {
  color: var(--faint);
  cursor: default;
}
.pop-enter-active,
.pop-leave-active {
  transition: opacity 140ms ease, transform 140ms ease;
}
.pop-enter-from,
.pop-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

.evaluation-head__ai-note {
  margin-top: 6px;
}

.evaluation-head h1 {
  margin: 0;
  font-size: clamp(22px, 2.8vw, 32px);
  font-weight: 700;
  color: var(--ink);
  letter-spacing: -0.02em;
}

.evaluation-loading,
.evaluation-error {
  padding: 60px 24px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
  display: grid;
  justify-items: center;
  gap: var(--wf-space-3);
  font-size: calc(15px * var(--mk-fs-scale));
  color: var(--muted);
}

.evaluation-error__actions {
  display: flex;
  gap: 10px;
}

/* 结算门禁恢复提示：会话已结束但末问未答时出现，替代「点完成任务只报错」 */
.settle-block {
  margin: 14px 0 0;
  padding: 14px 16px;
  border: 1px solid color-mix(in srgb, var(--amber) 38%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--amber) 8%, var(--surface));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.settle-block strong { display: block; font-size: calc(14px * var(--mk-fs-scale)); color: var(--ink); }
.settle-block p { margin: 4px 0 0; font-size: calc(13px * var(--mk-fs-scale)); line-height: 1.6; color: var(--muted); }
.settle-block__actions { display: flex; gap: var(--wf-space-2); flex-wrap: wrap; }

.spin {
  animation: spin 1s linear infinite;
  font-size: calc(36px * var(--mk-fs-scale));
  color: var(--accent);
}

/* 加载骨架：仿报告版式（头部 + 指标卡 + 内容卡），避免加载期白板 */
.evaluation-loading__inner { width: 100%; display: grid; gap: 14px; justify-items: stretch; }
.evaluation-loading__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.evaluation-loading__summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--wf-space-3); }
.evaluation-loading__card { display: grid; gap: var(--wf-space-2); padding: 14px 16px; border: 1px solid var(--line); border-radius: var(--wf-radius-lg); background: color-mix(in srgb, var(--surface) 70%, var(--canvas)); }
.evaluation-loading__text { display: inline-flex; align-items: center; gap: var(--wf-space-2); justify-content: center; margin: 4px 0 0; }
/* 加载 spinner（替代 el-icon Loading，统一 v2 风格） */
.evaluation-spinner {
  width: 14px; height: 14px;
  border-radius: 50%;
  border: 2px solid color-mix(in srgb, var(--blue) 20%, transparent);
  border-top-color: var(--blue);
  animation: evaluation-spin 0.8s linear infinite;
  flex: none;
}
@keyframes evaluation-spin {
  to { transform: rotate(360deg); }
}
.evaluation-loading .sk-bar,
.evaluation-loading__summary i,
.evaluation-loading__card i {
  height: 12px;
  border-radius: var(--wf-radius-sm);
  background: linear-gradient(90deg, color-mix(in srgb, var(--surface) 60%, var(--canvas)) 25%, var(--surface) 50%, color-mix(in srgb, var(--surface) 60%, var(--canvas)) 75%);
  background-size: 200% 100%;
  animation: eval-shimmer 1.4s ease infinite;
}
.evaluation-loading .sk-bar { display: block; height: 14px; }
.evaluation-loading__head .sk-bar--btn { width: 84px; height: 34px; border-radius: var(--wf-radius-md); }
.evaluation-loading__summary i { height: 64px; border-radius: var(--wf-radius-lg); }
@keyframes eval-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .evaluation-loading .sk-bar,
  .evaluation-loading__summary i,
  .evaluation-loading__card i {
    animation: none;
  }
}

@media (max-width: 640px) {
  .evaluation-loading__summary { grid-template-columns: repeat(2, 1fr); }
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

/* ---- report-mode overrides for CompletionCard ---- */
.evaluation-shell :deep(.completion-card) {
  margin-top: 0;
  padding: 28px 32px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  background-image: none;
}

.evaluation-shell :deep(.completion-header) {
  margin-bottom: 20px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}

.evaluation-shell :deep(.completion-title) {
  font-size: calc(20px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}

.evaluation-shell :deep(.completion-summary) {
  /* 3 列而不是 4 等分（2026-11-03 排版优化）：报告宽屏下 4 等分格只有 231px，
     「主题」这种整句标题被压成 3 行，而同排的「31 分钟」只占一行、其余全是空白。
     「主题」改为独占整行（组件里的 .summary-item--topic），余下三个读数三等分。 */
  grid-template-columns: repeat(3, minmax(0, 1fr));
  align-items: start;
  gap: var(--wf-space-4);
  padding: 16px 20px;
  background: color-mix(in srgb, var(--surface) 60%, var(--canvas));
  border-radius: var(--wf-radius-lg);
  margin-bottom: 20px;
}

.evaluation-shell :deep(.summary-label) {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 4px;
}

.evaluation-shell :deep(.summary-value) {
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}

.evaluation-shell :deep(.completion-section) {
  padding: 18px 20px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-lg);
  margin-bottom: 14px;
}

.evaluation-shell :deep(.section-title) {
  font-size: calc(15px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
  margin-bottom: 12px;
}

.evaluation-shell :deep(.section-content) {
  font-size: calc(14px * var(--mk-fs-scale));
  line-height: 1.8;
  color: var(--muted);
}

.evaluation-shell :deep(.section-hint) {
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--muted);
}

.evaluation-shell :deep(.metrics-grid) {
  gap: var(--wf-space-3);
}

.evaluation-shell :deep(.metrics-grid--three) {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.evaluation-shell :deep(.metric-card) {
  padding: 14px 16px;
  border-radius: var(--wf-radius-lg);
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 60%, var(--canvas));
}

.evaluation-shell :deep(.metric-label) {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--muted);
}

.evaluation-shell :deep(.metric-badge) {
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  padding: 3px 10px;
  border-radius: var(--wf-radius-pill);
}

.evaluation-shell :deep(.metric-card--good .metric-badge) {
  background: var(--wf-color-success-bg);
  color: var(--green);
}

.evaluation-shell :deep(.metric-card--normal .metric-badge) {
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  color: var(--blue-deep);
}

.evaluation-shell :deep(.metric-card--warn .metric-badge) {
  background: color-mix(in srgb, var(--wf-color-danger) 8%, transparent);
  color: var(--red);
}

.evaluation-shell :deep(.metric-value) {
  font-size: calc(26px * var(--mk-fs-scale));
  font-weight: 800;
  color: var(--ink);
  /* 标签与读数 6px 紧凑（2026-11-06）：原先 8px 且卡片被全局 text-align:center 拉成「标题居中、
     读数在左下」的错位；对齐已在 CompletionCard 里显式锁定 text-align: left */
  margin-top: 6px;
}

.evaluation-shell :deep(.knowledge-list) {
  gap: 10px;
}

.evaluation-shell :deep(.knowledge-item) {
  padding: 14px 16px;
  border-radius: var(--wf-radius-lg);
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface) 60%, var(--canvas));
}

.evaluation-shell :deep(.knowledge-name) {
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}

.evaluation-shell :deep(.knowledge-evidence) {
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--muted);
  line-height: 1.6;
}

.evaluation-shell :deep(.ordered-list) {
  font-size: calc(14px * var(--mk-fs-scale));
  line-height: 1.75;
  color: var(--muted);
}

.evaluation-shell :deep(.evaluation-line) {
  font-size: calc(14px * var(--mk-fs-scale));
  line-height: 1.75;
  color: var(--muted);
}

.evaluation-shell :deep(.advisory-section) {
  border-radius: var(--wf-radius-lg);
}

.evaluation-shell :deep(.completion-actions) {
  padding-top: 16px;
  border-top: 1px solid var(--line);
  margin-top: 8px;
  gap: 10px;
}

.evaluation-transcript-card {
  padding: 24px 28px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xl);
  background: var(--surface);
  display: grid;
  /* minmax(0,1fr)：宽表格 max-content 撑破链的中间层（P0，根因注释见 .evaluation-transcript-list） */
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
}

.evaluation-transcript-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wf-space-4);
}

.evaluation-transcript-card__kicker {
  margin: 0 0 6px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--blue-deep);
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.evaluation-transcript-card__head h2 {
  margin: 0;
  font-size: calc(22px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}

.evaluation-transcript-card__intro {
  min-width: 0;
}

.evaluation-transcript-card__sub {
  margin: 5px 0 0;
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.65;
  color: var(--muted);
}

.evaluation-transcript-card__stats {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}

.evaluation-transcript-card__stats span {
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 9px;
  border: 1px solid color-mix(in srgb, var(--blue) 16%, var(--line));
  border-radius: var(--wf-radius-pill);
  background: color-mix(in srgb, var(--blue) 5%, var(--surface));
  color: var(--blue-deep);
  font-size: var(--mk-fs-micro);
  font-weight: 600;
}

.evaluation-transcript-list {
  display: grid;
  /* minmax(0,1fr)（2026-11-05 UX 审计 P0）：缺省 auto 轨道按 max-content 取宽，讲解消息里的
     markdown 表格（width:max-content）会把整条轨道撑到 534px，连带页头/结算卡一起横向溢出
     （402 视口实测 scrollWidth=600，正文右切、导出按钮出屏）。0 下限把轨道钳回容器宽，
     表格自身的 display:block+overflow:auto 随即在容器内横向滚动而不是撑破页面。 */
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}

/* 课堂阶段锚点：只在开场/白板出现/检查点/收束四个真实节点出现，避免每条消息都加标签 */
.evaluation-transcript-stage {
  display: flex;
  align-items: center;
  gap: var(--wf-space-2);
  margin: 8px 0 -2px 42px;
  font-size: var(--mk-fs-micro);
  color: var(--muted);
}

.evaluation-transcript-stage__dot {
  width: 7px;
  height: 7px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--blue);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--blue) 10%, transparent);
}

.evaluation-transcript-stage__label {
  font-weight: 700;
  color: var(--blue-deep);
  letter-spacing: 0.03em;
}

/* 折叠开关（2026-11-06 走查）：此前是卡内一根 100% 满宽、亮蓝描边的长条按钮——比页面任何
   按钮都抢戏，而且和卡头那颗静态「N 条记录」胶囊说的是同一件事。现在合并进卡头右上角，
   做成一颗轻量小按钮（数量即入口；2026-12-16 设计契约：按钮走 8px 控件档，不再 pill）。
   选择器带卡片类是因为 v2 的按钮 reset
   （.v2-page button:where(...)，权重 0-1-1）比单类选择器更高。 */
.evaluation-transcript-card .evaluation-transcript-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  min-height: 30px;
  padding: 0 12px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  color: var(--ink);
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color var(--wf-duration-fast) var(--wf-ease-out), color var(--wf-duration-fast) var(--wf-ease-out), transform var(--wf-duration-fast) var(--wf-ease-out);
}

.evaluation-transcript-card .evaluation-transcript-toggle:not(:disabled):hover {
  border-color: color-mix(in srgb, var(--blue) 35%, transparent);
  color: var(--blue-deep);
}

.evaluation-transcript-card .evaluation-transcript-toggle:not(:disabled):active {
  transform: scale(0.98);
}

.evaluation-transcript-card .evaluation-transcript-toggle:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 2px;
}

.evaluation-transcript-toggle__caret {
  width: 0;
  height: 0;
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
  border-top: 5px solid currentColor;
  transition: transform 180ms ease;
}

.evaluation-transcript-toggle__caret.is-open {
  transform: rotate(180deg);
}

/* 导出图片时隐藏开关：报告成品里不该出现交互控件（打印同理，见 @media print） */
.evaluation-shell.is-exporting .evaluation-transcript-toggle {
  display: none;
}

/* 课堂回看的消息行（2026-11-24）：从「整块卡片列表」改成双人对话结构——
   头像在气泡外、教师靠左、学生靠右；气泡本身才承载底色与描边。这样长讲解仍是
   通栏宽度，学生短答也不会被拉成一整张卡。 */
.evaluation-transcript-item {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: none;
}

.evaluation-transcript-item--assistant {
  justify-self: start;
}

.evaluation-transcript-item--user {
  justify-self: end;
  flex-direction: row-reverse;
  max-width: min(100%, 720px);
}

/* 伴学单独发言（peer 标记行）：气泡换成蓝底，头像也标“伴”，回看时能认出这是伴学说的 */
.evaluation-transcript-item--peer .evaluation-transcript-item__main {
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
  border-color: color-mix(in srgb, var(--blue) 20%, var(--line));
}

.evaluation-transcript-avatar {
  flex: 0 0 auto;
  width: 32px;
  height: 32px;
  margin-top: 17px;
  border-radius: var(--wf-radius-md);
  display: grid;
  place-items: center;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 800;
  line-height: 1;
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 9%, var(--surface));
  border: 1px solid color-mix(in srgb, var(--blue) 16%, var(--line));
}

.evaluation-transcript-avatar--user {
  color: var(--blue-deep);
  background: color-mix(in srgb, var(--blue) 12%, var(--surface));
  border-color: color-mix(in srgb, var(--blue) 22%, var(--line));
}

.evaluation-transcript-avatar--peer {
  background: color-mix(in srgb, var(--blue) 7%, var(--surface));
}

.evaluation-transcript-avatar--checkpoint {
  color: var(--green);
  background: color-mix(in srgb, var(--green) 10%, var(--surface));
  border-color: color-mix(in srgb, var(--green) 20%, var(--line));
}

.evaluation-transcript-item__main {
  display: grid;
  gap: 10px;
  flex: 1;
  min-width: 0;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-xs) var(--wf-radius-xl) var(--wf-radius-xl) var(--wf-radius-xl);
  background: color-mix(in srgb, var(--surface) 60%, var(--canvas));
}

.evaluation-transcript-item--user .evaluation-transcript-item__main {
  border-radius: var(--wf-radius-xl) var(--wf-radius-xs) var(--wf-radius-xl) var(--wf-radius-xl);
  border-color: color-mix(in srgb, var(--blue) 22%, transparent);
  background: color-mix(in srgb, var(--blue) 7%, var(--surface));
}

.evaluation-transcript-item--checkpoint .evaluation-transcript-item__main {
  border-radius: var(--wf-radius-xl);
  border-color: color-mix(in srgb, var(--green) 22%, var(--line));
}

/* 伴学在老师回合里的插话：挂在老师主文下方，不另起一条对话计数 */
/* 1.2：伴学插话保留蓝色淡底 + 1px 边区分来源，不做 3px 左竖条装饰。 */
.evaluation-transcript-peer {
  margin-top: 2px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--blue) 18%, var(--line));
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--blue) 6%, var(--surface));
}

.evaluation-transcript-peer__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--blue-ink);
}

.evaluation-transcript-peer__body {
  font-size: calc(13px * var(--mk-fs-scale));
  line-height: 1.7;
  color: var(--ink);
}

.evaluation-transcript-peer__body :deep(.markdown-renderer),
.evaluation-transcript-peer__body :deep(.markdown-renderer > p) {
  margin: 0;
  font-size: inherit;
  line-height: inherit;
  color: inherit;
}

.evaluation-transcript-item__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wf-space-3);
  min-width: 0; /* article 单轨 grid：子项 min-width:auto 会让表格 max-content 顶破轨道（走查 2026-11-05） */
}

.evaluation-transcript-item__meta strong {
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  color: var(--ink);
}

.evaluation-transcript-item__meta span {
  font-size: calc(12px * var(--mk-fs-scale));
  color: var(--muted);
}

.evaluation-transcript-item__body {
  font-size: calc(14px * var(--mk-fs-scale));
  line-height: 1.8;
  color: var(--muted);
  min-width: 0; /* article 单轨 grid：子项 min-width:auto 会让表格 max-content 顶破轨道（走查 2026-11-05） */
}

/* 白板更新提示：图和正文同列，先给一个小标签再落图，和座舱/课堂页同一读法 */
.evaluation-transcript-item__body :deep(strong),
.evaluation-transcript-item__body :deep(b) {
  font-weight: 600;
  color: var(--mk-ink);
  background: color-mix(in srgb, var(--blue, #3b82f6) 10%, transparent);
  padding: 0 4px;
  border-radius: 4px;
}
[data-theme='dark'] .evaluation-transcript-item__body :deep(strong),
[data-theme='dark'] .evaluation-transcript-item__body :deep(b) {
  color: #f8fafc;
  background: rgba(96, 165, 250, 0.16);
}
.evaluation-transcript-item__body :deep(blockquote) {
  margin: 10px 0;
  padding: 6px 12px;
  border-left: 2.5px solid color-mix(in srgb, var(--blue, #3b82f6) 55%, var(--line));
  background: color-mix(in srgb, var(--line) 24%, transparent);
  border-radius: 0 6px 6px 0;
}
.evaluation-transcript-item__body :deep(ul),
.evaluation-transcript-item__body :deep(ol) {
  margin: 10px 0;
  padding-left: 20px;
}
.evaluation-transcript-item__body :deep(li) {
  margin: 0 0 6px;
}
.evaluation-transcript-board-label {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 2px 0 0;
  font-size: var(--mk-fs-micro);
  color: var(--muted);
}

.evaluation-transcript-board-label span:first-child {
  font-weight: 700;
  color: var(--blue-deep);
}

.evaluation-transcript-board-label span:last-child {
  color: var(--faint);
}

/* 旧版白板只留作审计快照：默认不重画错误画面，明确告知已被后续版本替代 */
.evaluation-transcript-superseded {
  margin: 4px 0 8px;
  padding: 7px 10px;
  border: 1px dashed color-mix(in srgb, var(--amber) 45%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, var(--amber) 8%, transparent);
  font-size: var(--mk-fs-micro);
  line-height: 1.5;
  color: var(--muted);
}

/* 小测回放卡（只读）：高亮学生所选 + 通过/未通过判定；正确答案服务端不下发，不展示 */
.evaluation-transcript-checkpoint {
  display: grid;
  gap: 10px;
}

.evaluation-transcript-checkpoint__q {
  margin: 0;
  font-size: calc(14px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--ink);
}

.evaluation-transcript-checkpoint__options {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}

.evaluation-transcript-checkpoint__opt {
  display: flex;
  align-items: baseline;
  gap: var(--wf-space-2);
  padding: 8px 10px;
  border: 1px solid color-mix(in srgb, var(--line) 70%, transparent);
  border-radius: var(--wf-radius-md);
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--muted);
}

.evaluation-transcript-checkpoint__opt.is-picked {
  border-color: color-mix(in srgb, var(--blue) 45%, transparent);
  background: color-mix(in srgb, var(--blue) 8%, transparent);
  color: var(--ink);
}

.evaluation-transcript-checkpoint__opt-id {
  flex: none;
  font-weight: 700;
  font-size: calc(12px * var(--mk-fs-scale));
}

.evaluation-transcript-checkpoint__verdict {
  margin: 0;
  font-size: calc(12px * var(--mk-fs-scale));
  font-weight: 700;
}

.evaluation-transcript-checkpoint__verdict.is-pass { color: var(--green); }
.evaluation-transcript-checkpoint__verdict.is-fail { color: var(--red); }

.evaluation-transcript-empty {
  padding: 20px;
  border-radius: var(--wf-radius-lg);
  background: color-mix(in srgb, var(--surface) 60%, var(--canvas));
  color: var(--muted);
  font-size: calc(14px * var(--mk-fs-scale));
  text-align: center;
}

/* ---- responsive ---- */
@media (max-width: 1100px) {
  .evaluation-shell {
    width: calc(100% - 48px);
  }
}

@media (max-width: 1100px) {
  .evaluation-shell {
    width: calc(100% - 28px);
  }

  .evaluation-head {
    flex-direction: column;
    align-items: flex-start;
  }

  .evaluation-transcript-card {
    padding: 22px 20px;
  }

  .evaluation-transcript-card__head {
    flex-direction: column;
    align-items: flex-start;
  }

  /* 移动端头部瘦身：390 下原本 213px（标题 59 + 动作 96 + 内边距 40），压到约 150px。
     动作按钮是一方 .btn-ghost/.btn-primary（旧 :deep(.el-button) 覆写已随 EP 移除一并删掉，
     它本来就不匹配任何元素——按钮此前一直是 41px 高、字号 14px 的自适应换行版）。 */
  .evaluation-page {
    padding: 14px 0 40px;
  }

  .evaluation-head {
    padding: 12px 16px;
    gap: 10px;
    border-radius: var(--wf-radius-xl);
  }

  .evaluation-head h1 {
    font-size: calc(19px * var(--mk-fs-scale));
    line-height: 1.25;
  }

  .evaluation-head__ai-note {
    margin-top: 3px;
  }

  .evaluation-shell :deep(.completion-summary) {
    grid-template-columns: repeat(2, 1fr);
  }

  .evaluation-shell :deep(.metrics-grid) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .evaluation-shell :deep(.metrics-grid--three) {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 1100px) {
  /* 降级横幅密度：18px 横向内边距在 375 下占掉 36px，收到与卡片一致的 14 */
  .evaluation-degraded { padding: 10px 14px; }
}

@media (max-width: 640px) {
  /* 头部动作收进 ⋮ 子菜单：390 下三枚按钮换行堆叠，把头部撑到 154px 且主次不清；
     桌面（>640）仍是并排按钮，行为不变（2026-09-25 用户反馈） */
  .evaluation-head__actions {
    display: none;
  }

  .evaluation-head :deep(.imm-menu) {
    display: inline-flex;
  }

  /* ⋮ 拉回标题行：≤1100 块把头部改成纵向堆叠，窄屏改回一行（标题 + ⋮）更紧凑 */
  .evaluation-head {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
  }

  .evaluation-transcript-item {
    max-width: 100%;
    padding: 0;
  }

  .evaluation-transcript-item__main {
    padding: 12px 14px;
  }

  .evaluation-transcript-item__meta {
    flex-direction: column;
    align-items: flex-start;
  }

  .evaluation-shell :deep(.completion-summary) {
    grid-template-columns: 1fr;
  }
}

@media print {
  .evaluation-page {
    background: var(--surface);
    padding: 0;
    min-height: auto;
  }

  .evaluation-shell {
    width: 100%;
    max-width: 100%;
  }

  .evaluation-head__actions {
    display: none;
  }

  .evaluation-head :deep(.imm-menu) {
    display: none;
  }

  .evaluation-ctabar {
    display: none !important;
  }

  .evaluation-head {
    border: none;
    box-shadow: none;
    padding: 0 0 16px;
  }

  .evaluation-head,
  .evaluation-degraded,
  .evaluation-shell :deep(.completion-card),
  .evaluation-shell :deep(.session-feedback),
  .evaluation-transcript-card,
  .evaluation-transcript-item {
    animation: none !important;
    opacity: 1 !important;
    transform: none !important;
  }

  .evaluation-loading,
  .evaluation-error {
    display: none;
  }

  .evaluation-transcript-card .evaluation-transcript-toggle {
    display: none;
  }
}
</style>

<style scoped>
/* 移动端信息密度：390 下整页 7293px（≈8.6 屏）。报告页在手机上主要是"扫"而不是"读"，
   所以压的是留白、行高和"一行一个字段"的排布，正文不再低于 12.5px、可点区域不再低于 32px。

   放在文件末尾是必需的：≤900 / ≤640 两个媒体块在文件中间，同权重下后出现者胜，
   密度规则写在那两个块里会被它们自己的 padding/字号覆写吃掉（学习页/详情页已踩过两次）。 */
@media (max-width: 1100px) {
  .evaluation-shell {
    gap: 14px;
  }

  /* ---- 报告卡 ---- */
  .evaluation-shell :deep(.completion-card) {
    padding: 14px 12px;
  }

  .evaluation-shell :deep(.completion-header) {
    margin-bottom: 12px;
    padding-bottom: 10px;
  }

  .evaluation-shell :deep(.completion-title) {
    font-size: calc(17px * var(--mk-fs-scale));
  }

  .evaluation-shell :deep(.completion-header .completion-icon--header) {
    width: 20px;
    height: 20px;
    font-size: calc(20px * var(--mk-fs-scale));
  }

  /* 概要：桌面是 4 列卡片，窄屏堆成 4 行时每行只有"标签一行 + 值一行"（266px）。
     改成标签/值同行的清单，标签定宽 58px 对齐成两栏 → 4 行 ≈128px */
  .evaluation-shell :deep(.completion-summary) {
    grid-template-columns: minmax(0, 1fr);
    gap: 7px;
    padding: 11px 12px;
    margin-bottom: 12px;
  }

  .evaluation-shell :deep(.summary-item) {
    flex-direction: row;
    align-items: baseline;
    gap: 10px;
  }

  .evaluation-shell :deep(.summary-label) {
    flex: 0 0 58px;
    margin-bottom: 0;
  }

  .evaluation-shell :deep(.summary-value) {
    flex: 1 1 auto;
    min-width: 0;
    font-size: calc(14px * var(--mk-fs-scale));
  }

  .evaluation-shell :deep(.completion-section) {
    padding: 12px 14px;
    margin-bottom: 10px;
  }

  .evaluation-shell :deep(.section-title) {
    margin-bottom: 8px;
    font-size: calc(14px * var(--mk-fs-scale));
  }

  .evaluation-shell :deep(.section-content) {
    font-size: calc(13px * var(--mk-fs-scale));
    line-height: 1.65;
  }

  .evaluation-shell :deep(.section-hint),
  .evaluation-shell :deep(.section-attribution) {
    font-size: calc(12.5px * var(--mk-fs-scale));
    line-height: 1.55;
  }

  /* 指标卡（2026-11-06 屏效比）：本节表现 3 项 = 一行 3 列，长期状态 4 项 = 2×2。
     此前这里把两者都堆成 1 列「标签/值/说明三行」的紧凑行——7 个指标 7 行，实测 ~850px，
     光看数字就要滑近两个手机屏。说明已收进卡片右上角 ⓘ，框内不再留常驻长句。 */
  .evaluation-shell :deep(.metrics-grid) {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--wf-space-2);
  }

  .evaluation-shell :deep(.metrics-grid--three) {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }

  .evaluation-shell :deep(.metric-card) {
    padding: 8px 8px 7px;
  }

  .evaluation-shell :deep(.metric-value) {
    margin-top: 2px;
    font-size: calc(18px * var(--mk-fs-scale));
    line-height: 1.15;
    gap: var(--wf-space-1);
  }

  .evaluation-shell :deep(.metric-label) {
    padding-right: 14px;
  }

  .evaluation-shell :deep(.metric-badge) {
    padding: 1px 5px;
  }

  .evaluation-shell :deep(.knowledge-list) {
    gap: var(--wf-space-2);
  }

  .evaluation-shell :deep(.knowledge-item) {
    padding: 8px 10px;
  }

  .evaluation-shell :deep(.knowledge-evidence) {
    margin-top: 4px;
    font-size: calc(12px * var(--mk-fs-scale));
    line-height: 1.45;
  }

  .evaluation-shell :deep(.ordered-list),
  .evaluation-shell :deep(.evaluation-line) {
    font-size: calc(12.5px * var(--mk-fs-scale));
    line-height: 1.55;
  }

  .evaluation-shell :deep(.ordered-list li) {
    margin-bottom: 4px;
  }

  /* 建议确认：三个决策按钮由"竖排三行"改两列网格 + 主按钮整行（省一行 ≈42px），
     高度仍是 34px 的触达尺寸 */
  .evaluation-shell :deep(.advisory-options) {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--wf-space-2);
    margin-top: 8px;
  }

  .evaluation-shell :deep(.advisory-options .completion-btn) {
    width: 100%;
    margin-left: 0;
  }

  .evaluation-shell :deep(.advisory-options .completion-btn--primary) {
    grid-column: 1 / -1;
  }

  /* 去掉复读的「查看调整建议」后只剩两颗：主按钮若仍整行，旁边会空出半格。
     两钮并排各占一列，既对齐又不多占一行。 */
  .evaluation-shell :deep(.advisory-options--pair .completion-btn--primary) {
    grid-column: auto;
  }

  .evaluation-shell :deep(.completion-actions) {
    gap: var(--wf-space-2);
  }

  /* ---- 当堂对话：长文正文 14px/1.8 是这一块的主要开销，行高压到 1.65 ---- */
  .evaluation-transcript-card {
    padding: 14px 12px;
    gap: var(--wf-space-3);
  }

  .evaluation-transcript-card__kicker {
    margin-bottom: 2px;
  }

  .evaluation-transcript-card__head h2 {
    font-size: calc(18px * var(--mk-fs-scale));
  }

  .evaluation-transcript-list {
    gap: 10px;
  }

  .evaluation-transcript-item {
    max-width: 100%;
    padding: 0;
    gap: var(--wf-space-2);
  }

  .evaluation-transcript-item__main {
    padding: 10px 12px;
    border-radius: var(--wf-radius-lg);
  }

  .evaluation-transcript-avatar {
    width: 28px;
    height: 28px;
    margin-top: 15px;
    font-size: var(--mk-fs-micro);
  }

  /* 说话人 + 时间在 390/320 下都放得下一行（≤640 的竖排是白占一行 × 每条消息） */
  .evaluation-transcript-item__meta {
    flex-direction: row;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--wf-space-2);
  }

  .evaluation-transcript-item__meta strong {
    font-size: calc(12.5px * var(--mk-fs-scale));
  }

  .evaluation-transcript-item__body {
    font-size: calc(13.5px * var(--mk-fs-scale));
    line-height: 1.65;
  }

  /* 正文实际字号由 MarkdownRenderer 自带样式决定（16px/1.8，外层 13.5px 被它盖住），
     长讲解按 12.5px/1.6 排：一屏多读 4–5 行，且不触碰 12.5px 的下限 */
  .evaluation-transcript-card .evaluation-transcript-item__body :deep(.markdown-renderer) {
    font-size: calc(12.5px * var(--mk-fs-scale));
    line-height: 1.6;
  }

  .evaluation-transcript-item__meta strong {
    font-size: calc(12px * var(--mk-fs-scale));
  }

  .evaluation-transcript-item__meta span {
    font-size: calc(12px * var(--mk-fs-scale));
  }

  .evaluation-transcript-card .evaluation-transcript-toggle {
    min-height: 44px;
    font-size: calc(12px * var(--mk-fs-scale));
  }

  /* 卡片头改回一行（标题左、条数右）：≤900 的竖排白占 26px，390/320 都放得下 */
  .evaluation-transcript-card__head {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }

  /* 加载/错误/空态：桌面 60px 上下留白（本层此前没覆盖到），移动端收到 32（基线 ≤32）；
     .spin 36→28 与 .evaluation-transcript-empty 20→14 同理。 */
  .evaluation-loading,
  .evaluation-error {
    padding: 32px 16px;
  }
  .spin { font-size: calc(28px * var(--mk-fs-scale)); }
  .evaluation-transcript-empty { padding: 14px; }
}

/* ---------- 移动端吸底动作条（≤640，批7 2026-09-25） ----------
   完成任务/继续练习原本在完成卡末尾，滚到反馈/对话区（约 2 屏后）无法直接决策。
   固定右下、避开 iOS 底部横条（safe-area）；桌面不渲染该条（display:none 基线）。 */
.evaluation-ctabar { display: none; }

@media (max-width: 640px) {
  /* 吸底动作条高约 56px + bottom 10px + safe-area → 页面尾部预留 */
  .evaluation-page { padding-bottom: calc(76px + env(safe-area-inset-bottom, 0px)); }
  .evaluation-ctabar {
    position: fixed;
    left: 10px;
    right: 10px;
    bottom: calc(10px + env(safe-area-inset-bottom, 0px));
    z-index: 30;
    /* 两钮（已结算）或三钮（未结算）都要成立：flex 等分比固定三列稳，
       未结算时「完成任务」靠 flex-grow 占更宽，已结算时两钮各半。
       （原 grid 三列在只有两颗键时把第二颗塞进 auto 列、第三列空着，已删） */
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px;
    /* 「友好而平」：吸底浮条原先是 94% 半透明 + backdrop-filter: blur(10px) 的磨砂玻璃。
       玻璃在滚动的长报告上会拖出残影；改为实底 --wf-bg-elevated，
       靠 overlay 档中性投影 + 1px 描边表达「浮在正文之上」，不再依赖模糊。 */
    background: var(--wf-bg-elevated);
    border: 1px solid var(--line);
    border-radius: var(--wf-radius-xl);
    box-shadow: var(--wf-shadow-overlay);
  }
}

/* 按钮档位（2026-11-06 走查）：原来三颗全是 surface 底 + muted 字，一眼看过去像三颗禁用键，
   手机上尤其分不清该点哪个。现在统一 44 高 / 8px 圆角 / 10px 间距，主操作实心品牌蓝。 */
.evaluation-ctabar__btn {
  flex: 1 1 0;
  min-height: 44px;
  height: 44px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--line);
  border-radius: var(--wf-radius-md);
  background: var(--surface);
  color: var(--ink);
  font-size: calc(13px * var(--mk-fs-scale));
  font-weight: 700;
  font-family: inherit;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--wf-duration-fast) var(--wf-ease-out), border-color var(--wf-duration-fast) var(--wf-ease-out), color var(--wf-duration-fast) var(--wf-ease-out), transform var(--wf-duration-fast) var(--wf-ease-out);
}
.evaluation-ctabar__btn:not(:disabled):hover {
  border-color: color-mix(in srgb, var(--blue) 40%, transparent);
  color: var(--blue-deep);
}
.evaluation-ctabar__btn:not(:disabled):active { transform: scale(0.98); }
.evaluation-ctabar__btn:focus-visible { outline: 2px solid var(--blue); outline-offset: 2px; }
.evaluation-ctabar__btn:disabled { opacity: 0.55; cursor: default; }
.evaluation-ctabar__btn--link { flex: 0 0 auto; border-color: transparent; background: none; color: var(--muted); }
.evaluation-ctabar__btn--link:not(:disabled):hover { border-color: transparent; color: var(--ink); }
.evaluation-ctabar__btn--primary {
  flex: 1.15 1 0;
  border-color: transparent;
  /* 主按钮实心化：去掉 linear-gradient 与配套的蓝色发光投影，
     层级由浮条自身的 overlay 投影承担，按钮不再自己发光。 */
  background: var(--blue);
  color: var(--text-on-primary);
}
.evaluation-ctabar__btn--primary:not(:disabled):hover {
  border-color: transparent;
  background: var(--blue-deep);
  color: var(--text-on-primary);
}
.evaluation-mistakes-card {
  margin: 16px 0;
  padding: 18px 20px;
  border-radius: var(--wf-radius-xl, 16px);
  border: 1px solid color-mix(in srgb, var(--amber, #d97706) 35%, var(--line));
  background: var(--surface);
}
.evaluation-mistakes-card__head h2 {
  margin: 0 0 12px;
  font-size: calc(17px * var(--mk-fs-scale));
  color: var(--ink);
}
.evaluation-mistakes-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 10px;
}
.evaluation-mistakes-item {
  padding: 10px 12px;
  border-radius: var(--wf-radius-lg);
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--amber, #d97706) 4%, var(--surface));
}
.evaluation-mistakes-item__q { margin: 0 0 4px; font-size: calc(13.5px * var(--mk-fs-scale)); font-weight: 600; color: var(--ink); }
.evaluation-mistakes-item__a { margin: 0 0 6px; font-size: calc(12.5px * var(--mk-fs-scale)); color: var(--red, #dc2626); }
/* 推断来源标注（2026-12-08 外部走查 P0-2）：比正文弱一档、不与作答同色，
   让读者一眼分清「这是学员的原话」与「这是从对话里推的」。 */
.evaluation-mistakes-item__inferred { color: var(--muted, #6b7280); font-size: calc(11.5px * var(--mk-fs-scale)); }
.evaluation-mistakes-item__jump {
  border: none;
  background: transparent;
  padding: 0;
  color: var(--blue-deep);
  font: inherit;
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
  cursor: pointer;
}
.evaluation-review-plan {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.evaluation-review-plan__title {
  margin: 0 0 8px;
  font-size: calc(12.5px * var(--mk-fs-scale));
  font-weight: 600;
  color: var(--muted);
}
.evaluation-review-plan__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 6px;
}
.evaluation-review-plan__list li {
  display: flex;
  justify-content: space-between;
  gap: var(--wf-space-3);
  font-size: calc(13px * var(--mk-fs-scale));
  color: var(--ink);
}
.evaluation-review-plan__date {
  color: var(--blue-deep);
  font-size: calc(12.5px * var(--mk-fs-scale));
}
</style>
