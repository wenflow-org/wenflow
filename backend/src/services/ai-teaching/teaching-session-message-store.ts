/**
 * 教学会话消息子表存储（`teaching_session_messages`，大 JSON 增量化 #2）。
 *
 * 背景：teaching_sessions.messages 单列存整个消息数组，每回合整包 stringify
 * 写回（O(n) 写放大）。子表化后每回合 = INSERT 新增行（O(新增)）。
 *
 * 并发语义（替代旧「整包覆写」的 last-write-wins）：
 * - claimOperation 在水合后返回 `messagesBaseCount`（侧表行数 = 快照基线）；
 * - commitTeachingMessages 校验侧表当前行数 === 基线后仅 INSERT slice(baseCount)
 *   的新增消息，不一致抛 TeachingMessageBaseStaleError（仓储转 TEACHING_MESSAGE_BASE_STALE 冲突）。
 * - 伴学消息（appendPeerMessages）走「播种 + 直接 INSERT 行 + revision CAS」。
 *
 * 兼容（双读 + 惰性播种）：侧表有行即权威；旧会话回退解析 messages 列；
 * 首次写把列内容搬入侧表后置 null（原地回收）。
 */
import prisma from '../../config/database';
import type { TeachingSessionMessage } from './TeachingSessionRepository';

export interface TeachingMessageStoreClient {
  teaching_sessions: {
    findUnique(args: {
      where: { id: string };
      select: { messages: true };
    }): Promise<{ messages: string | null } | null>;
    update(args: { where: { id: string }; data: { messages: string | null } }): Promise<unknown>;
  };
  teaching_session_messages: {
    findMany(args: {
      where: { sessionId: string } | { sessionId: { in: string[] } };
      orderBy?: { id: 'asc' };
      take?: number;
      select: { id: true; payload?: true } | { sessionId: true; payload?: true };
    }): Promise<Array<{ id: number; payload?: string; sessionId?: string }>>;
    count(args: { where: { sessionId: string } }): Promise<number>;
    createMany(args: { data: Array<{ sessionId: string; payload: string }> }): Promise<unknown>;
  };
}

/** commit 基线与侧表行数不一致：快照漂移，调用方应按可重试冲突处理 */
export class TeachingMessageBaseStaleError extends Error {
  readonly code = 'TEACHING_MESSAGE_BASE_STALE';

  constructor(
    sessionId: string,
    readonly baseCount: number,
    readonly actualCount: number
  ) {
    super(`教学消息快照基线已变化（基线 ${baseCount}，侧表 ${actualCount}）: ${sessionId}`);
    this.name = 'TeachingMessageBaseStaleError';
  }
}

function parsePayload(payload: string): TeachingSessionMessage | null {
  try {
    const parsed = JSON.parse(payload);
    return parsed && typeof parsed === 'object' ? parsed as TeachingSessionMessage : null;
  } catch {
    return null;
  }
}

function toRows(sessionId: string, messages: TeachingSessionMessage[]) {
  return (messages || [])
    .filter((message) => message && typeof message === 'object')
    .map((message) => ({ sessionId, payload: JSON.stringify(message) }));
}

/** 侧表无行（旧会话）时回退解析 messages 列；解析失败按空处理 */
function parseLegacyColumn(raw: string | null | undefined): TeachingSessionMessage[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === 'object') : [];
  } catch {
    return [];
  }
}

/**
 * 读会话全部消息：侧表有行即权威；否则返回 null（调用方回退使用已解析的列内容）。
 */
export async function loadTeachingMessages(
  sessionId: string,
  db: TeachingMessageStoreClient = prisma as unknown as TeachingMessageStoreClient
): Promise<TeachingSessionMessage[] | null> {
  const rows = await db.teaching_session_messages.findMany({
    where: { sessionId },
    orderBy: { id: 'asc' },
    select: { id: true, payload: true }
  });
  if (rows.length === 0) return null;
  return rows
    .map((row) => parsePayload(String(row.payload ?? '')))
    .filter((message): message is TeachingSessionMessage => message !== null);
}

/**
 * 带侧表行 id 的学员消息读点（P2 transfer:evidence 的 quote 必须能回链到原消息）。
 * 与 loadTeachingMessages 同源：只读侧表，不回退旧大列；旧会话无侧表行时返回空数组，
 * 调用方据此跳过 quote 取证，绝不合成 messageId。
 */
export interface TeachingMessageWithId {
  id: number;
  role: TeachingSessionMessage['role'];
  content: string;
  timestamp: string;
}

export async function loadTeachingMessagesWithIds(
  sessionId: string,
  db: TeachingMessageStoreClient = prisma as unknown as TeachingMessageStoreClient
): Promise<TeachingMessageWithId[]> {
  const rows = await db.teaching_session_messages.findMany({
    where: { sessionId },
    orderBy: { id: 'asc' },
    select: { id: true, payload: true },
  });
  const out: TeachingMessageWithId[] = [];
  for (const row of rows) {
    const message = parsePayload(String(row.payload ?? ''));
    if (!message || typeof message.content !== 'string') continue;
    out.push({
      id: row.id,
      role: message.role,
      content: message.content,
      timestamp: typeof message.timestamp === 'string' ? message.timestamp : '',
    });
  }
  return out;
}

