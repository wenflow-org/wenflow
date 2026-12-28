import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { StageDetailLike, StageFlow } from '../dataFlow';
import type { EditableRouting } from '../OrchestratorInspectorDrawer.vue';
import { buildFieldBlastRadius, buildGlobalFieldIndex } from '../orchestratorSearch';
import { toast } from '@/utils/toast';
import { buildFieldLocatorText, copyTextWithFallback, type Stage } from './orchestratorFormatters';

export interface UseOrchestratorInspectorOptions {
  active: Ref<string>;
  stageOf: (id: string) => Stage | undefined;
  stageFlowById: Ref<Record<string, StageFlow>>;
  stageDetailsById: Ref<Record<string, (StageDetailLike & { writable?: boolean }) | null>>;
  driftFieldIds: ComputedRef<string[]>;
  handoffFamilies: (fromId: string, toId: string) => Array<{ family: string; hue: string; count: number }>;
}

interface RawRoutingLockShape {
  agentId: string;
  fieldId: string;
  render?: 'visible' | 'hidden';
  handoff?: string[];
  internal?: boolean;
  accumulate?: boolean;
  visibilityPreset?: string | null;
  notes?: string | null;
  systemLocked?: boolean;
  structureLocked?: boolean;
  locks?: { systemLocked?: boolean; structureLocked?: boolean };
}

export function useOrchestratorInspector(options: UseOrchestratorInspectorOptions) {
  const { active, stageOf, stageFlowById, stageDetailsById, driftFieldIds, handoffFamilies } = options;

  const globalFieldIndex = computed(() => buildGlobalFieldIndex(stageFlowById.value, new Set(driftFieldIds.value)));

  const inspectorMode = ref<'stage' | 'packet' | 'field' | null>(null);
  const inspectedStageId = ref('');
  const inspectedPacket = ref<{ fromId: string; toId: string; family: string } | null>(null);
  const inspectedFieldId = ref('');

  const inspectedStage = computed(() => {
    if (inspectorMode.value !== 'stage') return null;
    return stageOf(inspectedStageId.value) || null;
  });

  const inspectedStageFlow = computed(() => {
    if (inspectorMode.value === 'stage') return stageFlowById.value[inspectedStageId.value] || null;
    if (inspectorMode.value === 'packet' && inspectedPacket.value) {
      return stageFlowById.value[inspectedPacket.value.fromId] || null;
    }
    return null;
  });

  const inspectedBlastRadius = computed(() => {
    if (inspectorMode.value !== 'field' || !inspectedFieldId.value) return null;
    return buildFieldBlastRadius(globalFieldIndex.value, inspectedFieldId.value);
  });

  const inspectedStageWritable = computed(() => Boolean(stageDetailsById.value[active.value]?.writable));

  const inspectedChip = computed(() => {
    if (inspectorMode.value !== 'field' || !inspectedFieldId.value) return null;
    const chips = stageFlowById.value[active.value]?.routings || [];
    return chips.find((c) => c.fieldId === inspectedFieldId.value) || null;
  });

  const inspectedRouting = computed<EditableRouting | null>(() => {
    if (inspectorMode.value !== 'field' || !inspectedFieldId.value) return null;
    const detail = stageDetailsById.value[active.value];
    if (!detail?.routings?.length) return null;
    const matching = detail.routings.filter((r) => r.fieldId === inspectedFieldId.value);
    if (!matching.length) return null;
    const picked = matching.find((r) => r.agentId.startsWith('skill:')) || matching[0];
    const fieldDef = detail.fields?.find((f) => f.fieldId === inspectedFieldId.value) as
      | { systemLocked?: boolean; structureLocked?: boolean }
      | undefined;
    const r = picked as unknown as RawRoutingLockShape;
    const locked = Boolean(
      r.locks?.systemLocked
      || r.locks?.structureLocked
      || r.systemLocked
      || r.structureLocked
      || fieldDef?.systemLocked
      || fieldDef?.structureLocked,
    );
    return {
      agentId: r.agentId,
      fieldId: r.fieldId,
      render: r.render === 'hidden' ? 'hidden' : 'visible',
      handoff: Array.isArray(r.handoff) ? [...r.handoff] : [],
      internal: Boolean(r.internal),
      accumulate: Boolean(r.accumulate),
      visibilityPreset: r.visibilityPreset ?? null,
      notes: r.notes ?? null,
      locked,
    };
  });

  function inspectStage(id: string) {
    inspectorMode.value = 'stage';
    inspectedStageId.value = id;
    inspectedPacket.value = null;
    inspectedFieldId.value = '';
  }

  function inspectPacket(fromId: string, toId: string, family?: string) {
    const fams = handoffFamilies(fromId, toId);
    inspectorMode.value = 'packet';
    inspectedPacket.value = { fromId, toId, family: family || fams[0]?.family || '' };
    inspectedStageId.value = '';
    inspectedFieldId.value = '';
  }

  function inspectField(fieldId: string) {
    inspectorMode.value = 'field';
    inspectedFieldId.value = fieldId;
    inspectedStageId.value = '';
    inspectedPacket.value = null;
  }

  function closeInspector() {
    inspectorMode.value = null;
  }

  function copyFieldLocator() {
    const br = inspectedBlastRadius.value;
    if (!br) return;
    const stageId = br.stages[0]?.stageId || active.value;
    const text = buildFieldLocatorText(br, stageId, inspectedChip.value);
    void copyTextWithFallback(text).then((ok) => {
      if (ok) toast.success('已复制字段定位（含文件、字段与影响范围）');
      else toast.error('复制失败，请手动选择字段名');
    });
  }

  return {
    globalFieldIndex,
    inspectorMode,
    inspectedStageId,
    inspectedPacket,
    inspectedFieldId,
    inspectedStage,
    inspectedStageFlow,
    inspectedBlastRadius,
    inspectedStageWritable,
    inspectedChip,
    inspectedRouting,
    inspectStage,
    inspectPacket,
    inspectField,
    closeInspector,
    copyFieldLocator,
  };
}
