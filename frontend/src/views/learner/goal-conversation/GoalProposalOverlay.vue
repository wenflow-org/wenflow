<!--
  目标规划方案确认浮层。

  2026-12-14 从 V2GoalConversation.vue 模板分区抽出：预览 / 提交中 / 生成中 /
  完成四态共用同一个 Modal 壳（确认生成全程不卸载，避免闪窗）；焦点管理与
  吸顶横幅让位也随浮层一起搬进来。
-->
<template>
  <div
    v-if="showProposal"
    ref="overlayRef"
    class="overlay"
    role="dialog"
    aria-modal="true"
    aria-label="方案确认"
    tabindex="-1"
    @click.self="onOverlayBackdrop"
  >
    <!-- 预览：对齐原型 dialog 三段 —— head（eyebrow + 标题 + 关闭 ×）/
         body（rows + 大纲 + 提示）/ 贴底 foot（ghost「再补充」+ primary「确认」）。
         readOnlyReview：generating/done 期的只读回看（方案已消费，foot 只给「返回」） -->
    <!-- 2026-12-05：确认面板抽成 GoalProposalPanel（C 端 / 管理台共用），
         结构、字段映射与后台右栏同源，避免两端各维护一套。 -->
    <GoalProposalPanel
      v-if="reviewVisible && reviewProposal"
      class="proposal--confirm"
      :proposal="reviewProposal"
      :readonly-review="readOnlyReview"
      :confirming="confirming"
      :error="confirmError ? (confirmErrorText || '确认失败，请重试。') : ''"
      :material-count="materialCount"
      @close="dismissProposalX"
      @confirm="doConfirm"
      @supplement="supplementViaChat"
      @retry="doConfirm"
    />

    <!-- 生成中 -->
    <div v-else-if="phase === 'generating'" class="proposal proposal--center">
      <span class="spinner"></span>
      <h2 class="proposal__title">正在生成你的路径…</h2>
      <!-- 等待态只讲两件事：还要多久、完成后去哪看。「可以离开」由下方的
           proposal__note 单独承担，同一屏不再说两遍（2026-10-29 全站副文审计） -->
      <p class="proposal__generating-note">{{ genWaitText }}</p>
      <div class="skeleton"><i style="width: 82%"></i><i style="width: 64%"></i><i style="width: 74%"></i></div>
      <div class="proposal__note">可以离开本页，完成后会出现在路径列表。</div>
      <!-- 2026-12-20 P2：停止等待只结束本页等待，不是后端取消（C 端无取消生成接口）——不谎称已取消。 -->
      <div class="proposal__note">「停止等待」只结束本页等待，后台生成可能仍在继续，稍后可在学习路径查看。</div>
      <!-- 回看方案（2026-11-05 UX 审计）：确认后提案浮层即被生成面板取代，原两个重开入口
           都以 stage=proposing 为门槛——生成期再无入口可复查刚确认过的方案。这里给只读回看。 -->
      <button v-if="proposalSnapshot" type="button" class="proposal__stop" @click="openReadOnlyReview">回看已确认的方案</button>
      <button type="button" class="proposal__stop" @click="live.stop()">
        <svg viewBox="0 0 24 24" width="12" height="12"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>
        停止等待
      </button>
    </div>

    <!-- 生成结束（两态）：正常 = 路径已创建；分诊硬阻断 = 不生成路径，给阻断说明与补充重判退路
         （2026-11-05 UX 审计 P0：此前硬阻断信封也弹「路径已创建 · 生成中」假成功）
         合并取舍：采用 develop 的「同一张 done 卡片内分两态」结构（本分支此前是在卡片外另开
         一个 v-else-if 面板，两处并行会同时渲染出两张卡）。本分支的 #213 资产不丢——
         服务端落库的拒绝原文仍在阻断态里展示，见下方 hardBlocked 分支。 -->
    <div v-else-if="phase === 'done'" class="proposal proposal--center">
      <button
        type="button"
        class="proposal__x proposal__x--corner"
        aria-label="关闭"
        :title="CLOSE_ESC_HINT"
        @click="proposalDismissed = true"
      >×</button>
      <!-- 阻断态判据：优先服务端结构化 hardBlocked；老信封没有该字段时，
           回落到本分支 #213 的拒绝原文（completionNote 非空即硬阻断），两条都成立才判定态。 -->
      <template v-if="live.hardBlocked || live.completionNote">
        <!-- 阻断态：中性图标 + 事实标题，动作只有「留在本页」（补充说明在对话输入框发送，服务端会重判） -->
        <span class="done-ring done-ring--blocked" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M12 2 1 21h22L12 2zm1 14h-2v2h2v-2zm0-8h-2v5h2V8z"/></svg>
        </span>
        <h2 class="proposal__title">这一目标暂不会生成学习路径</h2>
        <!-- 有服务端落库的拒绝原文就直接展示（用户要知道「为什么」）；没有才回落到通用说明。 -->
        <p class="proposal__generating-note">{{ live.completionNote || '情况有变化，可在对话里补充说明。' }}</p>
        <div class="proposal__actions proposal__actions--center">
          <button type="button" class="btn-primary btn-primary--lg" @click="proposalDismissed = true; proposalReviewRequested = false">回到对话</button>
        </div>
      </template>
      <!-- 无路径终局（answer-only / no_path）：既不是硬阻断，也绝不是「路径已创建」。
           服务端已显式落 terminalKind；这里给「继续补充目标」的出口，输入框保持可用，
           下一次发送会把会话重新打开（后端 continueConversation 的 reopen 分支）。 -->
      <template v-else-if="live.reopenableTerminal">
        <span class="done-ring" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z"/></svg>
        </span>
        <h2 class="proposal__title">本次对话已结束</h2>
        <p class="proposal__generating-note">这次没有生成学习路径。想补充目标、换个方向或继续追问，直接在对话里发送即可。</p>
        <div class="proposal__actions proposal__actions--center">
          <button type="button" class="btn-primary btn-primary--lg" @click="continueSupplementalGoal">继续补充目标</button>
        </div>
      </template>
      <template v-else>
      <span class="done-ring">
        <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
      </span>
      <!-- 2026-10-10 走查 W7：此处原写「路径已生成」，与「我的路径」页紧接的
           「主结构生成中，一般 1-2 分钟内完成…」并置矛盾（实为主结构已创建、生成刚启动）。
           改为与事实一致的「已创建 + 正在生成」两段式。 -->
      <h2 class="proposal__title">路径已创建</h2>
      <!-- 只保留「还在生成」这一条会改变预期的事实；去哪看进度由正下方的
           「查看我的路径」按钮表达，不再在句子指一次路（2026-10-29 全站副文审计）。
           P22 缺陷3：句子跟随 generation-status 真实状态——生成完成后不再说
           「还在生成中」，换成完成/失败的事实（见 doneGenNote）。 -->
      <p class="proposal__generating-note">{{ doneGenNote }}</p>
      <!-- 完成态动作行（2026-11-06 走查 图1）：只留两颗等高并排钮——留在本页(35%) +
           查看我的路径(65%)，同为 40px 高 / 8px 圆角。此前主钮走 --lg 档（≈52px）、
           次钮是 32px 基座，并排却一高一矮；宽比表达主次，不再靠高度差。
           「回看已确认的方案」整颗删除：用户 1 秒前刚在预览弹窗点过「确认，生成我的路径」，
           不需要在同一个动作后立刻回看一遍刚确认过的东西。 -->
      <div class="proposal__final">
        <button type="button" class="btn-ghost" @click="cancelAutoEnter(); proposalDismissed = true; proposalReviewRequested = false">留在本页</button>
        <button type="button" class="btn-primary" @click="cancelAutoEnter(); goPaths()">查看我的路径</button>
      </div>
      <!-- 2026-12-23 用户走查：路径就绪后自动进路径页（倒计时可取消），
           不再让学员自己找入口。 -->
      <p v-if="autoEnterCountdown > 0" class="proposal__auto-note" role="status">
        {{ autoEnterCountdown }} 秒后自动进入你的学习路径（点「留在本页」可取消）
      </p>
      <!-- 返回方案：只在方案还在（stage=proposing）时给，退到预览卡；无路可回时不给。
           降为底部次级动作（原来挤在动作行里会打破 35/65 两栏版式） -->
      <button v-if="live.stage === 'proposing' && live.proposal" type="button" class="proposal__stop" @click="phase = 'preview'; proposalReviewRequested = false">返回方案</button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import GoalProposalPanel from '@/components/goal/GoalProposalPanel.vue';
