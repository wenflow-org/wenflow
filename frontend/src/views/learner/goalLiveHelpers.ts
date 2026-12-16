// 目标规划会话的纯辅助逻辑（从 useGoalLive.ts 抽出，控制单文件体积棘轮）。
import type { GoalConversationEnvelope } from '@/api/goalConversation';

const INVALID_PATTERN = /^(?:待确认|待收集|未知|尚未(?:确定|提供)?|不确定|暂无|没有发现|未提供|unknown|n\/?a)[\s。.!！?？]*$/i;

export function pickText(...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === 'string') {
      const t = c.trim();
      if (t && !INVALID_PATTERN.test(t)) return t;
    }
  }
  return '';
}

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
