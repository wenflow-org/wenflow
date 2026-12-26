/**
 * 共享白板两态（2026-10-27）：一份 spec → 提问态 / 揭晓态。
 *
 * 验收点：
 *  1) 提问态必须把「答案位」挖空、把结论藏起来（不泄题）；
 *  2) 揭晓态必须与原始 spec 完全一致（学生答对后能看全）；
 *  3) 老师可见描述只能包含板上真实可见的内容，且明确标出空槽与未揭晓结论（图文不一致的根治点）；
 *  4) 没有留白的图直接以揭晓态上板（不制造假空槽）。
 */
import {
  deriveBoardFigure,
  openBoard,
  revealBoard,
  updateBoard,
  boardSpecForRender,
  boardFigureForRender,
  describeBoardForTeacher,
  diffBoardStages,
  countBoardSlots,
  isDegenerateFirstBoard,
  studentVisibleBoard,
  markSupersededBoardFigures,
  BOARD_CONTEXT_AUTHORITY_BOUNDARY,
  BOARD_VISUAL_SUMMARY_LABEL,
} from '../board-state';
import { projectMessagesForClient } from '../teaching-checkpoint';

const splitCompare = {
  kind: 'split-compare',
  spec: {
    title: '配速换算',
    left: { head: '你的走法', tone: 'warn', rows: [{ label: '60 ÷ 400 = 0.15' }, { label: '0.15 分钟/千米' }] },
    right: { head: '正确做法', tone: 'ok', rows: [{ label: '1 ÷ 0.4 = 2.5' }, { label: '2.5 分钟/千米' }] },
    delta: { label: '分叉在第一步：先换算', at: 1 },
  },
};

const conceptMap = {
  kind: 'concept-map',
  spec: {
    title: '光合作用',
    nodes: [{ id: 'a', label: '光反应' }, { id: 'b', label: '暗反应' }],
    edges: [{ from: 'a', to: 'b', label: '供给 ATP' }],
    takeaway: '光反应造能量，暗反应用能量',
  },
};

const stateStrip = {
  kind: 'state-strip',
  spec: {
    title: '三次握手',
    frames: [
      { label: 'SYN', items: ['客户端 SYN_SENT'] },
      { label: 'ACK', items: ['双方 ESTABLISHED'] },
    ],
  },
};

const cartesian = {
  kind: 'cartesian-plot',
  spec: {
    x: { min: 0, max: 4, label: 't/s' },
    y: { min: 0, max: 10, label: 'v' },
    series: [{ name: 'v=2.5t', form: 'linear', k: 2.5, b: 0 }],
    marks: [{ at: [2, 5], label: 't=2s, v=5' }],
    guides: [{ axis: 'y', at: 5, label: 'v=5' }],
  },
};

const noBlank = {
  kind: 'quadrant',
  spec: { title: '优先级', colLabels: ['紧急', '不紧急'], rowLabels: [{ label: '重要' }, { label: '不重要' }], cells: [{ title: '马上做' }] },
};

/**
 * position-line 的归一化契约与其余图型不同：axis/marks/spans 在顶层，不在 spec。
 * 2026-11-25 账号 123 睡眠课实证：只读 spec 会把板面压成 {placeholder:'none'}，
 * 老师照常指着「板上那条纵轴」讲，学生看到的是空板。
 */
const positionLine = {
  engine: 'svg',
  kind: 'position-line',
  palette: 'indigo',
  axis: { label: '时间', min: 0, max: 6, ticks: [0, 1, 2, 3, 4, 5, 6] },
  marks: [
    { at: 0, label: '23:00 W' },
    { at: 3, label: '00:30 N3' },
  ],
  spans: [{ from: 3, to: 3.5, label: 'N3 连续两格' }],
  caption: '23:00—06:00 分期曲线',
};

