import { getRequestContext } from '../../gateway/api-gateway/context';

/**
 * 补充材料同轮复调的进度事件（2026-11-23）：经请求级流式通道下发（路由翻译为 SSE
 * `progress` 事件），前端在「正在查阅外部资料：…」状态行提示。非流式/测试上下文无
 * streamRequest 时静默——进度提示永不影响主流程。
 */
export function emitSupplementProgress(stage: 'searching' | 'fusing' | 'reading-link', topic: string): void {
  try {
    getRequestContext()?.streamRequest?.onStream?.({ type: 'progress', stage, topic });
  } catch {
    // 进度事件失败不追责
  }
}

/**
 * 回合后段阶段提示（2026-12-24 走查）：回复已早发后，伴学与板书生成期间不再静默转圈。
 * stage 只给粗粒度阶段名（guarding/peer/board），不携带推理或正文；前端只替换单行状态文案，
 * 不阻塞 final 合并。非流式/测试无 streamRequest 时静默，异常永不影响回合。
 */
export function emitTeachingTurnProgress(stage: 'guarding' | 'peer' | 'board', topic = ''): void {
  try {
    getRequestContext()?.streamRequest?.onStream?.({ type: 'progress', stage, topic });
  } catch {
    // 进度事件失败不追责
  }
}
