// 统一 Axios 客户端工厂（审计 #7「API 双实例」整改：实例创建与响应拦截器单实现，语义差异经画像注入）
// 画像差异仅三类：成功解包形态（user=response.data / admin=原样）、请求头注入（user 注 Token）、
// 401 策略（user 静默刷新重试 / admin 受保护路径守卫重定向）。
// 其余（取消归一化、错误信封归一化、网络错误文案）为两实例共享的单套实现——后续改进自动双向生效。
import axios, { type AxiosError, type AxiosInstance, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';
import { setServerTimeZone } from './serverClock';

const isDev = import.meta.env.DEV;

// dev 固定 '/api' 走代理；prod 读 VITE_API_BASE_URL，缺省仍是 '/api'。
export function resolveApiBaseUrl(): string {
  return isDev ? '/api' : (import.meta.env.VITE_API_BASE_URL || '/api');
}

export interface ApiClientProfile {
  /** 普通请求超时；AI/LLM 类在调用点用 { timeout: AI_REQUEST_TIMEOUT } 覆盖 */
  timeout: number;
  /** 成功响应解包：user 侧历史契约返回 response.data；admin 侧原样 AxiosResponse（~150 方法消费形态不动） */
  unwrapResponse?: boolean;
  /** 请求头注入（user 侧：Bearer/投影 Token；admin 侧无——会话走 HttpOnly Cookie） */
  injectHeaders?: (config: InternalAxiosRequestConfig) => InternalAxiosRequestConfig;
  /** 401 端点豁免：凭证错误不应触发会话失效流程（user：登录/注册/验证；admin：登出） */
  isAuthEndpoint?: (url: string) => boolean;
  /**
   * 401 处理：返回重试成功的 response 则以它继续；返回 void 落到统一错误归一化拒绝。
   * user 侧：静默刷新（mutex 防并发）+ 原请求重试，失败跳登录；admin 侧：受保护路径守卫重定向。
   */
  handleUnauthorized?: (error: AxiosError) => Promise<AxiosResponse | void>;
  /**
   * 会话已失效的 403 处理（2026-12-05 视觉复核实锤）。
   *
   * 管理端会话被吊销/过期时，后端返回的是 **403**（admin.middleware.ts：`会话已吊销或过期`），
   * 不是 401。而拦截器此前只认 401，于是被踢下线的管理员会停在一个「页头还在、内容区全空」
   * 的页面上：不跳登录、无提示，只能自己发现再手点退出。
   * 这里给画像一个显式注入口——只有画像自己声明「这条 403 属于会话失效」才触发；
   * 普通权限类 403（无权访问某资源）仍原样抛给调用方，语义不被改写。
   */
  handleSessionRevoked?: (error: AxiosError) => Promise<AxiosResponse | void>;
}

export function createApiClient(profile: ApiClientProfile): AxiosInstance {
  const client = axios.create({
    baseURL: resolveApiBaseUrl(),
    timeout: profile.timeout,
    withCredentials: true,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
  });

  client.interceptors.request.use(
    (config) => {
      // FormData 上传（如 /materials 资料上传）：实例默认的 application/json 头会让 axios 在
      // transformRequest 里把 FormData 转成 JSON 体（formDataToJSON），后端 multer 收不到任何
      // 文件字段（症状：「没有收到文件」）。此处在进入 transformRequest 前移除该请求的
      // Content-Type，让浏览器自动补 multipart boundary；普通 JSON 请求不受影响
      // （axios 对对象体本就自动补 application/json，无需默认头）。
      if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
        const headers = config.headers as {
          setContentType?: (value: unknown) => unknown;
          'Content-Type'?: unknown;
        } | undefined;
        if (typeof headers?.setContentType === 'function') headers.setContentType(false);
        else if (headers) delete headers['Content-Type'];
      }
      return profile.injectHeaders ? profile.injectHeaders(config) : config;
    },
    (error) => Promise.reject(error),
  );

  client.interceptors.response.use(
    (response) => {
      /* 管理端统一时间显示：后端每个 /api 响应带 x-server-timezone（虚拟日中间件）。 */
      setServerTimeZone(response.headers?.['x-server-timezone']);
      return profile.unwrapResponse ? response.data : response;
    },
    async (error: AxiosError) => {
      // 取消（离页中止 / 用户停止生成）：归一化为可判定的 cancelled 标记
      if (axios.isCancel(error) || error.name === 'CanceledError' || error.name === 'AbortError') {
        return Promise.reject({ message: '请求已取消', cancelled: true });
      }

      if (error.response) {
        const { status, data } = error.response;
        setServerTimeZone(error.response.headers?.['x-server-timezone']);
        const url = typeof error.config?.url === 'string' ? error.config.url : '';

        // 401：非凭证错误端点且未重试过 → 交给画像策略（静默刷新重试 / 守卫重定向）
        if (
          status === 401
          && !(error.config as { _retry?: boolean } | undefined)?._retry
          && !(profile.isAuthEndpoint?.(url) ?? false)
        ) {
          const retried = profile.handleUnauthorized ? await profile.handleUnauthorized(error) : undefined;
          if (retried) return retried;
        }

        // 403 且画像判定为「会话已失效」→ 同上走会话清场流程。
        // 只认画像声明的那一种 403，其余权限类 403 保持原样（下面照常归一化抛出）。
        if (
          status === 403
          && !(error.config as { _retry?: boolean } | undefined)?._retry
          && !(profile.isAuthEndpoint?.(url) ?? false)
          && profile.handleSessionRevoked
        ) {
          const revoked = await profile.handleSessionRevoked(error);
          if (revoked) return revoked;
        }

        // 返回错误信息，保留完整 response 以便上层读取 422 恢复信封等结构化数据。
        // 兼容后端两种错误形态：{ error: { message } } 与 { error: "字符串" }（约 209 处历史端点）
        // responseType:'blob' 的下载请求（如管理端数据导出）失败时后端 JSON 错误体被包成 Blob，
        // 上面两条都读不到 → 退化成通用「请求失败」，运维看不到后端给的原因（审核 #178）。
        // 这里把 Blob 读回文本再解析一次；await 一次 text() 只在错误分支发生，不影响成功路径。
        let body: unknown = data;
        if (data instanceof Blob && data.type && data.type.includes('json')) {
          try { body = JSON.parse(await data.text()); } catch { body = data; }
        }
        const errBody = (body as { error?: { message?: string; details?: unknown } | string } | null)?.error;
        const errMessage = typeof errBody === 'string'
          ? errBody
          : errBody?.message || (body as { message?: string } | null)?.message || '请求失败';
        return Promise.reject({
          message: errMessage,
          status,
          details: typeof errBody === 'object' ? errBody?.details : undefined,
          response: error.response,
        });
      }

      // 网络错误
      if (error.code === 'ECONNABORTED') {
        return Promise.reject({ message: '请求超时，请稍后重试' });
      }
      return Promise.reject({ message: '暂时无法连接服务，请稍后重试。' });
    },
  );

  return client;
}