describe('board-state：两态构造', () => {
  it('position-line：顶层 axis/marks/spans 必须进板面（不能只剩 placeholder）', () => {
    const f = deriveBoardFigure(positionLine, { conceal: 'takeaway' });
    expect((f.fullSpec.marks as Array<{ label: string }>).map((m) => m.label)).toEqual(['23:00 W', '00:30 N3']);
    expect((f.maskedSpec.marks as Array<{ label: string }>).map((m) => m.label)).toEqual(['23:00 W', '00:30 N3']);
    expect((f.maskedSpec.axis as { label: string }).label).toBe('时间');
    expect((f.maskedSpec.spans as Array<{ label: string }>)[0].label).toBe('N3 连续两格');
  });

  it('split-compare：右栏答案挖空、delta 藏起、左栏事实保留', () => {
    const f = deriveBoardFigure(splitCompare);
    const right = (f.maskedSpec.right as { rows: Array<{ label: string }> }).rows.map((r) => r.label);
    const left = (f.maskedSpec.left as { rows: Array<{ label: string }> }).rows.map((r) => r.label);
    expect(left[0]).toContain('60 ÷ 400');
    expect(right.every((l: string) => l === '？')).toBe(true);
    // 结论整条从提问态撤掉（只留一个 ? 的横幅没有信息量），揭晓时由 fullSpec 补回
    expect(f.maskedSpec.delta).toBeUndefined();
    expect((f.fullSpec.delta as { label: string }).label).toBe('分叉在第一步：先换算');
    expect(f.hiddenTakeaway).toBe('分叉在第一步：先换算');
    expect(f.slots).toBeGreaterThan(0);
    expect(f.stage).toBe('setup');
  });

  it('concept-map：关系名挖空、takeaway 从提问态移除但记录为揭晓项', () => {
    const f = deriveBoardFigure(conceptMap);
    expect((f.maskedSpec.edges as Array<{ label: string }>)[0].label).toBe('？');
    expect(f.maskedSpec.takeaway).toBeUndefined();
    expect(f.hiddenTakeaway).toContain('光反应造能量');
    // 节点是骨架，必须保留
    expect((f.maskedSpec.nodes as Array<{ label: string }>).map((n) => n.label)).toEqual(['光反应', '暗反应']);
  });

  it('state-strip：帧名保留、帧内状态挖空', () => {
    const f = deriveBoardFigure(stateStrip);
    const frames = f.maskedSpec.frames as Array<{ label: string; items: string[] }>;
    expect(frames.map((x) => x.label)).toEqual(['SYN', 'ACK']);
    expect(frames[0].items).toEqual(['？']);
  });

  it('cartesian：点标签与带数值的辅助线挖空，曲线保留', () => {
    const f = deriveBoardFigure(cartesian);
    expect((f.maskedSpec.marks as Array<{ label: string }>)[0].label).toBe('？');
    expect((f.maskedSpec.guides as Array<{ label: string }>)[0].label).not.toMatch(/5/);
    expect((f.maskedSpec.series as Array<{ name: string }>)[0].name).toBe('v=2.5t');
  });

  it('提问态撤掉所有副标注（模型会把结论写进 sub），揭晓态补回', () => {
    const withSub = {
      kind: 'split-compare',
      spec: {
        left: { head: '你的走法', rows: [{ label: '60 ÷ 400 = 0.15', sub: '秒没换成分钟' }] },
        right: { head: '正确做法', rows: [{ label: '1 ÷ 0.4 = 2.5', sub: '先换算' }] },
      },
    };
    const f = deriveBoardFigure(withSub);
    expect((f.maskedSpec.left as { rows: Array<{ sub?: string }> }).rows[0].sub).toBeUndefined();
    expect((f.maskedSpec.right as { rows: Array<{ sub?: string }> }).rows[0].sub).toBeUndefined();
    expect((f.fullSpec.left as { rows: Array<{ sub?: string }> }).rows[0].sub).toBe('秒没换成分钟');
  });

  it('没有留白的图型：以揭晓态上板（不制造假空槽）', () => {
    const f = deriveBoardFigure(noBlank);
    expect(f.slots).toBe(0);
    const board = openBoard('t1', noBlank);
    expect(board.figure!.stage).toBe('revealed');
  });

  it('揭晓态与原始 spec 完全一致（学生答对后能看全）', () => {
    const board = openBoard('t1', conceptMap);
    const revealed = revealBoard(board, '关系补上了');
    const spec = boardSpecForRender(revealed) as unknown as { edges: Array<{ label: string }>; takeaway: string };
    expect(spec.edges[0].label).toBe('供给 ATP');
    expect(spec.takeaway).toContain('光反应造能量');
    expect(revealed.lastReveal!.summary).toBe('关系补上了');
  });
});

