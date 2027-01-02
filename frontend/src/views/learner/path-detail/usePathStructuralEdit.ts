/**
 * 路径详情页的「逐条微调任务」模式：进入/退出、阶段末尾插入、单任务插/删。
 *
 * 原逻辑在 V2LearningPathDetail.vue 的 #64 P-39 段落；拆分后请求、确认弹窗、
 * 错误文案与滚动定位均保持原样。
 */
import { onBeforeUnmount, ref, watch, nextTick } from 'vue';
import { learningAPI } from '@/api/learning';
import { toast } from '@/utils/toast';
import { askConfirm } from '@/views/admin/useConfirm';
import { stageLockedOfStage, stageTasks } from '@/views/learner/path-detail/pathDetailView';
import type { PathDetailRecord, PathStageRow, PathTaskRow } from '@/views/learner/path-detail/types';

interface StructuralEditDeps {
  path: Readonly<{ value: PathDetailRecord | null }>;
  pathId: Readonly<{ value: string }>;
  stages: Readonly<{ value: PathStageRow[] }>;
  openStages: { value: number[] };
  load: (silent?: boolean) => Promise<void>;
  closeAdjustDialog: () => void;
}

function apiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err !== 'object' || err === null) return fallback;
  const e = err as {
    message?: string;
    response?: { data?: { error?: { code?: string; message?: string } } };
  };
  return e.response?.data?.error?.message || e.message || fallback;
}

function apiErrorCode(err: unknown): string | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const e = err as { response?: { data?: { error?: { code?: string } } } };
  return e.response?.data?.error?.code;
}

