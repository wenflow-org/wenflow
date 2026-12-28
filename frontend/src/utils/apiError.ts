/**
 * 统一 API / 运行期错误字段收窄工具（替代各处 `catch (err: any)`）。
 */
export interface ApiErrorInfo {
  status?: number;
  code?: string;
  message: string;
  data?: unknown;
  serverError?: boolean;
  transport?: boolean;
  cancelled?: boolean;
  finalization?: {
    revision?: number;
    lastErrorCode?: string;
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export function extractApiError(err: unknown, fallback = ''): ApiErrorInfo {
  const rec = asRecord(err);
  const response = asRecord(rec?.response);
  const responseData = asRecord(response?.data);
  const responseError = asRecord(responseData?.error);
  const finalizationRec = asRecord(rec?.finalization);

  const statusCandidate = rec?.status ?? response?.status;
  const status = typeof statusCandidate === 'number' && Number.isFinite(statusCandidate)
    ? statusCandidate
    : undefined;

  const codeCandidate = rec?.code ?? responseError?.code ?? finalizationRec?.lastErrorCode;
  const code = typeof codeCandidate === 'string' && codeCandidate ? codeCandidate : undefined;

  const msgCandidate =
    (typeof responseError?.message === 'string' && responseError.message)
    || (typeof responseData?.message === 'string' && responseData.message)
    || (err instanceof Error && err.message)
    || (typeof rec?.message === 'string' && rec.message)
    || fallback;

  const finalization = finalizationRec
    ? {
        revision: typeof finalizationRec.revision === 'number' ? finalizationRec.revision : undefined,
        lastErrorCode: typeof finalizationRec.lastErrorCode === 'string'
          ? finalizationRec.lastErrorCode
          : undefined,
      }
    : undefined;

  return {
    status,
    code,
    message: msgCandidate || '',
    data: responseData ?? rec?.data,
    serverError: rec?.serverError === true,
    transport: rec?.transport === true,
    cancelled: rec?.cancelled === true,
    finalization,
  };
}