describe('board-state：老师可见描述（图文不一致的根治点）', () => {
  it('提问态描述只含可见内容，空槽标出，结论标未揭晓', () => {
    const board = openBoard('t1', splitCompare);
    const text = describeBoardForTeacher(board);
    expect(text).toContain('提问态');
    expect(text).toContain('空槽');
    expect(text).toContain('60 ÷ 400');          // 左栏事实可见
    expect(text).not.toContain('1 ÷ 0.4');        // 右栏答案不可见
    expect(text).toContain('未揭晓');
    expect(text).not.toContain('分叉在第一步');    // 结论不可见
  });

  it('揭晓态描述把答案与结论都放出来', () => {
    const board = revealBoard(openBoard('t1', splitCompare));
    const text = describeBoardForTeacher(board);
    expect(text).toContain('已揭晓');
    expect(text).toContain('1 ÷ 0.4');
    expect(text).toContain('分叉在第一步');
  });

  it('无板时返回可渲染的空态描述（不假设图）', () => {
    const text = describeBoardForTeacher({ taskId: 't', figure: null, revision: 0 });
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain('暂无板书');
  });

  it('两态差异能量化「揭晓时补了什么」', () => {
    const diff = diffBoardStages(deriveBoardFigure(splitCompare));
    const paths = diff.map((d) => d.path);
    expect(paths.some((p) => p.includes('right.rows'))).toBe(true);
    expect(paths).toContain('takeaway');
    expect(diff.find((d) => d.path === 'takeaway')!.after).toContain('分叉在第一步');
  });

  it('槽位计数：只数真正的空槽，不数普通问号文案', () => {
    expect(countBoardSlots({ a: '？', b: '为什么？' })).toBe(1);
    expect(countBoardSlots({ a: '？', b: '?' })).toBe(2);
  });
});

describe('board-state：渲染出口', () => {
  it('提问态下发 maskedSpec，揭晓态下发 fullSpec', () => {
    const board = openBoard('t1', conceptMap);
    expect((boardSpecForRender(board) as unknown as { edges: Array<{ label: string }> }).edges[0].label).toBe('？');
    const revealed = revealBoard(board);
    expect((boardSpecForRender(revealed) as unknown as { edges: Array<{ label: string }> }).edges[0].label).toBe('供给 ATP');
    expect(boardFigureForRender(revealed)!.kind).toBe('concept-map');
  });
});

/**
 * 减负口径（2026-10-27 用户定调）：白板不是做题区。
 *
 * 验收点：
 *  1) none / takeaway 两档必须把材料、步骤、副标注完整上板（0 个问号）；
 *  2) takeaway 只藏结论句——那是「老师问、学生说」的部分，也是唯一还算泄题的东西；
 *  3) 每种口径的老师描述都要换成对应规则，不能还留着「不要替学生补空槽」这种做题区指令。
 */
