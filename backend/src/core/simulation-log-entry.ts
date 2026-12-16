/**
 * 虚拟会话日志条目（`virtual_sessions.logs` / `virtual_session_logs.payload`）。
 *
 * 2026-12-16 结构治理：从 `modules/virtual-lab/coordinators/simulation.types` 下沉到 core，
 * 供 `services/platform/virtual-session-log-store` 复用，避免 services 反向依赖 modules。
 * 原位置保留 type re-export，既有模块/测试引用不变。
 */
export interface SimulationLogPayload {
  [key: string]: unknown;
  welcomeMessage?: unknown;
  reply?: unknown;
  aiResponse?: unknown;
  currentTask?: unknown;
  currentMilestone?: unknown;
  emotion?: unknown;
  userVisible?: unknown;
  learnerState?: Record<string, unknown> | null;
  learnerFeedback?: Record<string, unknown> | null;
}

export interface SimulationLogEntry {
  timestamp: string;
  phase: 'virtual-reply' | 'virtual-leave' | 'goal-response' | 'stage-transition' | 'path-review' | 'path-replan' | 'path-replan-completed' | 'path-replan-guard' | 'path-regenerate' | 'path-enrichment-not-ready' | 'teaching-reply' | 'teaching-response' | 'teaching-start' | 'teaching-interrupted' | 'closure-attribution' | 'error';
  durationMs?: number;
  details: {
    input?: SimulationLogPayload;
    output?: SimulationLogPayload;
    error?: string;
  };
}
