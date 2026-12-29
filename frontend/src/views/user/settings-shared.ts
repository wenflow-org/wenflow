/**
 * 设置页拆分行组件（UserApiConfigSection / UserMcpToolsSection）共用的
 * 表单常量、端点校验与错误文案归一化；只承载纯函数，不含状态与业务请求。
 */
export const SAVED_KEY_HINT = '已保存，留空继续使用';

/** 端点必须是以 http:// 或 https:// 开头的合法 URL */
export const isValidEndpoint = (endpoint: string): boolean => {
  if (!endpoint) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

type SettingsErrorShape = {
  response?: { data?: { error?: string | { message?: string } } };
  message?: string;
};

/** 与拆分前 Settings.vue 的 errorText 同口径：后端归一化错误体优先，其次 axios 原始错误体 */
export const settingsErrorText = (error: unknown, fallback = '未知错误'): string => {
  const e = error as SettingsErrorShape | null | undefined;
  const nested = e?.response?.data?.error;
  if (typeof nested === 'string') return nested || e?.message || fallback;
  return nested?.message || e?.message || fallback;
};
