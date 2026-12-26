import { describe, expect, it } from 'vitest';
import { countBoardUpdates, isBoardFigure, splitMessageFigures } from '../learningEvaluation/transcriptBoards';

describe('transcriptBoards：「白板更新」唯一口径（2026-12-24）', () => {
  it('只有 board === true 的 figure 才算白板；普通教学配图不算', () => {
    expect(isBoardFigure({ board: true, boardRevision: 1 })).toBe(true);
    expect(isBoardFigure({ kind: 'matrix', boardRevision: 1 })).toBe(false);
    expect(isBoardFigure({ board: false, kind: 'visual-canvas' })).toBe(false);
    expect(isBoardFigure(null)).toBe(false);
  });

  it('countBoardUpdates：按版本去重（同版重复快照只算一次），无 boardRevision 时按 spec 内容去重', () => {
    expect(countBoardUpdates([
      { board: true, boardRevision: 1 },
      { board: true, boardRevision: 1 },
      { board: true, boardRevision: 2 },
      { kind: 'matrix', boardRevision: 9 },
      null,
    ])).toBe(2);
    expect(countBoardUpdates([
      { board: true, spec: { title: 'A' } },
      { board: true, spec: { title: 'A' } },
      { board: true, spec: { title: 'B' } },
    ])).toBe(2);
    expect(countBoardUpdates([])).toBe(0);
    expect(countBoardUpdates(undefined)).toBe(0);
  });

  it('splitMessageFigures：白板版本与普通配图分开，供转录分别落标签', () => {
    const matrix = { kind: 'matrix', spec: {} };
    const rev1 = { board: true, boardRevision: 1, supersededBy: 2 };
    const rev2 = { board: true, boardRevision: 2 };
    const out = splitMessageFigures([matrix, null, rev1, rev2]);
    expect(out.inline).toEqual([matrix]);
    expect(out.boards).toEqual([rev1, rev2]);
    expect(splitMessageFigures(undefined)).toEqual({ inline: [], boards: [] });
  });
});