import type { GoalProposal } from '@/components/goal/goalProposal';
import { resolveVisualScale } from '@/utils/zoom';
import type { useGoalLive } from '@/views/learner/useGoalLive';
import { CLOSE_ESC_HINT } from './goalConversationConstants';

type GoalPhase = 'preview' | 'generating' | 'done';

const phase = defineModel<GoalPhase>('phase', { required: true });
const proposalDismissed = defineModel<boolean>('proposalDismissed', { required: true });
const proposalReviewRequested = defineModel<boolean>('proposalReviewRequested', { required: true });

const props = defineProps<{
  showProposal: boolean;
  live: ReturnType<typeof useGoalLive>;
  reviewVisible: boolean;
  reviewProposal: GoalProposal | null;
  readOnlyReview: boolean;
  confirming: boolean;
  confirmError: boolean;
  /** 确认失败的具体原因（服务端 409 原文 / 超时等）；空则用通用文案。 */
  confirmErrorText: string;
  materialCount: number;
  proposalSnapshot: GoalProposal | null;
  genWaitText: string;
  doneGenNote: string;
  /** 自动进入路径的剩余秒数（0 = 不自动跳） */
  autoEnterCountdown: number;
  cancelAutoEnter: () => void;
  onOverlayBackdrop: () => void;
  dismissProposalX: () => void;
  doConfirm: () => void;
  supplementViaChat: () => void;
  openReadOnlyReview: () => void;
  continueSupplementalGoal: () => void;
  goPaths: () => void;
}>();

