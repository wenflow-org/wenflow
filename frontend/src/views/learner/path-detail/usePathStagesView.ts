/**
 * 路径详情页的阶段/任务派生视图：阶段状态、当前任务、进度环、徽标与快捷条。
 *
 * 只做读取与本地交互（展开阶段、展开本课目标），不发请求。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { pickCurrentTask } from '@/composables/useCurrentTask';
import { stripPseudoTime } from '@/utils/timeText';
import type { PathStageStripItem } from '@/components/learning/PathStageStrip.vue';
import {
  stageLockedOf,
  stageNo,
  stageStatus,
  stageTasks,
  stageStatusRaw,
  taskCls,
  topologyHint,
  topologyLabel,
  type TaskVisualClass,
} from '@/views/learner/path-detail/pathDetailView';
import type { GenerationLifecycleDTO } from '@/api/learning';
import type { PathDetailRecord, PathStageRow, PathTaskRow } from '@/views/learner/path-detail/types';

export function usePathStagesView(
  path: Readonly<{ value: PathDetailRecord | null }>,
  lifecycle: Readonly<{ value: GenerationLifecycleDTO | null }>,
  stages: Readonly<{ value: PathStageRow[] }>,
  canLearn: Readonly<{ value: boolean }>,
  lifecycleFailed: Readonly<{ value: boolean | null }>,
  pathOffline: Readonly<{ value: boolean }>,
  openStages: Readonly<{ value: number[] }>,
) {
  const allTasks = computed<PathTaskRow[]>(() => stages.value.flatMap((s) => stageTasks(s)));
  /** 路径简介：2026-11-25 去时间化——生成期写入的「每次约 N 分钟 / 每天约 N 分钟」
   *  不再上屏；真实外部截止（deadlineText）仍由 hero 指标单独承载。 */
  const heroDescription = computed(() => {
    // HOME-03（2027-01-01）：去时间化后旧摘要会留下「，纯文字交互推进。」这类无主语残句
    //（原文「…学习者，按每次25分钟、纯文字交互推进。」）。在展示层收掉这截尾句，避免半句话上屏。
    const cleaned = (stripPseudoTime(path.value?.summary) || stripPseudoTime(path.value?.description))
      .replace(/[，,、]\s*(?:按\s*)?[、，,]?\s*(?:全程)?纯文字交互推进[。．.!！]?$/u, '')
      .trim();
    if (!cleaned) return '';
    // 2026-12-17 文案优化：剥掉「按平台默认节奏…推进」尾句后可能只剩半句，补全句号。
    return /[。！？.!?…]$/.test(cleaned) ? cleaned : `${cleaned}。`;
  });
  const finalDeliverable = computed(() => {
    // 2026-11-20：顶栏「完成本路径后」要读末阶段 goal，而不是 goal 层最初确认的
    // firstDeliverable——后者是路径级最早可见成果，路径生成后可能与末阶段验收脱节
    // （语法路径：顶部写 5 个句子，末阶段已是 10 个含从句与非谓语的长句）。
    // 2026-11-25：改由后端拓扑策略下发 deliverableFromLastStage（builder=true，教材/多单元=false），
    // 前端不再自己判断 topology —— 加拓扑时只改策略表，这里跟随后端。
    const lastStage = stages.value[stages.value.length - 1];
    const lastGoal = typeof lastStage?.goal === 'string' ? lastStage.goal.trim() : '';
    const pathLevel = path.value?.firstDeliverable;
    const pathLevelText = typeof pathLevel === 'string' && pathLevel.trim() ? pathLevel.trim() : '';
    const fromLastStage = path.value?.deliverableFromLastStage;
    if (typeof fromLastStage === 'boolean') return fromLastStage ? (lastGoal || pathLevelText) : (pathLevelText || lastGoal);
    // 旧接口没有该字段：回退到既有 builder 语义（兼容存量载荷）。
    return String(path.value?.pathTopology || '') === 'builder' ? (lastGoal || pathLevelText) : (pathLevelText || lastGoal);
  });

  const topologyLabelText = computed(() => topologyLabel(path.value?.pathTopology));
  const topologyHintText = computed(() => topologyHint(path.value?.pathTopology));
  const totalTasks = computed(() => allTasks.value.length);
  const doneTasks = computed(() => allTasks.value.filter((t) => t.status === 'completed').length);
  const percent = computed(() => {
    if (path.value?.status === 'completed') return 100;
    const progress = path.value?.learningProgress;
    if (typeof progress?.percent === 'number') return Math.min(99, progress.percent);
    return totalTasks.value ? Math.min(99, Math.round((doneTasks.value / totalTasks.value) * 100)) : 0;
  });

  /* 进度环数字滚动（批18 招牌动效）：入场与变化时 ease-out 计数。
     rAF 不受全局 prefers-reduced-motion CSS 兜底管，这里手动豁免直出终值。 */
  const displayPercent = ref(percent.value);
  let percentRaf = 0;
  function animatePercent() {
    cancelAnimationFrame(percentRaf);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      displayPercent.value = percent.value;
      return;
    }
    const from = displayPercent.value;
    const to = percent.value;
    if (from === to) return;
    const start = performance.now();
    const dur = 640;
    const step = (now: number) => {
      const t = Math.min((now - start) / dur, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      displayPercent.value = Math.round(from + (to - from) * eased);
      if (t < 1) percentRaf = requestAnimationFrame(step);
    };
    percentRaf = requestAnimationFrame(step);
  }
  watch(percent, animatePercent);
  onMounted(() => {
    // 入场从 0 滚到当前进度（0 值本身不动画）
    if (percent.value > 0) {
      displayPercent.value = 0;
      animatePercent();
    }
  });
  onBeforeUnmount(() => cancelAnimationFrame(percentRaf));
  const allDone = computed(() => path.value?.status === 'completed');

  /* 当前任务 = 未锁阶段里第一个 in_progress，否则第一个 todo；与学习台「今日行动」共用
     pickCurrentTask（决策链同源：两页必须指向同一节课，2026-09-25 收口）。
     传入阶段锁定判定，锁着阶段的课次不再被选成「当前任务」（2026-11-03 根因修复）。 */
  const pickableTasks = computed(() => allTasks.value.map((task) => ({
    id: task.id,
    status: task.status ?? undefined,
    task,
  })));
  const currentTask = computed<PathTaskRow | null>(() => {
    const picked = pickCurrentTask(
      pickableTasks.value,
      (row) => stageLockedOf(stages.value, row.task),
    );
    return picked?.task ?? null;
  });

  const currentStageNo = computed(() => {
    if (!currentTask.value) return stages.value.length;
    const idx = stages.value.findIndex((s) => stageTasks(s).some((t) => t.id === currentTask.value?.id));
    return idx >= 0 ? stageNo(stages.value[idx], idx) : 1;
  });

  /* ---------- 阶段展开 / 任务目标展开 ---------- */
  function toggleStage(si: number) {
    const i = openStages.value.indexOf(si);
    if (i >= 0) openStages.value.splice(i, 1);
    else openStages.value.push(si);
  }

  /** 课程安排工具条的「全部展开 / 全部收起」：与单张阶段头操作同一个 openStages 源，
   *  不另存一份状态。全部展开后每张卡都能从折叠态一次展开（待解锁阶段仍按空课表提示）。 */
  function toggleAllStages() {
    const allOpen = stages.value.length > 0 && stages.value.every((_, i) => openStages.value.includes(i));
    openStages.value.splice(0, openStages.value.length, ...(allOpen ? [] : stages.value.map((_, i) => i)));
  }

  const expandedTaskGoalIds = ref<Set<string>>(new Set());
  function toggleTaskGoal(taskId: string) {
    const next = new Set(expandedTaskGoalIds.value);
    if (next.has(taskId)) next.delete(taskId);
    else next.add(taskId);
    expandedTaskGoalIds.value = next;
  }

  const stageStatusOf = (stage: PathStageRow, si: number) => stageStatus(stages.value, stage, si);
  const taskClsOf = (task: PathTaskRow): TaskVisualClass => taskCls(task, {
    canLearn: canLearn.value,
    stages: stages.value,
    currentTask: currentTask.value,
    allTasks: allTasks.value,
  });

  const lessonCount = computed(() => stages.value.reduce((n, s) => n + stageTasks(s).length, 0));
  const hasLearningProgress = computed(() => allTasks.value.some((t) => t.status === 'completed' || t.status === 'in_progress'));

  const stageStripItems = computed<PathStageStripItem[]>(() =>
    stages.value.map((stage, si) => {
      const rawStatus = stageStatusOf(stage, si);
      const status: PathStageStripItem['status'] = stage.status === 'locked'
        ? 'locked'
        : rawStatus === 'done'
          ? 'done'
          : rawStatus === 'current'
            ? 'current'
            : 'todo';
      return {
        index: si,
        number: stageNo(stage, si),
        title: String(stage.title || `阶段 ${stageNo(stage, si)}`),
        status,
      };
    })
  );

  function jumpToStage(si: number) {
    if (!openStages.value.includes(si)) {
      openStages.value.push(si);
    }
    nextTick(() => {
      const target = document.getElementById(`stage-${si}`);
      if (!target) return;
      const chromeBottom = document.querySelector<HTMLElement>('.v2nav-bar')?.getBoundingClientRect().bottom ?? 0;
      if (chromeBottom > 0) target.style.scrollMarginTop = `${Math.round(chromeBottom) + 8}px`;
      target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }

  /* ---------- 展示辅助 ---------- */
  const badgeText = computed(() => {
    if (pathOffline.value) return '已下线';
    // 已有阶段可学 = 这是一条进行中的路径；后续阶段准备/失败不应把整条路径标成「生成中/需要处理」。
    if (lifecycle.value && lifecycle.value.canStartLearning !== true && lifecycle.value.phase !== 'ready') {
      return lifecycleFailed.value ? '需要处理' : '生成中';
    }
    if (allDone.value) return '已完成';
    return '进行中';
  });
  const badgeCls = computed(() => {
    if (pathOffline.value) return 'badge--muted';
    if (lifecycle.value && lifecycle.value.canStartLearning !== true && lifecycle.value.phase !== 'ready') {
      return lifecycleFailed.value ? 'badge--red' : 'badge--cyan';
    }
    if (allDone.value) return 'badge--green';
    return 'badge--blue';
  });

  return {
    allTasks,
    heroDescription,
    finalDeliverable,
    topologyLabel: topologyLabelText,
    topologyHint: topologyHintText,
    totalTasks,
    doneTasks,
    percent,
    displayPercent,
    allDone,
    currentTask,
    currentStageNo,
    toggleStage,
    toggleAllStages,
    expandedTaskGoalIds,
    toggleTaskGoal,
    stageStatusOf,
    taskClsOf,
    lessonCount,
    hasLearningProgress,
    stageStripItems,
    jumpToStage,
    badgeText,
    badgeCls,
    stageStatusRaw,
  };
}

export type PathStagesView = ReturnType<typeof usePathStagesView>;
