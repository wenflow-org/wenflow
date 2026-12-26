<template>
  <!-- 头部 Hero -->
  <section class="hero card">
    <div class="hero__main">
      <div class="hero__tags">
        <!-- 2026-11-30 走查：进行中是正常默认态，不再挂彩色胶囊；只留异常与拓扑标签 -->
        <span v-if="badgeText !== '进行中'" class="badge" :class="badgeCls">{{ badgeText }}</span>
        <span v-if="topologyLabel" class="badge badge--topology" :title="topologyHint">{{ topologyLabel }}</span>
      </div>
      <h1>{{ pathTitle }}</h1>
      <p
        ref="heroDescRef"
        class="hero__desc"
        :class="{ 'hero__desc--expanded': descClamp.expanded.value }"
      >{{ heroDescription }}</p>
      <button
        v-if="descClamp.overflow.value"
        type="button"
        class="hero__desc-toggle"
        @click="descClamp.toggle"
      >{{ descClamp.expanded.value ? '收起' : '展开全文' }}</button>
      <!-- 指标只放「环以外」的信息：总进度由右侧进度环唯一承载（去重：原「任务进度」格
           与环的 percent 是同一比值，且每阶段卡、侧栏「还剩 N 个任务」已有计数） -->
      <div class="hero__metrics">
        <!-- 生成中/失败态：阶段与课程都还没备好，此时展示「N/N 当前阶段」「— 已备好」
             会与横幅的「正在准备阶段任务」自相矛盾（EG24）——此态只报「准备中」，
             两个指标待 lifecycle ready 再出；失败态由横幅承担，指标一并隐去。 -->
        <!-- 2026-12-17 文案优化：指标统一「小标签在前、读数在后」，读作「当前阶段 1 / 4」
             「已生成 3 节课」，不再倒装成「1 / 4 当前阶段」「3 节课 已生成」。 -->
        <span v-if="lifecyclePreparing && !lifecycleFailed" class="metric"><span>课程与任务</span><b>准备中</b></span>
        <template v-else-if="!lifecyclePreparing">
          <span class="metric"><span>当前阶段</span><b>{{ currentStageNo }} / {{ stageCount || '?' }}</b></span>
          <!-- 2026-12-12 复查：写「全路径已备好」会被读成三个阶段都排好了，
               下面却明明写着「课表待解锁·学完上一阶段后自动生成」。只陈述已生成的事实。 -->
          <span class="metric" title="全路径范围内已生成的课数（含后续阶段）；未解锁阶段的课会随进度继续生成"><span>已生成</span><b>{{ lessonCount ? `${lessonCount} 节课` : '—' }}</b></span>
        </template>
        <!-- 预计投入（2026-12-23 用户走查）：库里一直有 estimatedHours（按任务分钟汇总），
             页面却没展示，学员只能点开「路径说明」才知道这条路径要花多久。只在有值时出。 -->
        <span v-if="estimatedHoursText" class="metric" title="按各课预计分钟汇总的估算值"><span>预计投入</span><b>{{ estimatedHoursText }}</b></span>
        <span v-if="deadlineText" class="metric"><span>目标周期</span><b>{{ deadlineText }}</b></span>
        <span v-if="designActive && canLearn" class="metric"><span>后续课程</span><b>正在准备</b></span>
      </div>
      <!-- 终局交付物（2026-11-18 方向五）：把「上课打卡」讲成「攒成果」。取规划层合成的
           pathDeliverable；旧路径没有该字段时不显示。
           2026-12-17 用户走查「学完这条路径，和路径说明重设计一下，看看是收敛进来」：
           交付物与「路径说明」收成同一个入口——这块不再只是一行散字，顶行左边是标签、
           右边是唯一的「路径说明 ›」入口（actions 里不再重复一颗同名按钮），点开弹层
           第一段就是完整交付物 + 原始目标 / 设计思路 / 学习资料。仍保留 2 行预览与
           溢出时的「展开全文」，行数阈值继续交给实测，不猜断点。 -->
      <div v-if="finalDeliverable" class="hero__deliverable">
        <div class="hero__deliverable-head">
          <span class="hero__deliverable-tag">学完这条路径</span>
          <button
            v-if="hasSideInfo"
            type="button"
            class="hero__deliverable-more"
            aria-haspopup="dialog"
            aria-label="查看路径说明"
            @click="emit('open-side')"
          >
            路径说明
            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" d="m9 6 6 6-6 6"></path></svg>
          </button>
        </div>
        <p
          ref="deliverableRef"
          class="hero__deliverable-line"
          :class="{ 'hero__deliverable-line--expanded': deliverableClamp.expanded.value }"
          :title="finalDeliverable"
        >{{ finalDeliverable }}</p>
        <!-- 2026-12-09 实测：2 行在 768 下需要 3 行、390 下需要 5 行，手机档放宽到 3 行
             仍停在半句（「…论证的承重环、结…」）。行数阈值靠猜永远是错的——与简介同一套
             测量 + 展开全文，只在实际被裁时出现。 -->
        <button
          v-if="deliverableClamp.overflow.value"
          type="button"
          class="hero__desc-toggle"
          @click="deliverableClamp.toggle"
        >{{ deliverableClamp.expanded.value ? '收起' : '展开全文' }}</button>
      </div>
      <div class="hero__actions">
        <button
          v-if="currentTask && canLearn"
          type="button"
          class="btn-primary"
          @click="emit('start-learning', currentTask.id)"
        >
          <svg viewBox="0 0 24 24" width="14" height="14"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
          {{ currentTask.status === 'in_progress' || displayPercent > 0 ? '继续学习' : '开始学习' }}
        </button>
        <button
          v-if="canLearn"
          type="button"
          class="btn-ghost"
          title="按你的情况调整路径：重学、调整剩余或让 AI 按学习情况建议"
          @click="emit('adjust')"
        >
          调整路径
        </button>
        <!-- 有交付物时「路径说明」入口已并入上面的交付物块；仅旧路径没有交付物时，
             这里才补一颗独立按钮，保证同一屏只有一个同名入口。 -->
        <button
          v-if="hasSideInfo && !finalDeliverable"
          type="button"
          class="btn-ghost"
          title="查看路径说明"
          @click="emit('open-side')"
        >
          路径说明
        </button>
        <button
          v-if="rollbackAvailable"
          type="button"
          class="btn-ghost"
          :disabled="rollingBack"
          title="回到最近一次调整前的安排（已学进度不倒退）"
          @click="emit('rollback')"
        >
          <span v-if="rollingBack" class="spinner spinner--sm"></span>
          {{ rollingBack ? '正在回退…' : '回退上次调整' }}
        </button>
        <!-- 2026-11-11 走查：原「全部任务已完成」是 .btn-ghost 的禁用态 span——
             状态被画成控件（原则 5）。改成状态说明 + 一个有去处的文字链；
             「调整路径」仍是次按钮（已完成路径上它用于续写/重排，不是主行动）。 -->
        <span v-if="allDone" class="hero__done">
          <span class="hero__done-state">{{ totalTasks }} 个任务已全部完成</span>
          <router-link to="/user/learning-history" class="hero__done-link">查看学习记录 ›</router-link>
        </span>
      </div>
    </div>
    <div class="hero__ring">
      <svg viewBox="0 0 120 120" class="hero__ring-svg" aria-hidden="true">
        <circle cx="60" cy="60" r="52" fill="none" class="progress-track" stroke-width="10" />
        <circle
          cx="60" cy="60" r="52" fill="none"
          stroke="url(#v2ringGrad)" stroke-width="10" stroke-linecap="round"
          :stroke-dasharray="326.7" :stroke-dashoffset="326.7 * (1 - displayPercent / 100)"
          transform="rotate(-90 60 60)"
        />
        <defs>
          <linearGradient id="v2ringGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="var(--blue)" />
            <stop offset="100%" stop-color="var(--cyan)" />
          </linearGradient>
        </defs>
      </svg>
      <div class="hero__ring-text"><b>{{ displayPercent }}%</b><small>整体进度</small></div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useClampedText } from '@/composables/learning/useClampedText';