describe('board-state：减负模式（conceal）', () => {
  const withSubs = {
    kind: 'split-compare',
    spec: {
      title: '配速换算',
      left: {
        head: '直接除',
        tone: 'warn',
        rows: [
          { label: '60 ÷ 400 = 0.15', sub: '秒除以米，单位没换' },
          { label: '读成 0.15 分钟/千米', sub: '把秒当分钟' },
        ],
      },
      right: {
        head: '先换单位',
        tone: 'ok',
        rows: [
          { label: '400 m = 0.4 km', sub: '先把米换成千米' },
          { label: '1 ÷ 0.4 = 2.5', sub: '分钟/千米' },
        ],
      },
      delta: { label: '分叉在第二步：单位', at: 2 },
    },
  };

  it('none：材料、副标注、结论全部上板，0 个空槽', () => {
    const f = deriveBoardFigure(withSubs, { conceal: 'none' });
    expect(f.conceal).toBe('none');
    expect(f.slots).toBe(0);
    expect(f.stage).toBe('revealed');
    expect((f.maskedSpec.left as { rows: Array<{ sub?: string }> }).rows[0].sub).toBe('秒除以米，单位没换');
    expect((f.maskedSpec.delta as { label: string }).label).toContain('分叉在第二步');
    expect(f.hiddenTakeaway).toBeNull();
    expect(JSON.stringify(f.maskedSpec)).not.toContain('？');
  });

  it('takeaway：材料与副标注照发，只把结论句留在对话里', () => {
    const f = deriveBoardFigure(withSubs, { conceal: 'takeaway' });
    expect((f.maskedSpec.left as { rows: Array<{ sub?: string }> }).rows[1].sub).toBe('把秒当分钟');
    expect(f.maskedSpec.delta).toBeUndefined();
    expect(f.hiddenTakeaway).toContain('分叉在第二步');
    expect(JSON.stringify(f.maskedSpec)).not.toContain('？');
  });

  it('full：仍是旧口径（挖答案位 + 撤副标注 + 藏结论），不受本次改动影响', () => {
    const f = deriveBoardFigure(withSubs, { conceal: 'full' });
    expect((f.maskedSpec.right as { rows: Array<{ label: string }> }).rows[0].label).toBe('？');
    expect((f.maskedSpec.left as { rows: Array<{ sub?: string }> }).rows[0].sub).toBeUndefined();
    expect(f.slots).toBe(2);
    expect(f.stage).toBe('setup');
  });

  it('老师描述：减负口径按 conceal 与板面数据收敛', () => {
    const none = describeBoardForTeacher(openBoard('t', withSubs, { conceal: 'none' }));
    expect(none).toContain('完整板书');
    expect(none).not.toContain('空槽待学生补');
    expect(none).toContain('分叉在第二步');

    const takeaway = describeBoardForTeacher(openBoard('t', withSubs, { conceal: 'takeaway' }));
    expect(takeaway).toContain('未上板');
    expect(takeaway).not.toContain('分叉在第二步');
  });

  it('下发 spec：none 发完整、takeaway 发无结论的完整、full 按阶段发', () => {
    const none = boardSpecForRender(openBoard('t', withSubs, { conceal: 'none' }))!;
    expect((none.delta as { label: string }).label).toContain('分叉');
    const take = boardSpecForRender(openBoard('t', withSubs, { conceal: 'takeaway' }))!;
    expect(take.delta).toBeUndefined();
    expect((take.left as { rows: Array<{ sub?: string }> }).rows[0].sub).toBeDefined();
    const full = boardSpecForRender(openBoard('t', withSubs, { conceal: 'full' }))!;
    expect((full.right as { rows: Array<{ label: string }> }).rows[0].label).toBe('？');
  });

  it('换板：同结构换新数据，版本递增且沿用原口径', () => {
    const board = openBoard('t', withSubs, { conceal: 'takeaway' });
    const next = updateBoard(board, {
      kind: 'split-compare',
      spec: {
        ...withSubs.spec,
        title: '配速换算（800 m 4 min）',
        left: { ...withSubs.spec.left, rows: [{ label: '240 ÷ 800 = 0.3' }] },
      },
    });
    expect(next.revision).toBe(board.revision + 1);
    expect(next.figure!.conceal).toBe('takeaway');
    expect((next.figure!.maskedSpec.left as { rows: Array<{ label: string }> }).rows[0].label).toBe('240 ÷ 800 = 0.3');
    expect(next.figure!.maskedSpec.delta).toBeUndefined();
  });
});

/**
 * 首版空壳矩阵守卫（2026-11-02 真实课堂实测）
 *
 * 现场：首课白板是 6 行 × 3 列矩阵，18 格全部 tone:'hit'（hit = 学生已标出），
 * 图例「✓ 已标出」。学生一项都还没标，看到的是一屏勾，读不出任何内容。
 */
describe('isDegenerateFirstBoard：首版全 hit 矩阵不摆', () => {
  const matrixSpec = (cells: Array<{ r: number; c: number; tone: string }>) => ({
    kind: 'matrix',
    spec: {
      title: '6 个句子的时间标志词与动作性质',
      rowLabels: ['already', 'since 2020', 'yesterday', 'last week', 'now', 'for three years'],
      colLabels: ['时间标志词', '动作性质', '例句'],
      cells,
    },
  });
  const fullHit = () => {
    const cells: Array<{ r: number; c: number; tone: string }> = [];
    for (let r = 0; r < 6; r += 1) for (let c = 0; c < 3; c += 1) cells.push({ r, c, tone: 'hit' });
    return cells;
  };

  it('首版 18 格全 hit → 判为空壳', () => {
    const board = openBoard('t1', matrixSpec(fullHit()));
    expect(board.revision).toBe(1);
    expect(isDegenerateFirstBoard(board)).toBe(true);
  });

  it('首版有留白（部分 hit / 有 miss）→ 正常摆板', () => {
    const cells = fullHit();
    cells[0] = { r: 0, c: 0, tone: 'miss' };
    expect(isDegenerateFirstBoard(openBoard('t1', matrixSpec(cells)))).toBe(false);
  });

  it('非首版（revision > 1）全 hit → 允许（全部识别完的复盘板合法）', () => {
    const first = openBoard('t1', matrixSpec(fullHit()));
    const second = { ...first, revision: 2 };
    expect(isDegenerateFirstBoard(second)).toBe(false);
  });

  it('非矩阵板不受影响', () => {
    expect(isDegenerateFirstBoard(openBoard('t1', splitCompare))).toBe(false);
  });
});


