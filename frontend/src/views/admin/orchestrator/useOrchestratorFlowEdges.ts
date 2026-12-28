import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue';
import type { StageFlow } from '../dataFlow';
import { TOPO_HOT, type FlowEdge, type OrchPane, type Stage } from './orchestratorFormatters';

export function useOrchestratorFlowEdges(options: {
  pane: Ref<OrchPane>;
  stages: ComputedRef<Stage[]>;
  stageFlowById: Ref<Record<string, StageFlow>>;
}) {
  const { pane, stages, stageFlowById } = options;

  const topoHover = ref('');
  function topoHot(key: string) {
    const hot = TOPO_HOT[topoHover.value];
    return !hot || hot.includes(key);
  }

  const diagramRef = ref<HTMLElement | null>(null);
  const diagramSize = ref({ w: 1020, h: 520 });
  const flowEdges = ref<FlowEdge[]>([]);
  const labeledEdges = computed(() => flowEdges.value.filter((e) => e.label && e.lx != null && e.ly != null));
  let diagramResizeObs: ResizeObserver | null = null;

  function edgeHot(e: FlowEdge): boolean {
    if (!topoHover.value) return false;
    return e.key === topoHover.value || e.nodes.includes(topoHover.value);
  }

  function computeFlowEdges() {
    const root = diagramRef.value;
    if (!root || pane.value !== 'overview') return;
    const rr = root.getBoundingClientRect();
    if (!rr.width || !rr.height) return;
    diagramSize.value = { w: Math.round(rr.width), h: Math.round(rr.height) };

    const boxOf = (name: string) => {
      const el = root.querySelector<HTMLElement>(`[data-flow-node="${name}"]`);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        left: r.left - rr.left,
        right: r.right - rr.left,
        top: r.top - rr.top,
        bottom: r.bottom - rr.top,
        w: r.width,
        h: r.height,
        cx: r.left - rr.left + r.width / 2,
        cy: r.top - rr.top + r.height / 2,
      };
    };

    const start = boxOf('start');
    const goal = boxOf('goal');
    const path = boxOf('path');
    const teaching = boxOf('teaching');
    const sim = boxOf('simulation');
    const profile = boxOf('profile');

    const clampX = (x: number, min: number, max: number) => Math.max(min, Math.min(max, x));
    const orthoPath = (x1: number, y1: number, x2: number, y2: number, midY: number) => {
      if (Math.abs(x2 - x1) <= 10) return `M ${x1} ${y1} L ${x2} ${y2}`;
      const dirY = y2 >= y1 ? 1 : -1;
      const dirX = x2 >= x1 ? 1 : -1;
      const r = Math.min(8, Math.abs(x2 - x1) / 2, Math.abs(midY - y1) / 2, Math.abs(y2 - midY) / 2);
      return [
        `M ${x1} ${y1}`,
        `L ${x1} ${midY - dirY * r}`,
        `Q ${x1} ${midY} ${x1 + dirX * r} ${midY}`,
        `L ${x2 - dirX * r} ${midY}`,
        `Q ${x2} ${midY} ${x2} ${midY + dirY * r}`,
        `L ${x2} ${y2}`,
      ].join(' ');
    };

    const zoneEl = root.querySelector<HTMLElement>('.orch-zone--core');
    const zoneBottom = zoneEl ? zoneEl.getBoundingClientRect().bottom - rr.top : (goal?.bottom ?? 0);

    const edges: FlowEdge[] = [];
    if (start && goal) {
      edges.push({
        id: 'start-goal',
        key: 'start-goal',
        nodes: ['start', 'goal'],
        kind: 'start',
        d: `M ${start.right} ${start.cy} L ${goal.left - 6} ${goal.cy}`,
      });
    }
    if (goal && path) {
      edges.push({
        id: 'goal-path',
        key: 'edge:goal-path',
        nodes: ['goal', 'path'],
        kind: 'trunk',
        d: `M ${goal.right} ${goal.cy} L ${path.left - 6} ${path.cy}`,
      });
    }
    if (path && teaching) {
      edges.push({
        id: 'path-teaching',
        key: 'edge:path-teaching',
        nodes: ['path', 'teaching'],
        kind: 'trunk',
        d: `M ${path.right} ${path.cy} L ${teaching.left - 6} ${teaching.cy}`,
      });
    }
    if (profile) {
      const laneMidY = (zoneBottom + profile.top) / 2;
      if (goal) {
        const x1 = clampX(goal.cx, profile.left + 32, profile.right - 32);
        const y1 = goal.bottom;
        const y2 = profile.top - 6;
        edges.push({
          id: 'goal-profile',
          key: 'goal-profile',
          nodes: ['goal', 'profile'],
          kind: 'base',
          sx: x1,
          sy: y1,
          d: orthoPath(x1, y1, x1, y2, laneMidY),
          label: '沉淀画像',
          lx: x1,
          ly: laneMidY,
        });
      }
      if (path) {
        const x2 = clampX(path.cx, profile.left + 32, profile.right - 32);
        const y1 = profile.top;
        const y2 = path.bottom + 6;
        edges.push({
          id: 'profile-path',
          key: 'profile-path',
          nodes: ['profile', 'path'],
          kind: 'base',
          sx: x2,
          sy: y1,
          d: orthoPath(x2, y1, x2, y2, laneMidY),
          label: '反哺调优',
          lx: x2,
          ly: laneMidY,
        });
      }
      if (teaching) {
        const x1 = teaching.cx - 32;
        const y1 = teaching.bottom;
        const x2 = Math.max(path ? path.cx + 120 : profile.right - 36, profile.right - 36);
        const y2 = profile.top - 6;
        const upperY = zoneBottom + 26;
        edges.push({
          id: 'teaching-profile',
          key: 'teaching-profile',
          nodes: ['teaching', 'profile'],
          kind: 'base',
          sx: x1,
          sy: y1,
          d: orthoPath(x1, y1, x2, y2, upperY),
          label: '沉淀 / 反哺',
          lx: (x1 + x2) / 2,
          ly: upperY,
        });
      }
    }
    if (sim && teaching) {
      const x1 = sim.cx;
      const y1 = sim.top;
      const x2 = teaching.cx + 32;
      const y2 = teaching.bottom + 6;
      const lowerY = sim.top - 26;
      edges.push({
        id: 'sim-teaching',
        key: 'sim-teaching',
        nodes: ['simulation', 'teaching'],
        kind: 'bypass',
        sx: x1,
        sy: y1,
        d: orthoPath(x1, y1, x2, y2, lowerY),
        label: '虚拟注入 · 评测',
        lx: (x1 + x2) / 2,
        ly: lowerY,
      });
    }
    flowEdges.value = edges;
  }

  function mountFlowEdgeObserver() {
    if (typeof ResizeObserver !== 'undefined') {
      diagramResizeObs = new ResizeObserver(() => {
        computeFlowEdges();
      });
      if (diagramRef.value) diagramResizeObs.observe(diagramRef.value);
    }
    void nextTick(computeFlowEdges);
  }

  function unmountFlowEdgeObserver() {
    diagramResizeObs?.disconnect();
    diagramResizeObs = null;
  }

  watch(
    [pane, stages, stageFlowById],
    () => {
      void nextTick(() => {
        if (diagramResizeObs && diagramRef.value) {
          diagramResizeObs.disconnect();
          diagramResizeObs.observe(diagramRef.value);
        }
        computeFlowEdges();
      });
    },
    { flush: 'post' },
  );

  return {
    topoHover,
    topoHot,
    diagramRef,
    diagramSize,
    flowEdges,
    labeledEdges,
    edgeHot,
    computeFlowEdges,
    mountFlowEdgeObserver,
    unmountFlowEdgeObserver,
  };
}
