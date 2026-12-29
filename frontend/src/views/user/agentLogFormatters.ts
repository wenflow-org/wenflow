/**
 * 调用日志（views/user/AgentLogs.vue）的静态字典与纯格式化/映射函数。
 *
 * 从 AgentLogs.vue 抽出以压页面行数；不持有响应式状态、不发请求。
 * 时间格式化使用原生 Date（本地时区），不再依赖 dayjs。
 */
import { formatWaited } from '../learner/learningPathProgress';

export interface AgentLogItem {
  id: string;
  agentId?: string;
  success?: boolean;
  durationMs?: number;
  tokensUsed?: number;
  error?: string | null;
  errorCode?: string | null;
  calledAt?: string;
  traceId?: string | null;
  sourceEntry?: string | null;
  callerAgent?: string | null;
  logSource?: string;
  /** 折叠会话组的代表调用真实 id（组 id 是合成键，详情接口只认真实 id） */
  repLogId?: string;
  /** 折叠会话组内的调用次数 / 明细（后端归并附带） */
  groupCount?: number;
  groupItems?: Array<{ id: string; agentId: string; calledAt: string; success?: boolean; durationMs?: number; errorCode?: string | null; phase?: string | null }>;
  /** 实际模型名（折叠会话由后端从组内网关 span 提取） */
  model?: string | null;
  input?: unknown;
  output?: unknown;
  metadata?: unknown;
}

export interface AgentLogQueryParams {
  page?: number;
  limit?: number;
  agentId?: string;
  capabilityType?: string;
  success?: boolean;
  includeSystem?: boolean;
  startDate?: string;
  endDate?: string;
  format?: 'json' | 'csv';
}

/* 筛选/分页下拉的选项表（2026-10-27 原生 select → MkSelect 自绘弹层）。
   文案与原 option 逐字一致；success 三态保留 undefined，不能归一成空串。 */
export const AGENT_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'skill:path-planning', label: '学习路径规划' },
  /* #218：下拉曾挂已废弃 id（teaching-agent / ai-teaching-agent / profile-learner-model-agent，
     线上 0 行），「Agent=AI 授课」恒空。改为 manifest 中的真实 id
     （skill:teaching-turn 是授课真实执行体）。 */
  { value: 'skill:teaching-turn', label: 'AI 授课' },
  { value: 'skill:profile-state-review', label: '学习状态复盘' }
];
export const CAPABILITY_OPTIONS = [
  { value: '', label: '全部' },
  { value: 'goal', label: '需求收集' },
  { value: 'path', label: '路径规划' },
  { value: 'teaching', label: '授课内容' },
  { value: 'tutoring', label: '辅导答疑' },
  /* 与 getCapabilityTypeLabel 的 profile 标签同词（能力列显示「学习者模型」），
     此前筛选项叫「学习画像更新」、表格里叫「学习者模型」，同一类两条名 */
  { value: 'profile', label: '学习者模型' },
  { value: 'system', label: '平台底层调用' }
];
export const SUCCESS_OPTIONS: Array<{ value: boolean | undefined; label: string }> = [
  { value: undefined, label: '全部' },
  { value: true, label: '成功' },
  { value: false, label: '失败' }
];
export const LIMIT_OPTIONS = [
  { value: 10, label: '10 条/页' },
  { value: 20, label: '20 条/页' },
  { value: 50, label: '50 条/页' },
  { value: 100, label: '100 条/页' }
];

/** 裸毫秒 → 人读时长（account/iphone/5）：统计卡 90272ms、详情 50622ms 直拼不可读。
    口径复用 v2/learningPathProgress.formatWaited（「1 分 30 秒 / 42 秒 / 1 小时 2 分」），
    异常值回退裸数加单位。 */
export function formatDuration(ms?: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '-';
  return formatWaited(ms) ?? `${ms}ms`;
}

