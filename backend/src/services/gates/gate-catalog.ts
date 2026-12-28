import { isDecisionConfigured, isDecisionEnabled } from '../decision';
import { snapshotGateStats } from './telemetry';

export type GateStageId = 'goal' | 'path' | 'teaching' | 'profile';
/**
 * 门控目录类型（2026-12-16 语义对齐）：
 * - decision-gate：经统一判定层（systemone / chat 可选 provider）的语义判定；
 * - llm-judge：走主对话模型 rubric/结构化复核的 LLM 判定（不是 SystemOne 决策模型）；
 * - rerank-gate：交叉编码器/重排模型打分；
 * - code-gate：确定性代码硬闸。
 */
export type GateCatalogKind = 'code-gate' | 'decision-gate' | 'llm-judge' | 'rerank-gate';
export type GateRuntimeStatus = 'active' | 'idle' | 'disabled' | 'not-configured';

export interface GateCatalogEntry {
  id: string;
  stage: GateStageId;
  kind: GateCatalogKind;
  label: string;
  description: string;
}

export interface GateTelemetryItem extends GateCatalogEntry {
  status: GateRuntimeStatus;
  calls: number;
  fallbacks: number;
  avgLatencyMs: number;
}

export interface GateStageSummary {
  codeGates: number;
  decisionGates: number;
  calls: number;
  fallbacks: number;
}

export interface GateTelemetryOverview {
  decisionEnabled: boolean;
  decisionConfigured: boolean;
  gates: GateTelemetryItem[];
  byStage: Record<GateStageId, GateStageSummary>;
}

export const GATE_CATALOG: readonly GateCatalogEntry[] = [
  {
    id: 'goal-triage-decision',
    stage: 'goal',
    kind: 'decision-gate',
    label: '目标分诊裁判',
    description: '高置信度判定是否信息已足可进入方案，或需继续澄清。',
  },
  {
    id: 'response-triage-support-need-decision',
    stage: 'goal',
    kind: 'decision-gate',
    label: '响应分诊支持需求判定',
    description: '可选决策增强：判断除学习路径外是否需要情绪支持或现实条件转介（RESPONSE_TRIAGE_DECISION=1）。',
  },
  {
    id: 'goal-clarification-gate',
    stage: 'goal',
    kind: 'code-gate',
    label: '目标澄清硬闸',
    description: '确定性拦截未补齐真实问题/时间预算的过早提案。',
  },
  {
    // 2026-12-09：id 与发射点对齐（原写 path-topology-decision，代码 emit path-planning-topology-decision）
    id: 'path-planning-topology-decision',
    stage: 'path',
    kind: 'decision-gate',
    label: '路径拓扑分类',
    description: '判定路径适用 diagnostic / subject / builder 拓扑形态。',
  },
  {
    id: 'path-reviewer-dimensions-decision',
    stage: 'path',
    kind: 'decision-gate',
    label: '路径 CIDDP 评审',
    description: '对五维质量档位做快速分诊，全过则跳过重型审稿。',
  },
  {
    // 2026-12-09：id 与发射点对齐（原写 subtask-material-completeness-decision，代码 emit stage-material-completeness-decision）
    id: 'stage-material-completeness-decision',
    stage: 'path',
    kind: 'decision-gate',
    label: '子任务材料完整性',
    description: '判定子任务携带材料是否足以独立作答。',
  },
  {
    // 2026-12-09 补登：这三道资料门早已在发遥测，但一直不在目录里，健康面完全看不见。
    // 三者都在 path.coordinator 的资料编排链上，按「能不能用 / 是否切题 / 排哪一份」分工。
    id: 'material-quality',
    stage: 'path',
    kind: 'decision-gate',
    label: '资料可用性质检',
    description: '上传/抓取的资料是否成篇、是否切题、是否可被正文引用（不可用即不入库）。',
  },
  {
    id: 'material-fit',
    stage: 'path',
    kind: 'decision-gate',
    label: '资料与目标契合度',
    description: '判定资料是否匹配当前学习目标；默认 fail-closed（不契合即淘汰）。',
  },
  {
    id: 'material-selection-rank',
    stage: 'path',
    kind: 'decision-gate',
    label: '资料决策重排',
    description: '在词面短名单上用决策模型按目标相关性重排；未配置/异常退回词面序。',
  },
  {
    id: 'material-rerank',
    stage: 'path',
    // 2026-12-16：交叉编码器打分，不是 SystemOne 决策模型判定。
    kind: 'rerank-gate',
    label: '资料注入重排',
    description: '交叉编码器为「目标、资料」打分并重排注入顺序；未配置时 fail-open 全放行。',
  },
  {
    id: 'teaching-precheck',
    stage: 'teaching',
    kind: 'decision-gate',
    label: '课堂回合前置门控',
    description: '识别先别考、口头掌握、看不到图、索要答案与情绪挫败。',
  },
  {
    id: 'teaching-schema-hypothesis-decision',
    stage: 'teaching',
    kind: 'decision-gate',
    label: '假设推演结构变更判定',
    description: '回合提交后判定学员是否要求改变已定结构；回合前 precheck 已命中时直接复用。',
  },
  {
    id: 'teaching-argument-task-decision',
    stage: 'teaching',
    kind: 'decision-gate',
    label: '论证分类课判别',
    description: '可选决策增强：判定任务是否为句子归属/论证分类课（TEACHING_ARGUMENT_TASK_DECISION=1）。',
  },
  {
    id: 'teaching-precheck-arbiter',
    stage: 'teaching',
    kind: 'code-gate',
    label: '前置优先级仲裁器',
    description: '硬改 emitCheckpoint / 图文互锁 / mastered 锁并收敛单条主指令。',
  },
  {
    id: 'checkpoint-short-answer-decision',
    stage: 'teaching',
    // 2026-12-07 起生产判分走主对话模型 rubric 复核，不再是决策模型门。
    kind: 'llm-judge',
    label: '简答检查点复核',
    description: '对简答题做同义改写捞回与事实错误一票否决。',
  },
  {
    id: 'teaching-warmup-recall-decision',
    stage: 'teaching',
    kind: 'decision-gate',
    label: '温故回忆补判',
    description: '主模型漏填 warmupOutcomes 时补回 FSRS 回忆等级。',
  },
  {
    id: 'teaching-wrapup-metrics-decision',
    stage: 'teaching',
    kind: 'decision-gate',
    label: '课后指标分档',
    description: '对 sessionKtl / sessionLss / sessionLf 做离散分档。',
  },
  {
    id: 'checkpoint-code-judge',
    stage: 'teaching',
    kind: 'code-gate',
    label: '检查点代码裁决',
    description: '选择题按选项集合确定性判分；简答字面匹配已停用，改由 rubric 模型语义复核。',
  },
  {
    // 2026-12-09 补登：board-answer-leak 一直在发遥测，但目录里没有它。
    // 它是最能反映「出题轮把答案漏在板书/图上」的门，健康面缺它等于漏掉最关键的一类退化。
    id: 'board-spoiler',
    stage: 'teaching',
    kind: 'code-gate',
    label: '板书/配图答案泄漏防护',
    description: '出题轮从板书与图里挖掉命中答案的叶子；命中即计一次泄漏防护。',
  },
  {
    id: 'retention-probe-decision',
    stage: 'profile',
    // 复用课堂简答 rubric 复核（主对话模型），不是 SystemOne 决策模型判定。
    kind: 'llm-judge',
    label: '延迟保持探针判分',
    description: '简答型跨天保持探针走同一 rubric 语义复核，但在探针调用点独立记遥测（与课堂内检查点分开观测）。',
  },
  {
    id: 'concept-load-decision',
    stage: 'profile',
    kind: 'decision-gate',
    label: '概念负荷分类',
    description: '对新学概念的粒度、知识类型与难度带做批量分档。',
  },
  {
    id: 'kc-promotion-decision',
    stage: 'profile',
    kind: 'decision-gate',
    label: '用户 KC 升格判定',
    description: '课后结算判定误解/缺口是否真实断层、是否已被主干 KC 覆盖；apply 模式下挂别名或建补丁节点。',
  },
  {
    id: 'kc-promotion-code-gate',
    stage: 'profile',
    kind: 'code-gate',
    label: '用户 KC 升格硬闸',
    description: '按 addressed/复发次数/置信度预过滤；决策不可用时 fail-closed（hold）。',
  },
  {
    id: 'fsrs-scheduler',
    stage: 'profile',
    kind: 'code-gate',
    label: 'FSRS 记忆调度引擎',
    description: '确定性计算记忆稳定性、遗忘曲线与到期复习队列。',
  },
];

