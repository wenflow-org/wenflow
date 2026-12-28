import { computed, ref, type Ref } from 'vue';
import type { Router } from 'vue-router';
import { adminRuntimeDefinitionsApi, adminFieldRoutingsApi } from '@/api/adminApi';
import { liveTopoNodes, liveSkillCatalog } from '../live';
import {
  buildStageFlow,
  driftFieldIdsOf,
  type DefStepLike,
  type StageDetailLike,
  type StageFlow,
} from '../dataFlow';
import type { FieldLineageEntry, GateTelemetryOverview } from '../OrchestratorInspectorDrawer.vue';
import type { DefStep, DriftItem, Stage } from './orchestratorFormatters';

interface OrchestratorDefRecord {
  id: string;
  steps?: DefStep[];
  variableGraph?: Record<string, string[]>;
}

export function useOrchestratorData(options: { active: Ref<string>; router: Router }) {
  const { active, router } = options;

  const defsLoaded = ref(false);
  const orchDefs = ref<OrchestratorDefRecord[]>([]);

  const driftReport = ref<{ items: DriftItem[]; driftCount?: number; totalDriftCount?: number }>({
    items: [],
    totalDriftCount: 0,
  });
  const driftFailed = ref(false);

  async function loadDrift() {
    try {
      const res = await adminFieldRoutingsApi.getDrift();
      driftReport.value = res.data?.data || { items: [], totalDriftCount: 0 };
      driftFailed.value = false;
    } catch {
      driftFailed.value = true;
      driftReport.value = { items: [], totalDriftCount: 0 };
    }
  }

  const driftCount = computed(() => driftReport.value.totalDriftCount ?? driftReport.value.items.length);
  const driftFieldIds = computed(() => driftFieldIdsOf(driftReport.value.items));

  function goHealthDrift() {
    const hasContract = driftReport.value.items.some((d) => d.kind === 'contract');
    void router.push({
      path: '/admin/health-center',
      query: { tab: 'health', check: hasContract ? 'field-routing-contract' : 'field-routing' },
    });
  }

  async function loadDefinitions() {
    try {
      const orchRes = await adminRuntimeDefinitionsApi.getOrchestratorDefinitions();
      const orchBody = orchRes.data?.data ?? orchRes.data ?? [];
      const list = Array.isArray(orchBody) ? orchBody : orchBody.items || orchBody.orchestrators || [];
      orchDefs.value = list as OrchestratorDefRecord[];
      defsLoaded.value = true;
    } catch {
      // 运行时定义失败时保持 defsLoaded=false，切换数据源或顶栏刷新时自动重试
    }
  }

  const defById = computed(() => new Map(orchDefs.value.map((d) => [d.id, d])));
  const stageList = ref<Array<{ id: string; displayName: string }>>([]);

  const stageFlowById = ref<Record<string, StageFlow>>({});
  const stageFlowsLoading = ref(true);
  const stageDetailsById = ref<Record<string, (StageDetailLike & { writable?: boolean }) | null>>({});
  const lineageEntries = ref<FieldLineageEntry[]>([]);
  const promptRoleMeta = ref<Array<{ id: string; label: string; hint: string }>>([]);

  async function loadLineage() {
    try {
      const res = await adminFieldRoutingsApi.getLineage();
      const entries = res.data?.data?.entries;
      lineageEntries.value = Array.isArray(entries) ? (entries as FieldLineageEntry[]) : [];
    // eslint-disable-next-line local/no-silent-empty-catch -- lineage 是增强信息，失败由空关系图表达，不影响主链
    } catch {
      lineageEntries.value = [];
    }
  }

  const stages = computed<Stage[]>(() => {
    if (!liveTopoNodes.value.length) return [];
    const list = stageList.value.length
      ? stageList.value
      : liveTopoNodes.value
          .filter((n) => n.type === 'agent')
          .map((n) => ({ id: n.id.replace(/-agent$/, ''), displayName: n.label }));
    return list.map((s) => {
      const agentId = `${s.id}-agent`;
      const members = liveTopoNodes.value.filter(
        (n) => n.type === 'skill' && n.parentAgentId === agentId,
      );
      const catalogAgent = liveSkillCatalog.value.find((a) => a.agentId === agentId);
      const catalogById = new Map((catalogAgent?.skills || []).map((c) => [c.skillId, c]));
      const skills = members.map((node) => {
        const id = node.id.replace(/^skill:/, '');
        const catalog = catalogById.get(id);
        return {
          id,
          name: node.label.replace(/ Skill$/, ''),
          produces: catalog?.outputFields || [],
        };
      });
      const def = defById.value.get(agentId);
      return {
        id: s.id,
        name: s.displayName,
        agentId,
        skills,
        defSteps: def?.steps || [],
      };
    });
  });

  function stageOf(id: string): Stage | undefined {
    return stages.value.find((s) => s.id === id);
  }

  async function loadStageFlows() {
    stageFlowsLoading.value = true;
    try {
      const ids = ['goal', 'path', 'teaching', 'profile', 'simulation'];
      const details: Record<string, (StageDetailLike & { writable?: boolean }) | null> = {};
      await Promise.allSettled(ids.map(async (id) => {
        const res = await adminFieldRoutingsApi.getStageDetail(id);
        details[id] = (res.data?.data as (StageDetailLike & { writable?: boolean })) || null;
      }));
      stageDetailsById.value = details;
      const names = Object.fromEntries(stages.value.map((s) => [s.id, s.name]));
      const out: Record<string, StageFlow> = {};
      let meta: Array<{ id: string; label: string; hint: string }> = [];
      for (const id of ids) {
        const detail = details[id];
        if (!detail) continue;
        if (!meta.length && detail.promptRoleMeta?.length) {
          meta = detail.promptRoleMeta;
        }
        const def = defById.value.get(`${id}-agent`);
        out[id] = buildStageFlow(
          id,
          detail,
          details,
          (def?.steps || []) as DefStepLike[],
          names,
          def?.variableGraph || {},
        );
      }
      promptRoleMeta.value = meta;
      stageFlowById.value = out;
    } finally {
      stageFlowsLoading.value = false;
    }
  }

  async function loadStages() {
    try {
      const res = await adminFieldRoutingsApi.getStages();
      const loadedStages = res.data?.data?.stages || [];
      if (loadedStages.length) {
        stageList.value = loadedStages;
        if (!loadedStages.some((s: { id: string }) => s.id === active.value)) {
          active.value = loadedStages[0].id;
        }
      }
    // eslint-disable-next-line local/no-silent-empty-catch -- 端点不可用时由拓扑 Agent 节点派生
    } catch {
      stageList.value = [];
    } finally {
      void loadStageFlows();
    }
  }

  const gateOverview = ref<GateTelemetryOverview | null>(null);
  async function loadGateTelemetry() {
    try {
      const res = await adminFieldRoutingsApi.getGateTelemetry();
      gateOverview.value = (res.data?.data as GateTelemetryOverview) || null;
    } catch {
      gateOverview.value = null;
    }
  }

  function gateSummaryOf(stageId: string) {
    return gateOverview.value?.byStage?.[stageId] || null;
  }

  return {
    defsLoaded,
    orchDefs,
    defById,
    loadDefinitions,
    driftReport,
    driftFailed,
    driftCount,
    driftFieldIds,
    loadDrift,
    goHealthDrift,
    stageList,
    stages,
    stageOf,
    loadStages,
    stageFlowById,
    stageFlowsLoading,
    stageDetailsById,
    promptRoleMeta,
    loadStageFlows,
    lineageEntries,
    loadLineage,
    gateOverview,
    loadGateTelemetry,
    gateSummaryOf,
  };
}