/** Token 计数：空值统一 '-'（与时长/错误列同符号）；有值加千分位，0 是真实值不吞掉 */
export function formatTokenCount(value?: number | null): string {
  if (value == null || !Number.isFinite(value) || value < 0) return '-';
  return value.toLocaleString('en-US');
}

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 本地时间 YYYY-MM-DD HH:mm:ss；空值/无效时间返回 '-'（替代 dayjs，行为等价且带守卫） */
export function formatDate(date?: string | null): string {
  // 空值守卫：dayjs(undefined) 会返回当前时间，缺失时间戳应显示占位而非误导性的「现在」
  if (!date) return '-';
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** 导出文件名用的本地日期 YYYYMMDD（原 dayjs().format('YYYYMMDD')） */
export function formatExportDate(now: Date = new Date()): string {
  return `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
}

export function parseMetadata(metadata: unknown): Record<string, unknown> {
  if (!metadata) return {};
  if (typeof metadata === 'string') {
    try {
      return JSON.parse(metadata);
    } catch {
      return {};
    }
  }
  return metadata as Record<string, unknown>;
}

export function formatAgentId(logOrAgentId: string | AgentLogItem | null | undefined): string {
  const agentId = typeof logOrAgentId === 'string' ? logOrAgentId : logOrAgentId?.agentId;
  const metadata = typeof logOrAgentId === 'string' ? {} : parseMetadata(logOrAgentId?.metadata);

  if (!agentId || agentId === 'unknown') {
    const action = metadata.action as string | undefined;
    if (action) {
      return `平台底层调用(${action})`;
    }
    return '平台底层调用';
  }

  // 友好显示映射（agentId → 展示名）。
  // 来源说明：本页为用户侧执行日志，无现成 agent 清单 API 可复用；id 含
  // 历史/业务别名（ai-teaching-agent、ai-tutor 等）与 admin 注册表不同构，
  // 保持本地字典，仅作显示层映射（未命中时原样回退 agentId）。
  // #218：键以 manifest 真实 id 为准（skill:teaching-turn / skill:profile-learner-model 等），
  // 旧 id 保留只为兼容历史行。
  const agentNames: Record<string, string> = {
    'skill:goal-conversation': '目标对话',
    'goal-agent': '目标对话',
    'skill:path-planning': '学习路径规划',
    // 2026-11-04：路径生成编排器此前未收录，行内直接印内部 id「path-agent」
    'path-agent': '路径生成',
    // 2026-11-06 文案排查 §7：原展示名「阶段任务设计」含内部词「阶段任务」（门禁 R4），
    // 改为「课程阶段设计」——同一能力，用户可读且不再直出内部生成阶段名。
    'skill:path-task-design': '课程阶段设计',
    'skill:stage-designer': '课程阶段设计',
    'skill:path-reviewer': '路径评审',
    'skill:path-kc-mapping': '知识点映射', 'skill:final-alignment-reviewer': '最终导向对齐评审',
    'skill:kc-mapper': '知识点映射',
    'teaching-agent': 'AI 授课',
    'skill:teaching-turn': 'AI 授课',
    'skill:teaching-peer-reinforcement': '伴学补强',
    'skill:peer-reinforcement': '伴学补强',
    'skill:teaching-wrapup': '课后总结',
    'skill:session-wrapup': '课后总结',
    'skill:teaching-opening': '课堂开场',
    'skill:teaching-opening-generator': '课堂开场',
    // 2026-12-07：补齐 manifest 登记后同步显示名（此前 manifest 缺条目，用户任务列表会直出内部 id）
    'skill:teaching-exit-ticket': '课末终检题',
    'skill:teaching-retention-probe': '延迟保持探针',
    'skill:teaching-classroom-judge': '课堂质量独立评审',
    'skill:classroom-quality-judge': '课堂质量独立评审',
    'skill:emergent-kc-extract': '课堂涌现语义抽取', 'skill:emergent-kc-feed-gate': '课堂涌现候选语义门',
    'skill:teaching-board-design': '课堂板书',
    'skill:board-designer': '课堂板书',
    'ai-teaching-agent': 'AI 授课',
    'profile-agent': '学习者 Agent',
    'skill:profile-learner-model': '学习者模型',
    'skill:learner-model': '学习者模型',
    'skill:profile-lesson-enrich': '课后知识增强',
    'skill:lesson-knowledge-enricher': '课后知识增强',
    'skill:profile-adaptive-copy': '自适应引导文案',
    'skill:adaptive-guidance-copy': '自适应引导文案',
    'skill:profile-state-review': '学习状态复盘',
    'skill:learner-state-review': '学习状态复盘',
    'skill:profile-concept-consolidate': '概念归并',
    'skill:concept-consolidator': '概念归并',
    'skill:profile-concept-load': '概念负担评估',
    'skill:concept-load-estimator': '概念负担评估',
    'skill:teaching-replan-attribution': '重排归因',
    'skill:replan-attribution': '重排归因',
    'skill:profile-learning-predict': '学习表现预测',
    'skill:learning-predictor': '学习表现预测',
    'profile-learner-model-agent': '学习者模型',
    'ai-tutor': 'AI 辅导',
    'system-call': '平台底层调用'
  };

  return agentNames[agentId] || agentId;
}

export function getLogSourceLabel(log: AgentLogItem): string {
  if (log.logSource === 'business') {
    return '业务层';
  }

  if (log.logSource === 'runtime') {
    return '运行时';
  }

  if (log.logSource === 'infrastructure') {
    return '平台底层';
  }

  if (String(log.id || '').startsWith('acl_')) {
    return '业务层';
  }

  if (log.agentId === 'system-call' || log.agentId === 'unknown') {
    return '平台底层';
  }

  return '业务层';
}

export function getCapabilityType(agentId?: string): string {
  // agent → 能力类型映射（显示层字典，与上方 agentNames 同源；无 agent 清单 API，
  // 保持本地映射，未命中归为 system）。
  // #218：键与后端 capabilityType 派生分组对齐（manifest monitoringGroup），
  // 否则服务端按该能力筛出的行会在客户端二次过滤（displayLogs）时被丢掉，
  // 表现为「表里只剩几行、页脚总数却是几十条」。四个能力组须 100% 覆盖 manifest id。
  // tutoring 无对应 manifest agent，保留键仅为兼容历史行。
  const mapping: Record<string, string> = {
    'skill:goal-conversation': 'goal',
    'goal-agent': 'goal',
    'skill:path-planning': 'path',
    // 2026-11-04：path-agent 是路径生成编排器，此前未收录被归到 system，
    // 同一行来源标「业务层」、能力标「平台底层调用」自相矛盾（也与「隐藏底层调用」冲突）
    'skill:path-task-design': 'path',
    'skill:stage-designer': 'path',
    'skill:path-reviewer': 'path',
    'skill:path-kc-mapping': 'path', 'skill:final-alignment-reviewer': 'path',
    'skill:kc-mapper': 'path',
    'path-agent': 'path',
    'teaching-agent': 'teaching',
    'skill:teaching-turn': 'teaching',
    'skill:teaching-peer-reinforcement': 'teaching',
    'skill:peer-reinforcement': 'teaching',
    'skill:teaching-wrapup': 'teaching',
    'skill:session-wrapup': 'teaching',
    'skill:teaching-opening': 'teaching',
    'skill:teaching-opening-generator': 'teaching',
    'skill:teaching-exit-ticket': 'teaching',
    'skill:teaching-retention-probe': 'teaching',
    'skill:teaching-classroom-judge': 'teaching',
    'skill:classroom-quality-judge': 'teaching',
    'skill:teaching-board-design': 'teaching',
    'skill:board-designer': 'teaching',
    'ai-teaching-agent': 'teaching',
    'ai-tutor': 'tutoring',
    'profile-agent': 'profile',
    'skill:profile-learner-model': 'profile',
    'skill:learner-model': 'profile',
    'skill:profile-lesson-enrich': 'profile',
    'skill:lesson-knowledge-enricher': 'profile',
    'skill:profile-adaptive-copy': 'profile',
    'skill:adaptive-guidance-copy': 'profile',
    'skill:profile-state-review': 'profile',
    'skill:learner-state-review': 'profile',
    'skill:profile-concept-consolidate': 'profile',
    'skill:concept-consolidator': 'profile',
    'skill:profile-concept-load': 'profile',
    'skill:concept-load-estimator': 'profile',
    'skill:teaching-replan-attribution': 'teaching',
    'skill:replan-attribution': 'teaching',
    'skill:emergent-kc-extract': 'teaching', 'skill:emergent-kc-feed-gate': 'teaching',
    'skill:profile-learning-predict': 'profile',
    'skill:learning-predictor': 'profile',
    'profile-learner-model-agent': 'profile',
    'unknown': 'system',
    'system-call': 'system'
  };

  return mapping[agentId ?? ''] || 'system';
}

export function getCapabilityTypeLabel(agentId?: string): string {
  const labels: Record<string, string> = {
    goal: '需求收集',
    path: '路径规划',
    teaching: '授课内容',
    tutoring: '辅导答疑',
    tracking: '进度追踪',
    profile: '学习者模型',
    system: '平台底层调用'
  };

  return labels[getCapabilityType(agentId)] || '系统调用';
}

export function formatJson(json: unknown) {
  if (!json) return '';
  try {
    return JSON.stringify(typeof json === 'string' ? JSON.parse(json) : json, null, 2);
  } catch {
    return json;
  }
}

export function formatTextBlock(value: unknown): string {
  if (!value) {
    return '暂无';
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return '暂无';
    }

    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return trimmed;
    }
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

const MODEL_SOURCE_LABELS = { user: '用户 AI API', platform: '内置模型' } as const;

export function getModelSourceInfo(log: AgentLogItem | null) {
  const metadata = parseMetadata(log?.metadata);
  const usesUserProvider = !!metadata.usesUserProvider;
  const modelName = (typeof log?.model === 'string' ? log.model : '')
    || (typeof metadata.model === 'string' ? metadata.model : '')
    || '';
  const trimmedModelName = modelName.trim();
  const sourceLabel = usesUserProvider ? MODEL_SOURCE_LABELS.user : MODEL_SOURCE_LABELS.platform;

  return {
    usesUserProvider,
    label: sourceLabel,
    /* 表格「模型」列优先给实际模型名（如 deepseek-v4.1-flash）；日志未带模型时退回来源标签 */
    display: trimmedModelName || sourceLabel,
    providerName: metadata.providerName || 'platform-default',
    providerBaseUrl: metadata.providerBaseUrl || '-',
    providerId: metadata.providerId || 'platform-default'
  };
}

export const sourceBadgeClass = (log: AgentLogItem) =>
  getLogSourceLabel(log) === '平台底层' ? 'uc-badge--muted' : 'uc-badge--info';

export const toDiagnosticLog = (log: AgentLogItem) => ({
  id: log.id,
  agentId: log.agentId,
  agentLabel: formatAgentId(log.agentId),
  capabilityType: getCapabilityTypeLabel(log.agentId),
  success: log.success,
  durationMs: log.durationMs,
  tokensUsed: log.tokensUsed,
  error: log.error,
  calledAt: log.calledAt,
  modelSource: getModelSourceInfo(log),
  metadata: log.metadata
});

export function buildFeedbackPayload(log: AgentLogItem) {
  const metadata = parseMetadata(log?.metadata);
  return {
    copiedAt: new Date().toISOString(),
    version: 'v1',
    log: {
      id: log.id,
      agentId: log.agentId,
      agentLabel: formatAgentId(log),
      capabilityType: getCapabilityTypeLabel(log.agentId),
      success: log.success,
      durationMs: log.durationMs,
      tokensUsed: log.tokensUsed,
      error: log.error,
      errorCode: log.errorCode,
      calledAt: log.calledAt,
      traceId: log.traceId || metadata.traceId,
      sourceEntry: log.sourceEntry || metadata.sourceEntry,
      callerAgent: log.callerAgent || metadata.callerAgent,
      modelSource: getModelSourceInfo(log),
      inputPreview: formatTextBlock(log.input).slice(0, 1200),
      outputPreview: formatTextBlock(log.output).slice(0, 1200),
      metadata: {
        sessionId: metadata.sessionId,
        taskId: metadata.taskId,
        userId: metadata.userId,
        providerId: metadata.providerId,
        providerName: metadata.providerName,
        providerBaseUrl: metadata.providerBaseUrl,
        model: metadata.model,
        endpoint: metadata.endpoint,
      }
    }
  };
}
