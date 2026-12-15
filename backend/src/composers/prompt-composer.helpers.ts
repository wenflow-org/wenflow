/** prompt-composer 纯辅助函数（为控制主文件行数预算单独拆出）。 */

export function normalizeTokenUsage(usage: unknown) {
  if (!usage || typeof usage !== 'object') return null;
  const record = usage as Record<string, unknown>;
  return {
    prompt: Number.isFinite(Number(record.prompt_tokens)) ? Number(record.prompt_tokens) : undefined,
    completion: Number.isFinite(Number(record.completion_tokens)) ? Number(record.completion_tokens) : undefined,
    total: Number.isFinite(Number(record.total_tokens)) ? Number(record.total_tokens) : undefined,
  };
}

export function readErrorField(error: unknown, key: string): unknown {
  if (error === null || error === undefined) return undefined;
  if (typeof error !== 'object' && typeof error !== 'function') return undefined;
  return (error as Record<string, unknown>)[key];
}
