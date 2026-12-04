/**
 * 课末题的结构口径（2026-12-04）：终检题看不到板书，只靠材料+对话会另推一套结构。
 * `describeBoardSchemaForTicket` 把板面标签与顺序压成一段逐字口径，供出题提示词照抄。
 */
import { describeBoardSchemaForTicket } from '../board-state';

describe('describeBoardSchemaForTicket', () => {
  it('matrix：列出列头与行标签，保留板面顺序', () => {
    expect(describeBoardSchemaForTicket({
      kind: 'matrix',
      spec: {
        title: '部门月度预算表',
        colLabels: ['序号', '费用项目', '明细', '金额'],
        rowLabels: ['1 办公用品', '3 差旅费'],
      },
    })).toBe(
      '本课板书是表格「部门月度预算表」；列（从左到右，逐字）= 序号 / 费用项目 / 明细 / 金额；行（从上到下，逐字）= 1 办公用品 / 3 差旅费',
    );
  });

  it('state-strip：按帧序输出步骤，供题干照抄', () => {
    expect(describeBoardSchemaForTicket({
      kind: 'state-strip',
      spec: {
        frames: [
          { label: '第1步 部门经理审批' },
          { label: '第2步 财务复核' },
        ],
      },
    })).toBe('本课板书是步骤条：顺序（逐字）= 第1步 部门经理审批 → 第2步 财务复核');
  });

  it('position-line：取时间轴刻度（axis 在 spec 顶层）', () => {
    expect(describeBoardSchemaForTicket({
      kind: 'position-line',
      spec: { axis: { ticks: [{ label: '解除日' }, { label: '2 年后' }] } },
    })).toBe('本课板书是时间轴：刻度（逐字）= 解除日 / 2 年后');
  });

  it('没有可抄的结构时返回 null（不伪造口径）', () => {
    expect(describeBoardSchemaForTicket(null)).toBeNull();
    expect(describeBoardSchemaForTicket({ kind: 'matrix', spec: {} })).toBeNull();
    expect(describeBoardSchemaForTicket({ kind: 'concept-map', spec: { nodes: [] } })).toBeNull();
  });
});
