<template>
  <!-- 沉浸式头部 -->
  <header class="learn__head" :class="{ 'learn__head--with-board': hasSideRail }">
    <!-- 返回改为纯图标钮（2026-11-06 走查）：文字版与右侧两行标题只隔 18px，读成一坨；
         现在 32×32 图标钮 + 右侧一条细竖线，标题有了自己的左边界 -->
    <button type="button" class="learn__back" aria-label="返回路径详情" title="返回路径详情" @click="emit('back')">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M15 18l-6-6 6-6"/></svg>
    </button>
    <div class="learn__title">
      <strong>{{ taskTitle || '课堂' }}</strong>
      <small>
        <!-- R15：真实任务预计时长与课节进度放在最前，窄屏路径名截断时仍完整保留课节序号 -->
        <span v-if="estimatedMinutes" class="learn__duration">预计学习时长 {{ estimatedMinutes }} 分钟</span>
        <span v-if="stageProgress" class="learn__stage-progress"><template v-if="estimatedMinutes"> · </template>第 {{ stageProgress.index }} / {{ stageProgress.total }} 节</span>
        <span v-if="pathName" class="learn__pathname"><template v-if="estimatedMinutes || stageProgress"> · </template>{{ pathName }}</span>
      </small>
    </div>
    <div class="learn__head-right">
      <!-- 假设推演态（2026-12-04）：口头许可 vs 板书状态的确定性回执。
           由后端 teachingState.activeHypothetical 驱动（回合后异步判定），
           前端不读任何对话文本、不做关键词判断。 -->
      <span
        v-if="hypotheticalActive"
        class="learn__hypo"
        role="status"
        title="本课基准板书未变更，调整版只用于假设推演"
      >假设推演中 · 板书未变更</span>
      <!-- 结课入口：2026-11-06 走查后成为**唯一**入口（⋯ 菜单里那条同名双行项已撤，
           两者本就是同一个 completeAndSettle）。门槛与撤掉的那条完全对齐
           （有活会话 + 未结算 + 非延伸学习），不再额外要求「已有一轮对话」——
           否则这次合并等于悄悄收窄了可结算的范围。知识点未全掌握时仍可计入进度，
           提示走 title（finishHint）。 -->
      <!-- 结课入口只在本节真正学完（知识点全掌握 / 契约已达标）时出现：
           开课 0/4 就摆「完成」会读成催进度或可随时结课；提前离开用 ⋯ 菜单的
           「结束学习（不计入完成）」，两者语义分开。
           小测挂起时仍保留入口：点下去服务端会以 PENDING_CHECKPOINT 409 拒绝，
           页内门禁卡随即说明「先完成这道小测」——这是 2026-11-01 走查定下的反馈链，
           不能把按钮藏掉让用户猜为什么结不了课。 -->
      <button
        v-if="!initing && canCompleteLesson && !showReadyBanner && !closureVisible && !finalizing"
        type="button"
        class="learn__finishbtn"
        aria-label="完成本节"
        :title="finishHint"
        @click="emit('complete')"
      ><span class="learn__finishbtn-full">完成本节</span><span class="learn__finishbtn-short" aria-hidden="true">完成</span></button>
      <!-- 知识点入口：2026-12-12 头部收口——从页头右侧移进阶段条，
           页头只留「标题 + 完成 + ⋯」，顶部从三层大块变「页头 + 一条进度栏」。 -->
      <!-- 顶栏「学习中」裸绿字撤除（2026-11-06 走查）：用户本来就在课堂里，这行绿字
           既不解释状态、又与两侧胶囊/按钮抢宽度。正常态整条让位；只有**异常**（开课失败
           红字 / 锁定课琥珀字）才显形——那是用户必须知道的，藏在 ⋯ 菜单里不合适。 -->
      <span
        v-if="initError || isLocked"
        class="learn__live learn__live--head"
        :class="{ 'learn__live--err': !!initError && !isLocked, 'learn__live--locked': isLocked }"
      >{{ liveState }}</span>
      <!-- ⋯ 菜单瘦身（2026-11-06 走查）：原来 6 项 + 3 个分组标题 + 每项双行解释，
           手机上占掉大半个屏幕，且三处重复——
           ① 「本节课状态 / 学习中」纯占行（用户就在课堂里）；
           ② 「返回路径详情（不结束会话）」与「暂停并离开」都是离开，而左上角本来就有返回钮；
           ③ 「完成并结算任务」与顶栏「完成本节」是同一动作。
           现在只留 3 个单行项 + 已结算时的反馈入口，高度约减半。 -->
      <ImmersiveMenu mask>
        <div class="learn__menu-group">
          <span v-if="!session" class="learn__menu-label">本节尚未开启，请先返回路径详情</span>
          <!-- 未达到完课条件时，完成入口收进 ⋯：不在页头提前催「完成」；
               点它会走同一套契约门禁，缺什么由页内提示逐条说明。达标后由底部收束条或页头承接，
               这条自动退场，避免双入口。 -->
          <button
            v-if="session && !completed && !extensionMode && !canCompleteLesson"
            type="button"
            class="learn__menu-item"
            @click="emit('complete')"
          >
            <span class="learn__menu-lead">
              <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m9 12 2 2 4-4"/></svg>
              <span>完成本节</span>
            </span>
            <span class="learn__menu-meta">确认后计入进度</span>
          </button>
          <button type="button" class="learn__menu-item" v-if="session" @click="emit('pause')">
            <span class="learn__menu-lead">
              <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M10 9v6M14 9v6"/></svg>
              <span>暂离本节</span>
            </span>
            <span class="learn__menu-meta">保留进度</span>
          </button>
          <button type="button" class="learn__menu-item" v-if="session && !completed" @click="emit('end')">
            <span class="learn__menu-lead">
              <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/></svg>
              <span>提前结束</span>
            </span>
            <span class="learn__menu-meta">不计完成</span>
          </button>
          <!-- 已结算：不给「说明文字」，给一个真动作（copy:check §6「变控件」） -->
          <button type="button" class="learn__menu-item" v-if="session && completed" @click="emit('feedback')">
            <span class="learn__menu-lead">
              <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>
              <span>查看学习反馈</span>
            </span>
          </button>
          <!-- 重新开始依赖活会话（2026-11-03 锁课走查）：没开起来时点它只会空转 -->
          <!-- 已结算（completed/superseded）会话后端拒绝 reset；完成态不再给必失败的「重学本节」 -->
          <button type="button" class="learn__menu-item learn__menu-item--danger" v-if="session && !completed" @click="emit('restart')">
            <span class="learn__menu-lead">
              <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
              <span>重学本节</span>
            </span>
            <!-- 风险项也要有两端对齐（2026-12-05 课堂走查）：上面三项都是「左动作 + 右浅灰说明」，
                 这一项右边空着，整列到最后一格突然断掉，反而让人以为是个残缺的入口。
                 补一句后果说明，既补齐对齐、又把不可逆这件事讲在点之前。 -->
            <span class="learn__menu-meta">清空本节记录</span>
          </button>
        </div>
        <div class="learn__menu-group learn__menu-group--sep">
          <!-- 联网补充资料开关（2026-11-23 同轮复调配套）：用户级偏好，开课时固化进会话；
               菜单里改对下一节课生效，不骗「本节立即」。
               2026-12-05 课堂走查：原来右侧是「已开启 / 已关闭」蓝底胶囊，读起来像只读状态标，
               不像能点。改成标准 Toggle：轨道 + 滑块 + role="switch"，位置本身就是状态。
               2026-12-11 走查：状态字并排挤在标题右边，把菜单撑宽到开关溢出弹层；
               改为标题下第二行「下节生效 · 已开启」，开关独占右侧，状态仍可读字。 -->
          <button
            type="button"
            class="learn__menu-item"
            role="switch"
            :aria-checked="webSupplementAllowed"
            @click="emit('toggle-web-supplement')"
          >
            <span class="learn__menu-lead learn__menu-lead--switch">
              <svg class="learn__menu-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>
              <span class="learn__menu-copy">
                <span>联网查资料</span>
                <span class="learn__menu-meta">下节生效 · {{ webSupplementAllowed ? '已开启' : '已关闭' }}</span>
              </span>
            </span>
            <span class="learn__menu-switch" :class="{ 'learn__menu-switch--on': webSupplementAllowed }" aria-hidden="true">
              <i class="learn__menu-switch-knob"></i>
            </span>
          </button>
        </div>
      </ImmersiveMenu>
    </div>
  </header>
</template>

<script setup lang="ts">
import ImmersiveMenu from '@/components/ImmersiveMenu.vue';

type SessionRef = { sessionId: string; revision: number } | null;
type StageProgress = { index: number; total: number } | null;

defineProps<{
  taskTitle: string;
  pathName: string;
  /** 本课真实预计学习时长（分钟）；null/undefined 不显示，不编造 */
  estimatedMinutes?: number | null;
  stageProgress: StageProgress;
  hypotheticalActive: boolean;
  initing: boolean;
  canCompleteLesson: boolean;
  showReadyBanner: boolean;
  closureVisible: boolean;
  finalizing: boolean;
  finishHint: string;
  initError: string;
  isLocked: boolean;
  liveState: string;
  session: SessionRef;
  completed: boolean;
  extensionMode: boolean;
  webSupplementAllowed: boolean;
  hasSideRail: boolean;
}>();

const emit = defineEmits<{
  (e: 'back'): void;
  (e: 'complete'): void;
  (e: 'pause'): void;
  (e: 'end'): void;
  (e: 'feedback'): void;
  (e: 'restart'): void;
  (e: 'toggle-web-supplement'): void;
}>();
</script>