describe('studentVisibleBoard（全流程 VL）', () => {
  it('只返回学生可见的 maskedSpec，不泄露 fullSpec/答案', () => {
    const board = openBoard('t1', conceptMap);
    const visible = studentVisibleBoard(board);
    expect(visible).toMatchObject({ kind: 'concept-map', revision: board.revision });
    expect(JSON.stringify(visible)).not.toContain('光反应造能量');
    expect(JSON.stringify(visible)).not.toContain('takeaway');
  });

  it('首版空壳矩阵（永不下发）返回 null', () => {
    const degenerate = openBoard('t1', {
      kind: 'matrix',
      spec: { rows: [{ label: '已全标' }], cols: [{ label: 'A' }], cells: [[{ text: 'x' }]] },
    });
    if (isDegenerateFirstBoard(degenerate)) expect(studentVisibleBoard(degenerate)).toBeNull();
  });

  it('没有白板时返回 null', () => {
    expect(studentVisibleBoard(null)).toBeNull();
    expect(studentVisibleBoard({ taskId: 't1', figure: null, revision: 0 })).toBeNull();
  });

  it('传入答案源时，未揭晓先挖空；揭晓后放行', () => {
    const board = openBoard('t1', conceptMap);
    const hidden = studentVisibleBoard(board, {
      answerSource: { expectedKeywords: ['光反应'] },
      revealAnswers: false,
    });
    expect((hidden!.spec.nodes as Array<{ label: string }>)[0].label).toBe('?');
    expect((hidden!.spec.nodes as Array<{ label: string }>)[1].label).toBe('暗反应');

    const revealed = studentVisibleBoard(board, {
      answerSource: { expectedKeywords: ['光反应'] },
      revealAnswers: true,
    });
    expect((revealed!.spec.nodes as Array<{ label: string }>)[0].label).toBe('光反应');
  });
});

describe('markSupersededBoardFigures（旧板作废只加标记，不删快照）', () => {
  const boardFigure = (revision: number) => ({
    kind: 'visual-canvas',
    board: true,
    boardRevision: revision,
    spec: { title: `v${revision}` },
  });

  it('给低于最新 revision 的板加 supersededBy，最新版不动', () => {
    const messages = [
      { role: 'assistant', content: '第一版', figures: [boardFigure(1)] },
      { role: 'user', content: '嗯' },
      { role: 'assistant', content: '第二版', figures: [boardFigure(2)] },
      { role: 'assistant', content: '第七版', figures: [boardFigure(7)] },
    ];
    const out = markSupersededBoardFigures(messages);
    expect((out[0].figures as Array<{ supersededBy?: number; spec: { title: string } }>)[0].supersededBy).toBe(7);
    expect((out[2].figures as Array<{ supersededBy?: number }>)[0].supersededBy).toBe(7);
    expect((out[3].figures as Array<{ supersededBy?: number }>)[0].supersededBy).toBeUndefined();
    // 快照正文不能丢：审计要看到当时真实渲染的内容
    expect((out[0].figures as Array<{ spec: { title: string } }>)[0].spec.title).toBe('v1');
    // 入参不被原地修改
    expect((messages[0].figures as Array<{ supersededBy?: number }>)[0].supersededBy).toBeUndefined();
  });

  it('一次性配图（无 board 标记）不参与作废', () => {
    const messages = [
      { role: 'assistant', content: '补充图', figures: [{ kind: 'split-compare', spec: {} }] },
      { role: 'assistant', content: '板', figures: [boardFigure(3)] },
    ];
    const out = markSupersededBoardFigures(messages);
    expect((out[0].figures as Array<{ supersededBy?: number }>)[0].supersededBy).toBeUndefined();
  });

  it('没有 boardRevision 时保持原样', () => {
    const messages = [{ role: 'assistant', content: 'x', figures: [{ kind: 'matrix', board: true, spec: {} }] }];
    expect(markSupersededBoardFigures(messages)[0].figures).toEqual(messages[0].figures);
  });
});

