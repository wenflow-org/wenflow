/**
 * Prompt Lab 路由层共享助手（P2 #8 路由减薄：从 prompt-lab.ts 拆出）。
 * 仅承载错误收口与参数校验等跨 handler 复用的小函数，不注册路由。
 */
import { BadRequestError } from '../core/app-error';
import { assertValidSkillId } from '../services/prompt-lab/manifest';

export function errorMessageForLog(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

// F-06：非法 skillId 属于客户端参数错误（400），且响应不得回显原始输入。
// 服务层 assertValidSkillId 抛普通 Error；这里收口成 BadRequestError，避免落到 500 + details 回显。
export function requireValidSkillId(value: unknown): string {
  try {
    return assertValidSkillId(value);
  } catch {
    throw new BadRequestError('skillId 非法：仅允许字母、数字和连字符');
  }
}