const overlayRef = ref<HTMLElement | null>(null);
let preOverlayFocus: HTMLElement | null = null;
/** 方案浮层让位吸顶公告横幅（2026-11-05 UX 审计，沿用 V2NotifCenter.syncPanelTop 同款量法）：
    横幅底边 + 顶栏高写入 --gc-overlay-top；无横幅清掉、CSS 回落 0。 */
function syncOverlayTop() {
  const banner = document.querySelector('.anb');
  const navH = Math.round(document.querySelector('.v2nav-bar')?.getBoundingClientRect().height ?? 0);
  /* 横幅在 .v2-page 之外（视觉 px），浮层在 .v2-page 之内（top 会被 zoom 再放大）：
     先把「横幅底边 + 顶栏视觉高」折回浮层所在坐标系的逻辑 px，再写变量。 */
  const page = document.querySelector('.v2-page') as HTMLElement | null;
  const pageZoom = (page && resolveVisualScale(page)) || 1;
  const top = banner ? Math.round((banner.getBoundingClientRect().bottom + (navH || 64)) / pageZoom) : 0;
  if (top > 0) document.documentElement.style.setProperty('--gc-overlay-top', `${top}px`);
  else document.documentElement.style.removeProperty('--gc-overlay-top');
}
watch(() => props.showProposal, (open) => {
  if (open) {
    // 打开时机量测最准：横幅可能随公告轮换/dismiss 出现或消失
    syncOverlayTop();
    preOverlayFocus = document.activeElement as HTMLElement | null;
    void nextTick(() => overlayRef.value?.focus());
  } else {
    preOverlayFocus?.focus();
    preOverlayFocus = null;
  }
});
onMounted(() => {
  window.addEventListener('resize', syncOverlayTop);
});
onBeforeUnmount(() => {
  window.removeEventListener('resize', syncOverlayTop);
});
</script>