import type { PathTaskRow } from './types';

const props = defineProps<{
  pathTitle: string;
  heroDescription: string;
  badgeText: string;
  badgeCls: string;
  topologyLabel: string;
  topologyHint: string;
  lifecyclePreparing: boolean;
  lifecycleFailed: boolean | null;
  lessonCount: number;
  stageCount: number;
  currentStageNo: number;
  designActive: boolean;
  canLearn: boolean;
  finalDeliverable: string;
  allDone: boolean;
  totalTasks: number;
  displayPercent: number;
  currentTask: PathTaskRow | null;
  rollingBack: boolean;
  rollbackAvailable: boolean;
  hasSideInfo: boolean;
  deadlineText: string;
  /** 预计投入小时数（0/null 不展示） */
  estimatedHours?: number | null;
}>();

const emit = defineEmits<{
  (e: 'start-learning', taskId: string): void;
  (e: 'adjust'): void;
  (e: 'open-side'): void;
  (e: 'rollback'): void;
}>();

/** 「预计投入 4 小时 / 1.5 小时」：0/缺失不渲染，避免出现「预计投入 0 小时」。 */
const estimatedHoursText = computed(() => {
  const hours = Number(props.estimatedHours);
  if (!Number.isFinite(hours) || hours <= 0) return '';
  const rounded = Math.round(hours * 10) / 10;
  return `${rounded} 小时`;
});

const descClamp = useClampedText(() => props.heroDescription);
const deliverableClamp = useClampedText(() => props.finalDeliverable);
const heroDescRef = descClamp.el;
const deliverableRef = deliverableClamp.el;
</script>
