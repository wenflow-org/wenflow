/**
 * 课堂回看「白板更新」的唯一口径（2026-12-24 走查）。
 *
 * 问题：卡头 transcriptBoardCount 数的是「有任一未作废 figure 或 diagram 的消息」，把普通教学配图
 * （matrix 等非白板图）也算成白板更新；而转录里的「白板更新」标签却挂在每条带任何 figure 的消息上。
 * 3-2 实测卡头「白板更新 2 次」、展开后 8 个标签，读起来两套数。
 *
 * 口径：白板 = `figure.board === true`（服务端 markSupersededBoardFigures 只给这类图标 boardRevision / supersededBy）。
 * - 卡头「白板更新 N 次」= 回看里出现的不同白板版本数（按 boardRevision 去重，缺省按 spec 内容去重）；
 * - 转录里只有白板图才挂「白板更新」标签，普通配图就画配图、不冒充白板更新。
 */
export interface TranscriptFigureLike {
  board?: boolean;
  boardRevision?: number;
  supersededBy?: number;
  kind?: string;
  spec?: unknown;
}

export function isBoardFigure(figure: TranscriptFigureLike | null | undefined): boolean {
  return figure?.board === true;
}

function boardVersionKey(figure: TranscriptFigureLike): string {
  if (typeof figure.boardRevision === 'number' && Number.isFinite(figure.boardRevision)) {
    return `r:${figure.boardRevision}`;
  }
  try {
    return `s:${JSON.stringify(figure.spec ?? null)}`;
  } catch {
    return 's:unknown';
  }
}

/** 不同白板版本数（同版本重复快照只算一次）；非白板配图不计入。 */
export function countBoardUpdates(figures: readonly (TranscriptFigureLike | null | undefined)[] | null | undefined): number {
  const keys = new Set<string>();
  for (const figure of figures || []) {
    if (!isBoardFigure(figure)) continue;
    keys.add(boardVersionKey(figure as TranscriptFigureLike));
  }
  return keys.size;
}

/** 一条消息里的图拆成「普通配图」与「白板版本」两组，供转录分别落标签。 */
export function splitMessageFigures<T extends TranscriptFigureLike>(
  figures: readonly (T | null | undefined)[] | null | undefined,
): { inline: T[]; boards: T[] } {
  const inline: T[] = [];
  const boards: T[] = [];
  for (const figure of figures || []) {
    if (!figure || typeof figure !== 'object') continue;
    if (isBoardFigure(figure)) boards.push(figure);
    else inline.push(figure);
  }
  return { inline, boards };
}