describe('boardContext 权威边界（2026-12-11 SSOT 事故）', () => {
  it('描述里明确写：只负责视觉/编号，学科事实以 material/verifiedFacts/推导为准', () => {
    const board = openBoard('t1', {
      kind: 'visual-canvas',
      spec: { title: '主元列', visualSummary: '五列角色条，第1、3列标主元', html: '<div></div>' },
    });
    const text = describeBoardForTeacher(board);
    // 引用生产常量：锁「这一行确实被下发」，不逐字锁中文文案（措辞评审交给离线 Judge）。
    expect(BOARD_CONTEXT_AUTHORITY_BOUNDARY.length).toBeGreaterThan(40);
    expect(text).toContain(BOARD_CONTEXT_AUTHORITY_BOUNDARY);
    expect(text).toContain(BOARD_VISUAL_SUMMARY_LABEL);
    // 真源字段名属于接口契约（改名必须同步），不是可自由润色的提示词文案。
    expect(text).toContain('taskMaterial');
    expect(text).toContain('verifiedFacts');
  });
});

describe('projectMessagesForClient：客户端出口带 supersededBy', () => {
  it('旧板标记透传到客户端投影，且剥离调试信封', () => {
    // 投影会在旧板上动态加 supersededBy；输入类型显式声明该可选字段，断言才有正确读数。
    const messages: Array<{
      role: string;
      content: string;
      promptDebug?: { secret: boolean };
      figures?: Array<{ board: boolean; boardRevision: number; spec: { title: string }; supersededBy?: number }>;
    }> = [
      { role: 'assistant', content: 'v1', promptDebug: { secret: true }, figures: [{ board: true, boardRevision: 1, spec: { title: 'v1' } }] },
      { role: 'assistant', content: 'v4', figures: [{ board: true, boardRevision: 4, spec: { title: 'v4' } }] },
    ];
    const out = projectMessagesForClient(messages);
    expect(out[0].promptDebug).toBeUndefined();
    expect(out[0].figures?.[0].supersededBy).toBe(4);
    expect(out[0].figures?.[0].spec.title).toBe('v1');
    expect(out[1].figures?.[0].supersededBy).toBeUndefined();
  });

  it('2026-12-24：消息里的 typed 板书快照按当前渲染器重算 html（存量旧 html 不再把「误解 m-1」/回合号/第三人称摘要下发给学员），非 typed 图原样', () => {
    const storedSpec = {
      title: '板',
      html: '<div class="old">误解 m-1 · T6 「学生给出三条同时成立的失效条件」</div>',
      knowledgeCanvas: {
        schema: 'knowledge-canvas/v1',
        title: '板',
        kcRefs: [{ kcId: 'kc-1a', truthCardVersion: 'truthCard/v1' }],
        skeleton: { kind: 'case-grid', id: 'sk-1', frozen: true },
        nodes: [{ id: 'n1', label: '把自陈当动因', role: 'misconception', status: 'refuted' }],
        edges: [],
        layers: { skeleton: true, boundary: false, misconception: true, evidence: true, tension: false },
        evidenceAnchors: [{ anchorId: 'ea:1', role: 'quote', status: 'view-only', evidenceId: 'dialogue:kc-1a:6:0', turn: 6, kcId: 'kc-1a', kcName: '归因', quote: '学生给出三条同时成立的失效条件' }],
        misconceptions: [{ id: 'm-1', status: 'refuted', evidenceIds: [] }],
        patchSeq: 3,
      },
    };
    const messages = [
      { role: 'assistant', content: 'v1', figures: [{ board: true, boardRevision: 1, spec: storedSpec }] },
      { role: 'assistant', content: '别的图', figures: [{ board: false, boardRevision: 2, spec: { title: '别的图', html: '<div>保留</div>' } }] },
    ];
    const out = projectMessagesForClient(messages as unknown as Array<Record<string, unknown>>);
    const firstFigures = out[0].figures as Array<{ spec: Record<string, unknown> }>;
    const html = String(firstFigures[0].spec.html);
    expect(html).toContain('把自陈当动因');
    expect(html).toContain('对应知识点「归因」');
    expect(html).not.toContain('误解 m-1');
    expect(html).not.toContain('学生给出三条同时成立的失效条件');
    expect(html).not.toMatch(/· T\d+/);
    const secondFigures = out[1].figures as Array<{ spec: Record<string, unknown> }>;
    expect(secondFigures[0].spec.html).toBe('<div>保留</div>');
    // 投影不改输入快照本身（读侧纯函数）
    expect(storedSpec.html).toContain('误解 m-1');
  });
});