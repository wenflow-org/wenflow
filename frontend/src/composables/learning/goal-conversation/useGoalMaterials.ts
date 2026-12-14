/**
 * 目标规划页资料挂载层：上传器句柄、挂载计数、拖放目标。
 *
 * 2026-12-14 从 V2GoalConversation.vue 抽出。入口态与会话态共用同一份挂载列表，
 * 但各自持有自己的上传器实例；拖放逻辑抽成 useBoxDrag 供两处复用。
 */
import { ref, watch, type Ref } from 'vue';
import type { UploadedMaterial } from '@/api/materials';
import type { useGoalLive } from '@/views/learner/useGoalLive';

export interface BoxUploadHandle {
  openPicker: () => void;
  addFiles: (files: File[]) => void;
}

export function useBoxDrag(uploadRef: Ref<BoxUploadHandle | null>) {
  const boxDropping = ref(false);
  let boxDragDepth = 0;
  function onBoxDragEnter() { boxDragDepth++; boxDropping.value = true; }
  function onBoxDragOver(e: DragEvent) { e.preventDefault(); }
  function onBoxDragLeave() {
    boxDragDepth = Math.max(0, boxDragDepth - 1);
    if (!boxDragDepth) boxDropping.value = false;
  }
  function onBoxDrop(e: DragEvent) {
    boxDragDepth = 0;
    boxDropping.value = false;
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length) uploadRef.value?.addFiles(files);
  }

  return { boxDropping, onBoxDragEnter, onBoxDragOver, onBoxDragLeave, onBoxDrop };
}

export function useGoalMaterials(live: ReturnType<typeof useGoalLive>) {
  /* ---------- 资料挂载层（资料跟路径生成走）：挂载列表随对话走，随请求带给后端 ---------- */
  const uploadRef = ref<BoxUploadHandle | null>(null);
  const materialCount = ref(0);
  /** 本次目标显式挂载的资料：MaterialUploadArea 双向维护；变化时整包同步进 useGoalLive，
   *  随 start/reply/confirm 请求以 materialIds 带给后端（空列表 = 本次不注入资料）。 */
  const attachedMaterials = ref<UploadedMaterial[]>([]);
  watch(attachedMaterials, (list) => {
    live.setAttachedMaterials(list.map((material) => material.id));
  });
  const { boxDropping, onBoxDragEnter, onBoxDragOver, onBoxDragLeave, onBoxDrop } = useBoxDrag(uploadRef);

  return {
    uploadRef,
    materialCount,
    attachedMaterials,
    boxDropping,
    onBoxDragEnter,
    onBoxDragOver,
    onBoxDragLeave,
    onBoxDrop
  };
}
