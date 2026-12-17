// 目标规划会话的纯辅助逻辑（从 useGoalLive.ts 抽出，控制单文件体积棘轮）。
import type { GoalConversationEnvelope } from '@/api/goalConversation';

export { pickText } from '@/components/goal/goalUnderstanding';

export function classifyFailure(error: unknown): 'configuration' | 'transport' | 'timeout' | '' {
  const e = error as { serverError?: boolean; transport?: boolean; message?: string; response?: { data?: { error?: { message?: string } | string } } } | null;
  const body = e?.response?.data?.error;
  const serverMessage = e?.serverError ? e.message : typeof body === 'string' ? body : body?.message;
  // 该明确错误文本由现有模型路由透出；HTTP 500 / 普通 message 不足以证明配置缺失。
  if (serverMessage && /^(?:AI model is not configured|AI 模型尚未配置|未配置 AI 模型)[。.!！]?$/i.test(serverMessage.trim())) return 'configuration';
  if (!e?.serverError && !e?.response && (e?.transport || e?.message === '暂时无法连接服务，请稍后重试。')) return 'transport';
  return '';
}

export function isFailedEnvelope(env: GoalConversationEnvelope): boolean {
  const state = env.runtimeEnvelope?.businessState;
  return state?.status === 'failed' || state?.reason === 'STRUCTURED_OUTPUT_INVALID';
}