export function usePathStructuralEdit(deps: StructuralEditDeps) {
  const { path, pathId, stages, openStages, load, closeAdjustDialog } = deps;

  /* ---------- 手动结构编辑（#64 P-39） ----------
     2026-11-30：常规学习态不再给每条任务挂「微调 → 展开」；删除/插入统一收进
     「调整路径 → 逐条微调任务」模式，避免任务行里突然长出一块后台表单。 */
  const structuralEditMode = ref(false);
  const preStructuralOpenStages = ref<number[] | null>(null);
  const editingTaskId = ref<string | null>(null);
  const insertTitle = ref('');
  const structuralEditBusy = ref(false);

  function enterStructuralEdit() {
    closeAdjustDialog();
    // 记住进入前的展开状态：退出编辑时恢复，不把「全展开」留给常规学习态。
    if (!structuralEditMode.value) preStructuralOpenStages.value = [...openStages.value];
    structuralEditMode.value = true;
    editingTaskId.value = null;
    insertTitle.value = '';
    // 编辑模式要把可编辑任务露出来：展开所有含任务的阶段
    openStages.value = stages.value
      .map((_, i) => i)
      .filter((i) => stageTasks(stages.value[i]).length > 0);
    nextTick(() => {
      const stagesEl = document.querySelector<HTMLElement>('.stages');
      if (!stagesEl) return;
      // 吸顶导航会盖住 .stages 顶部：提示条与「完成」按钮在公告横幅展示时（--wf-anb-h=40）
      // 实测被裁掉 25px（固定 scroll-margin 76px < 导航下缘 101px）。按实测下缘留 8px 余量，
      // 无横幅时仍退回 61px 左右，不依赖写死高度。
      const chromeBottom = document.querySelector<HTMLElement>('.v2nav-bar')?.getBoundingClientRect().bottom ?? 0;
      if (chromeBottom > 0) stagesEl.style.scrollMarginTop = `${Math.round(chromeBottom) + 8}px`;
      stagesEl.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }

  function exitStructuralEdit() {
    structuralEditMode.value = false;
    editingTaskId.value = null;
    insertTitle.value = '';
    if (preStructuralOpenStages.value) {
      openStages.value = preStructuralOpenStages.value;
      preStructuralOpenStages.value = null;
    }
  }

  function onStructuralEditKey(e: KeyboardEvent) {
    if (e.key === 'Escape') exitStructuralEdit();
  }

  watch(structuralEditMode, (on) => {
    if (on) window.addEventListener('keydown', onStructuralEditKey);
    else window.removeEventListener('keydown', onStructuralEditKey);
  });
  onBeforeUnmount(() => window.removeEventListener('keydown', onStructuralEditKey));

  /** 只允许进行中的路径与尚未开始（todo）的任务微调：
   *  进行中任务已有活跃会话，点插入必撞 409 冲突且不允许删除；已完成任务冻结。
   *  2026-12-14 E2E 走查：此前还要求 taskCls !== 'locked'，但阶段内「未轮到」的课
   *  同样带 locked，导致刚插入的 todo 任务没有任何删除入口（只能调接口）。
   *  改为按**阶段**判断：阶段已解锁即可微调其中的 todo 任务；锁定阶段仍不可动。 */
  function canEditTask(task: PathTaskRow) {
    if (path.value?.status !== 'active' || task.status !== 'todo') return false;
    const ownerStage = stages.value.find((stage) => stageTasks(stage).some((t) => t.id === task.id));
    return !!ownerStage && !stageLockedOfStage(ownerStage);
  }

  /** 阶段级插入的资格（2026-12-05）：与单任务同一口径——路径 active、阶段未锁。
   *  不要求「已有未锁任务」，否则课表还没生成 / 全部解锁任务都被锁住的阶段永远加不进课。 */
  function canEditStage(stage: PathStageRow) {
    return path.value?.status === 'active' && !stageLockedOfStage(stage);
  }

  /** 阶段级插入输入框的键：用它保存每个阶段各自未提交的标题 */
  const stageInsertTitle = ref<Record<string, string>>({});
  function stageKey(stage: PathStageRow, si: number) {
    return String(stage.id || `stage-${si}`);
  }

  function insertTaskAtStageEnd(stage: PathStageRow, si: number) {
    const key = stageKey(stage, si);
    const title = (stageInsertTitle.value[key] || '').trim();
    if (!title) return;
    const tasks = stageTasks(stage);
    void runStructuralEdit(
      {
        op: 'insert_task',
        milestoneId: String(stage.id || ''),
        // 不传 afterTaskId 即插到本阶段末尾（后端 insertIndex = tasks.length）
        ...(tasks.length ? { afterTaskId: tasks[tasks.length - 1].id } : {}),
        title,
      },
      '已插入任务',
    ).then((ok) => {
      if (ok) stageInsertTitle.value[key] = '';
    });
  }

  function toggleTaskEditor(taskId: string) {
    editingTaskId.value = editingTaskId.value === taskId ? null : taskId;
    insertTitle.value = '';
  }

  /** 返回是否成功：调用方据此决定要不要清空自己那份输入（失败时保留，别让用户白打一遍） */
  async function runStructuralEdit(
    payload: Parameters<typeof learningAPI.applyStructuralEdit>[1],
    successMessage: string,
  ): Promise<boolean> {
    if (structuralEditBusy.value) return false;
    structuralEditBusy.value = true;
    try {
      await learningAPI.applyStructuralEdit(pathId.value, payload);
      toast.success(successMessage);
      editingTaskId.value = null;
      insertTitle.value = '';
      await load(true);
      return true;
    } catch (error) {
      const code = apiErrorCode(error);
      const message = apiErrorMessage(error, '调整失败，请稍后再试');
      toast.error(
        code === 'PATH_MUTATION_HAS_OPEN_SESSION'
          ? '这节课还没结束，先结束课堂再调整任务。'
          : message,
      );
      return false;
    } finally {
      structuralEditBusy.value = false;
    }
  }

  function insertTaskAfter(stage: PathStageRow, task: PathTaskRow) {
    const title = insertTitle.value.trim();
    if (!title) return;
    void runStructuralEdit(
      {
        op: 'insert_task',
        milestoneId: String(task.milestoneId || stage.id || ''),
        afterTaskId: task.id,
        title,
      },
      '已插入任务',
    );
  }

  async function deleteTask(task: PathTaskRow) {
    const confirmed = await askConfirm({
      title: '删除任务',
      message: `删除后，「${task.title || task.displayLabel || '该任务'}」会从本阶段永久移除，无法恢复；后面的任务顺序会前移。`,
      confirmText: '永久删除',
      danger: true,
    });
    if (!confirmed) return;
    void runStructuralEdit({ op: 'delete_task', taskId: task.id }, '已删除任务');
  }

  return {
    structuralEditMode,
    preStructuralOpenStages,
    editingTaskId,
    insertTitle,
    structuralEditBusy,
    stageInsertTitle,
    enterStructuralEdit,
    exitStructuralEdit,
    canEditTask,
    canEditStage,
    stageKey,
    insertTaskAtStageEnd,
    toggleTaskEditor,
    runStructuralEdit,
    insertTaskAfter,
    deleteTask,
  };
}

export type PathStructuralEdit = ReturnType<typeof usePathStructuralEdit>;