/**
 * 批量读多个会话的权威消息（侧表有行即内容；无行 → null，调用方按旧列/无消息回退）。
 * 供「列裁剪后仍需消息内容」的读点（行为画像/反馈/学习状态时长估算）一次性取数，
 * 替代逐会话 select { messages: true } 直读热表大列（该列均摊 499KB/行，2026-10-01 实测）。
 */
export async function loadTeachingMessagesForIds(
  sessionIds: string[],
  db: TeachingMessageStoreClient = prisma as unknown as TeachingMessageStoreClient
): Promise<Map<string, TeachingSessionMessage[] | null>> {
  const result = new Map<string, TeachingSessionMessage[] | null>();
  if (sessionIds.length === 0) return result;
  const rows = await db.teaching_session_messages.findMany({
    where: { sessionId: { in: sessionIds } },
    orderBy: { id: 'asc' },
    select: { sessionId: true, payload: true },
  });
  for (const id of sessionIds) result.set(id, null);
  for (const row of rows) {
    const message = parsePayload(String(row.payload ?? ''));
    // 手写的 client 类型没把 select 与返回列关联：这里查了 sessionId，运行时必有；缺失时原本也会因查不到桶而被丢弃
    if (!message || row.sessionId === undefined) continue;
    const list = result.get(row.sessionId);
    if (list === null) result.set(row.sessionId, [message]);
    else list?.push(message);
  }
  return result;
}

/**
 * 就地水合仓储记录的 messages 字段：侧表有行 → 覆写为权威内容；旧会话不动。
 * getById 等单会话读点必须调用（claim 的快照基线取自此）；列表读点可用
 * 「messages 为空才水合」的懒规则省查询。
 */
export async function hydrateTeachingSessionMessages(
  // record.messages 进来时是热表旧列的原值（JSON 文本或空），水合后被就地覆写成解析好的数组
  record: { id: string; messages: TeachingSessionMessage[] | string | null },
  db: TeachingMessageStoreClient = prisma as unknown as TeachingMessageStoreClient
): Promise<void> {
  const messages = await loadTeachingMessages(record.id, db);
  if (messages !== null) record.messages = messages;
}

/**
 * 惰性播种：侧表无行且列有内容 → 列搬入侧表并置 null（同调用方事务内执行时原子）。
 * 返回播种前侧表是否已有行。
 */
export async function ensureTeachingMessagesSeeded(
  sessionId: string,
  db: TeachingMessageStoreClient = prisma as unknown as TeachingMessageStoreClient
): Promise<boolean> {
  const existing = await db.teaching_session_messages.findMany({
    where: { sessionId },
    take: 1,
    select: { id: true }
  });
  if (existing.length > 0) return true;
  const session = await db.teaching_sessions.findUnique({ where: { id: sessionId }, select: { messages: true } });
  if (!session) throw new Error('会话不存在');
  const legacy = parseLegacyColumn(session.messages);
  if (legacy.length > 0) {
    await db.teaching_session_messages.createMany({ data: toRows(sessionId, legacy) });
    // 播种成功即冻结旧列并原地回收（读已切侧表）
    await db.teaching_sessions.update({ where: { id: sessionId }, data: { messages: null } });
  }
  return false;
}

/**
 * 回合提交（增量落库）：校验基线后仅 INSERT 新增消息，返回新增条数。
 * fullMessages 为「快照 + 本轮新增」的全量数组；基线不一致按快照漂移拒绝。
 * 必须在调用方事务内执行（与行 CAS/revision 递增同事务）。
 */
export async function commitTeachingMessages(
  sessionId: string,
  baseCount: number,
  fullMessages: TeachingSessionMessage[],
  db: TeachingMessageStoreClient = prisma as unknown as TeachingMessageStoreClient
): Promise<number> {
  if (!Number.isInteger(baseCount) || baseCount < 0) {
    throw new TeachingMessageBaseStaleError(sessionId, baseCount, -1);
  }
  await ensureTeachingMessagesSeeded(sessionId, db);
  const actual = await db.teaching_session_messages.count({ where: { sessionId } });
  if (actual !== baseCount || fullMessages.length < baseCount) {
    throw new TeachingMessageBaseStaleError(sessionId, baseCount, actual);
  }
  const additions = toRows(sessionId, fullMessages.slice(baseCount));
  if (additions.length > 0) {
    await db.teaching_session_messages.createMany({ data: additions });
  }
  return additions.length;
}

/** 伴学等「直接追加给定消息」路径：播种后 INSERT（并发防护由调用方 revision CAS 承担） */
export async function appendTeachingMessages(
  sessionId: string,
  messages: TeachingSessionMessage[],
  db: TeachingMessageStoreClient = prisma as unknown as TeachingMessageStoreClient
): Promise<void> {
  const rows = toRows(sessionId, messages);
  if (rows.length === 0) return;
  await ensureTeachingMessagesSeeded(sessionId, db);
  await db.teaching_session_messages.createMany({ data: rows });
}