export interface GateTelemetryDeps {
  snapshotStats?: typeof snapshotGateStats;
  isDecisionEnabled?: () => boolean;
  isDecisionConfigured?: () => boolean;
}

export function getGateTelemetryOverview(deps: GateTelemetryDeps = {}): GateTelemetryOverview {
  const decisionEnabled = (deps.isDecisionEnabled ?? isDecisionEnabled)();
  const decisionConfigured = (deps.isDecisionConfigured ?? isDecisionConfigured)();
  const stats = (deps.snapshotStats ?? snapshotGateStats)();

  const byStage: Record<GateStageId, GateStageSummary> = {
    goal: { codeGates: 0, decisionGates: 0, calls: 0, fallbacks: 0 },
    path: { codeGates: 0, decisionGates: 0, calls: 0, fallbacks: 0 },
    teaching: { codeGates: 0, decisionGates: 0, calls: 0, fallbacks: 0 },
    profile: { codeGates: 0, decisionGates: 0, calls: 0, fallbacks: 0 },
  };

  const gates: GateTelemetryItem[] = GATE_CATALOG.map((entry) => {
    const raw = stats[entry.id];
    const calls = raw?.calls ?? 0;
    const fallbacks = raw?.fallbacks ?? 0;
    const avgLatencyMs = raw?.avgLatencyMs ?? 0;

    let status: GateRuntimeStatus;
    if (entry.kind === 'code-gate' || entry.kind === 'rerank-gate') {
      status = 'active';
    } else if (entry.kind === 'llm-judge') {
      status = calls > 0 ? 'active' : 'idle';
    } else if (!decisionEnabled) {
      status = 'disabled';
    } else if (!decisionConfigured) {
      status = 'not-configured';
    } else {
      status = calls > 0 ? 'active' : 'idle';
    }

    const bucket = byStage[entry.stage];
    if (entry.kind === 'decision-gate') bucket.decisionGates += 1;
    else bucket.codeGates += 1;
    bucket.calls += calls;
    bucket.fallbacks += fallbacks;

    return {
      ...entry,
      status,
      calls,
      fallbacks,
      avgLatencyMs,
    };
  });

  return {
    decisionEnabled,
    decisionConfigured,
    gates,
    byStage,
  };
}
