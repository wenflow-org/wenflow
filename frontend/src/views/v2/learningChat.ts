/**
 * 学习页会话消息域（V2LearningPage.vue 拆分）：消息形状与时间戳工具单源
 */
import type { TeachingFigurePayload } from '@/api/aiTeaching';

/** 教学配图（owner 口径：图片是一种特殊的文字）——内联在老师回复里的一张图，由一段文字描述生成。 */
export interface ChatImage {
  url: string;
  caption?: string | null;
  /** 生图用的文字描述（图 = 这段文字的渲染，可回溯） */
  prompt?: string;
  kind?: string | null;
}

/**
 * 课堂结构图（2026-09-27 双通道重构）——老师给的 mermaid 源码，前端确定性渲染。
 * 与 ChatImage 的本质区别：不是生成物而是代码——零乱码、图内可写中文标签、毫秒渲染。
 */
export interface TeachingDiagram {
  engine: string;
  code: string;
  caption?: string | null;
}

/**
 * 位置线图（2026-09-27 双通道重构 Scope B）——空间位置关系的确定性渲染载荷。
 * 形状单源在 API 层（TeachingFigurePayload），此处只按消息域命名别名，避免两处漂移。
 */
export type TeachingFigure = TeachingFigurePayload;

/** 教师补充材料（活的 path 批次 E）：上一轮学生问到主线之外的信息，老师请求采集的公开网络资料。 */
export interface ChatSupplement {
  materialId: string;
  title: string;
  topic: string;
  sourceUrl?: string | null;
  /** 页面发布时间（ISO，可空；2026-11-23 切口④）：Provider 给了才显示「发布于 X」，不拿抓取时间冒充。 */
  publishedAt?: string | null;
  excerpt: string;
}

export interface ChatMsg {
  role: 'ai' | 'user';
  text: string;
  time: string;
  failed?: boolean;
  /**
   * 半截消息（2026-12-05 课堂走查 P0）：学生点了「停止」，或流式在写到一半时被中断，
   * 气泡里留下的是人为截断的教师回复。它既不算「回答完毕」，也不该被当成新问题的起点——
   * 恢复时必须**原地覆盖重生成这一条**，而不是在后面再叠一条（实录：两条气泡连着复读同一个
   * 例子，前一条说「正好点到要害」、后一条改口「只说到一半」）。
   * 只是本地 UI 标记：服务端回合是原子提交，落库的教师消息要么完整、要么根本不存在。
   */
  incomplete?: boolean;
  confusion?: string[];
  /** 本轮老师临场附的教学配图（可选，内联在气泡里）。2026-09-27 扩散生图停用，仅历史消息会带。 */
  images?: ChatImage[];
  /** 课堂结构图（2026-09-27 双通道重构）——mermaid 源码，确定性渲染，内联在气泡里 */
  diagrams?: TeachingDiagram[];
  /** 位置线图（Scope B）——结构化数值域，确定性渲染成 SVG，内联在气泡里 */
  figures?: TeachingFigure[];
  /** 本轮送达的教师补充材料卡片（可选，气泡下方） */
  supplement?: ChatSupplement;
  /** 课堂阶段与建构段标记（用于阶段条点击回看定位） */
  phase?: import('@/api/aiTeaching').LessonPhaseName;
  segment?: number;
  id?: string;
}

export function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * 气泡时间标签（历史回填必须走这里，而不是 nowTime）。
 *
 * 优先用后端给的时间戳，只有拿不到时才退回浏览器当前时刻——课堂回填此前一律写 nowTime()，
 * 刷新一次所有历史消息都变成刷新那一刻的钟点，消息之间的真实间隔被抹平
 * （2026-10-31 用户走查 P1-2：7 条消息真实跨 42 分钟，刷新后全显示 05:09）。
 */
export function formatMsgTime(raw?: string): string {
  if (!raw) return nowTime();
  // 后端可能回 ISO；统一成 HH:mm
  const d = new Date(raw);
  if (!Number.isNaN(d.getTime()) && (raw.includes('T') || raw.includes('-'))) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  if (/^\d{1,2}:\d{2}/.test(raw)) return raw.slice(0, 5);
  return raw;
}

/**
 * 自动重发判定（#114）：只对「确定没送达」的错误重试。
 * - 传输层（无 status）→ 可重试
 * - 429 / 5xx → 可重试
 * - 已收到部分内容（partialStream）→ 不可重试：重发会让用户看到两段回复
 * - 业务失败（serverError，4xx）→ 不可重试
 */
export function isAutoRetryableSendError(err: unknown): boolean {
  const e = (err || {}) as { cancelled?: boolean; partialStream?: boolean; serverError?: boolean; status?: number; response?: { status?: number } };
  if (e.cancelled) return false;
  if (e.partialStream) return false;
  const status = typeof e.status === 'number' ? e.status : e.response?.status;
  if (typeof status === 'number') return status === 429 || status >= 500;
  if (e.serverError) return false;
  return true;
}
