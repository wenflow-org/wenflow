import type { TeachingImage, TeachingSessionMessage } from './TeachingSessionRepository';
import { withoutPeerSideChat } from './teaching-main-transcript';

// 压缩窗口默认 1M token（百万上下文模型按 80% = 800k token 触发）；
// 保留最近 12 条、按 4 条块对齐；均可用 env 覆盖。
const DEFAULT_CONTEXT_WINDOW_TOKENS = Number(process.env.TEACHING_CONTEXT_WINDOW_TOKENS || 1_000_000);
const DEFAULT_COMPRESSION_TRIGGER_RATIO = Number(process.env.TEACHING_CONTEXT_COMPRESSION_RATIO || 0.8);
const DEFAULT_RECENT_MESSAGES_TO_KEEP = Number(process.env.TEACHING_CONTEXT_RECENT_MESSAGES || 12);
const DEFAULT_COMPACTION_BLOCK_SIZE = Math.max(1, Number(process.env.TEACHING_CONTEXT_COMPACTION_BLOCK_SIZE || 4));
/**
 * 单张课堂配图的 token 估算（#123）。**不能按 base64 字符数算**：data URL 动辄几十万字符
 * （÷4 ≈ 数万 token），会让估计值一步顶穿压缩阈值、把每节课都逼进压缩路径。
 * 视觉输入的计费按图片块折算（OpenAI 高细节档约 1k+ token 量级），这里取保守常数。
 */
const IMAGE_TOKEN_ESTIMATE = 1_000;

export interface TeachingCompressedMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** 课堂配图（#123）：随上下文进入模型；仅**最近窗口**内的消息保留（更早的折叠进摘要） */
  images?: TeachingImage[];
}

export interface TeachingContextCompressionResult {
  messages: TeachingCompressedMessage[];
  compressed: boolean;
  recap: string | null;
  estimatedTokens: number;
  triggerTokens: number;
}

const CJK_CHAR_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]/g;

/**
 * 中英文加权文本 token 估算：
 * - 中文/全角字符约 0.72 token/字（原 length/4 对中文低估约 2.9 倍，导致长课压缩几乎永不触发）
 * - 其余 ASCII/空白字符约 0.27 token/字
 */
export function estimateTextTokens(text: string): number {
  const normalized = text || '';
  if (!normalized) return 1;
  const cjkMatches = normalized.match(CJK_CHAR_RE);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const otherCount = normalized.length - cjkCount;
  return Math.max(1, Math.ceil(cjkCount * 0.72 + otherCount * 0.27));
}

function estimateMessageTokens(message: { content: string; images?: TeachingImage[] }): number {
  const normalized = message?.content || '';
  const textTokens = estimateTextTokens(normalized);
  const imageTokens = Array.isArray(message?.images) ? message.images.length * IMAGE_TOKEN_ESTIMATE : 0;
  return textTokens + imageTokens;
}

function estimateMessagesTokens(messages: Array<{ content: string; images?: TeachingImage[] }>): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message) + 6, 0);
}

function buildRecap(historicalMessages: TeachingSessionMessage[]): string {
  const mainMessages = withoutPeerSideChat(historicalMessages);
  const userMessages = mainMessages.filter((message) => message.role === 'user');
  const assistantMessages = mainMessages.filter((message) => message.role === 'assistant');
  const recentAnalyses = assistantMessages
    .map((message) => message.analysis as Record<string, unknown> | undefined)
    .filter((analysis): analysis is Record<string, unknown> => Boolean(analysis))
    .slice(-4);

  const confusionPoints = Array.from(new Set(
    recentAnalyses.flatMap((analysis) => Array.isArray(analysis.confusionPoints) ? analysis.confusionPoints.map(String) : [])
  )).slice(0, 5);

  const summaryParts = [
    `此前课堂已进行 ${mainMessages.length} 条历史消息。`,
    userMessages.length > 0 ? `学生已表达 ${userMessages.length} 次观点或问题。` : null,
    assistantMessages.length > 0 ? `教师已进行 ${assistantMessages.length} 次讲解或反馈。` : null,
    confusionPoints.length > 0 ? `历史高频困惑点：${confusionPoints.join('；')}。` : null,
  ].filter(Boolean);

  const highlights = mainMessages
    .filter((message) => message.role !== 'system')
    .slice(-6)
    .map((message) => `${message.role === 'user' ? '学生' : '教师'}：${message.content.replace(/\s+/g, ' ').slice(0, 120)}`);

  if (highlights.length > 0) {
    summaryParts.push(`历史关键片段：${highlights.join(' | ')}`);
  }

  return summaryParts.join(' ');
}

export class TeachingContextCompressionService {
  compress(messages: TeachingSessionMessage[]): TeachingContextCompressionResult {
    // 配图随消息进入模型上下文（#123）：教师能引用自己板书图里才有的信息。
    // 仅保留最近窗口内消息的配图——更早的消息本就折叠成摘要（摘要不含图）。
    const normalized: TeachingCompressedMessage[] = messages.map((message) => ({
      role: message.role,
      content: message.content,
      ...(Array.isArray(message.images) && message.images.length > 0
        ? { images: message.images.filter((image) => image?.url) }
        : {}),
    }));

    const estimatedTokens = estimateMessagesTokens(normalized);
    const triggerTokens = Math.floor(DEFAULT_CONTEXT_WINDOW_TOKENS * DEFAULT_COMPRESSION_TRIGGER_RATIO);

    if (estimatedTokens < triggerTokens || normalized.length <= DEFAULT_RECENT_MESSAGES_TO_KEEP + 2) {
      return {
        messages: normalized,
        compressed: false,
        recap: null,
        estimatedTokens,
        triggerTokens,
      };
    }

    // 分块对齐压缩：archiveCount 向下对齐到 DEFAULT_COMPACTION_BLOCK_SIZE 的整数倍，
    // 使历史摘要与前缀消息在连续 N 轮内保持逐字节稳定，避免每轮滑窗击穿 KV 前缀缓存。
    const rawArchiveCount = Math.max(0, messages.length - DEFAULT_RECENT_MESSAGES_TO_KEEP);
    const archiveCount = rawArchiveCount >= DEFAULT_COMPACTION_BLOCK_SIZE
      ? Math.floor(rawArchiveCount / DEFAULT_COMPACTION_BLOCK_SIZE) * DEFAULT_COMPACTION_BLOCK_SIZE
      : rawArchiveCount;
    const historicalMessages = messages.slice(0, archiveCount);
    const recentMessages = normalized.slice(archiveCount);
    const recap = buildRecap(historicalMessages);

    return {
      messages: [
        {
          role: 'system',
          content: `以下是课堂历史摘要，请将其视为已发生上下文而不是本轮要直接复述给学生的文本。${recap}`,
        },
        ...recentMessages,
      ],
      compressed: true,
      recap,
      estimatedTokens,
      triggerTokens,
    };
  }
}

export const teachingContextCompressionService = new TeachingContextCompressionService();
