/**
 * LearningEvaluationPage（当堂对话折叠）回归测试：
 * 2026-11-06 走查改为**默认整块折叠**（此前默认铺开最近两条）：用户进报告是看总结的，
 * 不是把聊天记录再读一遍；长讲解一条就几百字，底部模块仍然占掉小半屏。
 * 展开/收起可切换，且导出图片/打印前会临时全展开（导出的报告不能缺内容）；
 * 展开长报告超出单张 canvas 上限时，图片版退回摘要图并带说明（2026-12-16 按钮级走查）。
 * 数量只出现在卡头统计 Pill（「N 条对话 / 小测 N 道」），按钮只讲展开/收起
 * （2026-11-28 文案查重：按钮不再复读 Pill 的数字；历史上「47 条消息 / 展开 54 条」
 * 的双计数错位也因此结构上不可能再出现）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import LearningEvaluationPage from '../LearningEvaluationPage.vue';
import { toast } from '@/utils/toast';

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 't1', sessionId: 's1' } }),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() })
}));

const getSessionDetailMock = vi.hoisted(() => vi.fn());

vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { getSessionDetail: getSessionDetailMock }
}));

vi.mock('@/utils/api', () => ({
  default: { post: vi.fn(async () => ({ data: {} })) }
}));

vi.mock('@/utils/toast', () => ({
  toast: { success: vi.fn(), error: vi.fn() }
}));

vi.mock('@/utils/projection', () => ({
  isProjectionMode: vi.fn(() => false)
}));

vi.mock('@/components/CompletionCard.vue', () => ({
  /* messageCount 已随 2026-11-28 语义查重从 CompletionCard 撤除（消息数唯一归属地=回看卡统计 Pill），
     完成卡不再收该数，「同源」由下方 Pill 断言独立保证 */
  default: { template: '<div class="stub-completion" />' }
}));
vi.mock('@/components/learning/SessionFeedbackPanel.vue', () => ({ default: { template: '<div class="stub-feedback" />' } }));
vi.mock('@/components/TeachingFigure.vue', () => ({
  default: { props: ['figure'], template: '<div class="stub-figure" :data-kind="figure && figure.kind" />' }
}));
vi.mock('@/components/TeachingDiagram.vue', () => ({
  default: { props: ['code', 'caption'], template: '<div class="stub-diagram" />' }
}));

const html2canvasMock = vi.hoisted(() => vi.fn());
vi.mock('html2canvas-pro', () => ({ default: html2canvasMock }));

const messages = [
  { role: 'assistant', content: '第一条讲解', timestamp: '2026-09-23T02:51:00.000Z' },
  { role: 'user', content: '我准备好了', timestamp: '2026-09-23T02:55:00.000Z' },
  { role: 'assistant', content: '第二条讲解', timestamp: '2026-09-23T02:56:00.000Z' },
  { role: 'user', content: '这是我的判断', timestamp: '2026-09-23T03:00:00.000Z' },
  { role: 'assistant', content: '第三条讲解', timestamp: '2026-09-23T03:01:00.000Z' }
];

const detail = {
  status: 'completed',
  topic: '拆解一页乱版汇报稿的对齐关系',
  duration: 12,
  knowledgePoints: [],
  messages,
  wrapup: {
    status: 'ready',
    sources: { summary: 'ok', evaluation: 'ok' },
    summary: { topicSummary: '本节总结', knowledgeSummary: '', practiceAdvice: '', learningEvaluation: '' }
  }
};

async function mountReady() {
  const w = mount(LearningEvaluationPage);
  await flushPromises();
  return w;
}

describe('LearningEvaluationPage 当堂对话折叠', () => {
  beforeEach(() => {
    getSessionDetailMock.mockReset();
    getSessionDetailMock.mockResolvedValue(detail);
    html2canvasMock.mockReset();
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  it('默认整块折叠：一条都不渲染，只留标题行与展开入口', async () => {
    const w = await mountReady();
    expect(w.findAll('.evaluation-transcript-item').length).toBe(0);

    const toggle = w.find('.evaluation-transcript-toggle');
    expect(toggle.exists()).toBe(true);
    expect(toggle.text()).toContain('展开对话');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    /* 数量归卡头统计 Pill，按钮只讲动作（2026-11-28 文案查重）：同一数字不再出现两遍，
       历史上「47 条消息 / 展开 54 条」的双计数错位结构上不可能再出现 */
    expect(w.find('.evaluation-transcript-card__meta').exists()).toBe(false);
  });

  it('展开后按真实节点给课堂阶段锚点，并渲染说话人头像', async () => {
    const question = '哪一份表会错位？';
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      messages: [
        { role: 'assistant', content: '开场：先看列序。', timestamp: '2026-09-23T02:51:00.000Z' },
        { role: 'assistant', content: `板上摆出两份表。${question}`, timestamp: '2026-09-23T02:52:00.000Z', figures: [{ kind: 'matrix', boardRevision: 1, spec: {} }] },
        { role: 'user', content: '我的答案：A', timestamp: '2026-09-23T02:53:00.000Z' },
        { role: 'assistant', content: '对，A 就是错位的那一份。', timestamp: '2026-09-23T02:54:00.000Z' }
      ],
      state: {
        checkpointHistory: [
          { checkpointId: 'cp-stage', title: question, question, type: 'single_choice', options: [{ id: 'A', text: '第一份' }], selectedOptionIds: ['A'], passed: true, submittedAt: '2026-09-23T02:52:30.000Z' }
        ]
      }
    });
    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    expect(w.findAll('.evaluation-transcript-stage__label').map((s) => s.text())).toEqual(['开场', '白板出现', '课堂检查点', '完成']);
    expect(w.findAll('.evaluation-transcript-avatar').length).toBe(5);
    expect(w.find('.evaluation-transcript-avatar--assistant').text()).toBe('师');
    expect(w.find('.evaluation-transcript-avatar--user').text()).toBe('你');
    expect(w.find('.evaluation-transcript-avatar--checkpoint').text()).toBe('题');
  });

  it('回放伴学插话：assistant.peerMessage 挂在老师消息下，并标出「伴学」', async () => {
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      messages: [
        {
          role: 'assistant',
          content: '老师主文：先把每份表的列序对齐。',
          timestamp: '2026-09-23T02:51:00.000Z',
          peerTriggered: true,
          peerMessage: '伴学想和你掰扯一下：列名一样就不算错位吗？'
        }
      ]
    });
    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const peer = w.find('.evaluation-transcript-peer');
    expect(peer.exists()).toBe(true);
    expect(peer.find('.evaluation-transcript-peer__meta').text()).toContain('伴学');
    expect(peer.text()).toContain('列名一样就不算错位吗');
    expect(w.find('.evaluation-transcript-item').text()).toContain('老师主文');
  });

  it('伴学单人对话行不再冒充老师/学员：标成「伴学」并加 --peer 样式', async () => {
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      messages: [
        { role: 'user', content: '问你个问题', timestamp: '2026-09-23T02:51:00.000Z', peer: true },
        { role: 'assistant', content: '伴学的回答', timestamp: '2026-09-23T02:52:00.000Z', peer: true }
      ]
    });
    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const items = w.findAll('.evaluation-transcript-item');
    expect(items).toHaveLength(2);
    expect(items[0].classes()).toContain('evaluation-transcript-item--peer');
    expect(items[0].find('.evaluation-transcript-item__meta strong').text()).toBe('你 · 伴学');
    expect(items[1].find('.evaluation-transcript-item__meta strong').text()).toBe('伴学');
  });

  it('卡头统计 Pill 与时间线同源：小测回放卡也算一条，不再差 4 条', async () => {
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      state: {
        checkpointHistory: [
          { checkpointId: 'cp-1', title: '小测', question: '哪份表会错位？', type: 'single_choice', options: [], passed: true }
        ]
      }
    });
    const w = await mountReady();
    expect(w.find('.evaluation-transcript-card__stats').text()).toContain('6 条对话');
  });

  it('点击后在展开/收起之间切换，条目数随之变化', async () => {
    const w = await mountReady();
    const toggle = w.find('.evaluation-transcript-toggle');

    await toggle.trigger('click');
    expect(w.findAll('.evaluation-transcript-item').length).toBe(5);
    expect(w.find('.evaluation-transcript-toggle').text()).toContain('收起对话');
    expect(w.find('.evaluation-transcript-toggle').attributes('aria-expanded')).toBe('true');

    await w.find('.evaluation-transcript-toggle').trigger('click');
    expect(w.findAll('.evaluation-transcript-item').length).toBe(0);
    expect(w.find('.evaluation-transcript-toggle').text()).toContain('展开对话');
  });

  it('条目很少也保留展开开关（默认一律折叠，没有「预览条数」例外）', async () => {
    getSessionDetailMock.mockResolvedValue({ ...detail, messages: messages.slice(0, 2) });
    const w = await mountReady();
    expect(w.findAll('.evaluation-transcript-item').length).toBe(0);
    const toggle = w.find('.evaluation-transcript-toggle');
    expect(toggle.exists()).toBe(true);
    await toggle.trigger('click');
    expect(w.findAll('.evaluation-transcript-item').length).toBe(2);
  });

  it('带图消息内联回放课堂结构图与白板图（2026-11-04：此前只回放文字，图全丢）', async () => {
    const visualMessages = [
      { role: 'user', content: '我的回答', timestamp: '2026-09-23T02:55:00.000Z' },
      {
        role: 'assistant',
        content: '这条讲解，配对照图',
        timestamp: '2026-09-23T02:56:00.000Z',
        diagrams: [{ engine: 'mermaid', code: 'graph TD; A-->B' }],
        figures: [{ kind: 'compare', caption: '原问法 vs 改写后' }]
      }
    ];
    getSessionDetailMock.mockResolvedValue({ ...detail, messages: visualMessages });

    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const items = w.findAll('.evaluation-transcript-item');
    expect(items.length).toBe(2);
    // 图只挂在 assistant 带图消息内：白板图 + 结构图各一
    expect(items[1].findAll('.stub-figure').length).toBe(1);
    expect(items[1].find('.stub-figure').attributes('data-kind')).toBe('compare');
    expect(items[1].findAll('.stub-diagram').length).toBe(1);
    // 无图消息不渲染图节点
    expect(items[0].findAll('.stub-figure, .stub-diagram').length).toBe(0);
  });

  it('导出图片前临时展开全部消息，导出结束后恢复折叠态', async () => {
    const w = await mountReady();
    // jsdom 不能真下载 data: URL，替换掉锚点点击以免刷出 navigation 未实现的噪声
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    let itemsAtExport = -1;
    html2canvasMock.mockImplementation(async () => {
      itemsAtExport = w.findAll('.evaluation-transcript-item').length;
      return { toDataURL: () => 'data:image/png;base64,AAAA' };
    });

    await w.find('.evaluation-head__actions .btn-ghost').trigger('click');
    await flushPromises();
    anchorClick.mockRestore();

    expect(itemsAtExport).toBe(5);
    expect(w.findAll('.evaluation-transcript-item').length, '导出后回到折叠态').toBe(0);
  });

  it('长报告展开超出 canvas 上限：图片版折叠回看并带说明，导出后恢复折叠态', async () => {
    const w = await mountReady();
    const shell = w.find('.evaluation-shell').element as HTMLElement;
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    let itemsAtExport = -1;
    let noteAtExport = '';
    html2canvasMock.mockImplementation(async () => {
      itemsAtExport = w.findAll('.evaluation-transcript-item').length;
      noteAtExport = w.find('.evaluation-export-note').text();
      return { toDataURL: () => `data:image/png;base64,${'A'.repeat(100)}` };
    });
    // jsdom 没有布局：用取决于对话是否展开的 scrollHeight 模拟展开后 66,385px 的长报告
    Object.defineProperty(shell, 'scrollHeight', {
      configurable: true,
      get: () => (w.findAll('.evaluation-transcript-item').length > 0 ? 70000 : 3000)
    });
    Object.defineProperty(shell, 'scrollWidth', { configurable: true, get: () => 1500 });

    await w.find('.evaluation-head__actions .btn-ghost').trigger('click');
    await flushPromises();
    anchorClick.mockRestore();

    expect(itemsAtExport, '超限时图片不展开长回看').toBe(0);
    expect(noteAtExport).toContain('图片版仅导出报告摘要');
    expect(noteAtExport).toContain('打印或另存为 PDF');
    expect(w.find('.evaluation-export-note').exists()).toBe(false);
    expect(w.findAll('.evaluation-transcript-item').length).toBe(0);
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('报告较长'));
  });

  it('用户原本已展开长回看：导出临时折叠并在完成后恢复展开', async () => {
    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const shell = w.find('.evaluation-shell').element as HTMLElement;
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    html2canvasMock.mockImplementation(async () => ({ toDataURL: () => 'data:image/png;base64,AAAA' }));
    Object.defineProperty(shell, 'scrollHeight', {
      configurable: true,
      get: () => (w.findAll('.evaluation-transcript-item').length > 0 ? 70000 : 3000)
    });
    Object.defineProperty(shell, 'scrollWidth', { configurable: true, get: () => 1500 });

    await w.find('.evaluation-head__actions .btn-ghost').trigger('click');
    await flushPromises();
    anchorClick.mockRestore();

    expect(w.findAll('.evaluation-transcript-item').length, '用户原本的展开态要还原').toBe(5);
    expect(w.find('.evaluation-transcript-toggle').text()).toContain('收起对话');
  });

  it('canvas 返回空 data URL 时报错，不下载也不提示成功', async () => {
    const w = await mountReady();
    const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    html2canvasMock.mockResolvedValue({ toDataURL: () => 'data:,' });

    await w.find('.evaluation-head__actions .btn-ghost').trigger('click');
    await flushPromises();
    anchorClick.mockRestore();

    expect(anchorClick).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('打印或另存为 PDF'));
    expect(toast.success).not.toHaveBeenCalled();
    expect(w.findAll('.evaluation-transcript-item').length).toBe(0);
    expect(w.find('.evaluation-export-note').exists()).toBe(false);
  });

  it('小测按 submittedAt 编进时间线（2026-11-04：此前评估页完全不回放小测）', async () => {
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      state: {
        checkpointHistory: [
          {
            checkpointId: 'cp_1',
            title: '下面哪一条更像心理学的问法？',
            question: '下面哪一条更像心理学的问法？',
            type: 'single_choice',
            options: [
              { id: 'A', text: '他是不是根本不重视这份工作？' },
              { id: 'B', text: '在什么条件下，这类迟到更容易出现？' },
              { id: 'C', text: '他这个人到底靠不靠谱？' }
            ],
            selectedOptionIds: ['B'],
            passed: true,
            submittedAt: '2026-09-23T02:55:30.000Z'
          }
        ]
      }
    });

    const w = await mountReady();
    // 5 条消息 + 1 个小测 = 6 条时间线条目；折叠态显最近 2 条：
    // 小测(02:55:30) 晚于「这是我的判断」(03:00 之前最后一条 user 是 03:00)…
    // 时间线升序展开校验，先展开
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const items = w.findAll('.evaluation-transcript-item');
    expect(items.length).toBe(6);

    const cpItem = w.find('.evaluation-transcript-item--checkpoint');
    expect(cpItem.exists()).toBe(true);
    expect(cpItem.text()).toContain('下面哪一条更像心理学的问法？');
    // 三个选项都在，B 高亮为学生所选，判定为通过
    expect(cpItem.findAll('.evaluation-transcript-checkpoint__opt').length).toBe(3);
    const picked = cpItem.findAll('.evaluation-transcript-checkpoint__opt.is-picked');
    expect(picked.length).toBe(1);
    expect(picked[0].text()).toContain('在什么条件下，这类迟到更容易出现？');
    expect(cpItem.find('.evaluation-transcript-checkpoint__verdict.is-pass').exists()).toBe(true);
    // 插入位置：小测(02:55:30) 在 02:55 的用户消息之后、02:56 的讲解之前
    const texts = items.map((i) => i.text());
    const cpIndex = texts.findIndex((t) => t.includes('下面哪一条更像心理学的问法？'));
    expect(texts[cpIndex - 1]).toContain('我准备好了');
    expect(texts[cpIndex + 1]).toContain('第二条讲解');
  });

  it('题面在讲解正文里时，小测卡锚回提问消息正下方（2026-11-08 外评 #1：先批改后出题的倒序）', async () => {
    const questionText = '你项目里「下单接口」这一侧，当时是怎么把消息送出去的？';
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      messages: [
        { role: 'assistant', content: `先看板上左栏那 4 行。\n\n${questionText}`, timestamp: '2026-09-23T02:54:00.000Z' },
        { role: 'user', content: '我的答案：A. 下单接口直接调通知服务的接口', timestamp: '2026-09-23T02:55:00.000Z' },
        { role: 'assistant', content: '对，这道答对了——A 就是那条链的硬依赖。', timestamp: '2026-09-23T02:55:40.000Z' }
      ],
      state: {
        checkpointHistory: [
          {
            checkpointId: 'cp_live',
            title: questionText,
            question: questionText,
            type: 'single_choice',
            options: [
              { id: 'A', text: '下单接口直接调通知服务的接口' },
              { id: 'B', text: '下单接口把消息写进中间存储' }
            ],
            selectedOptionIds: ['A'],
            passed: true,
            // 结算时刻晚于 AI 点评消息——旧排序会把小测卡推到点评之后
            submittedAt: '2026-09-23T02:55:30.000Z'
          }
        ]
      }
    });

    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const items = w.findAll('.evaluation-transcript-item');
    const texts = items.map((i) => i.text());
    const cpIndex = items.findIndex((i) => i.classes().includes('evaluation-transcript-item--checkpoint'));
    expect(cpIndex).toBeGreaterThan(-1);
    // 锚定语义：小测卡紧贴提问消息（前一条），位于学生作答与 AI 点评之前
    expect(texts[cpIndex - 1]).toContain('先看板上左栏那 4 行');
    expect(texts[cpIndex + 1]).toContain('我的答案：A');
    expect(texts[cpIndex + 2]).toContain('对，这道答对了');
  });

  it('未通过的小测给「未通过」判定且不高亮正确项（服务端不下发答案键）', async () => {
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      state: {
        checkpointHistory: [
          {
            checkpointId: 'cp_x',
            question: '哪一句无法被证据推翻？',
            type: 'single_choice',
            options: [{ id: 'A', text: '他性格内向' }],
            selectedOptionIds: ['A'],
            passed: false,
            submittedAt: '2026-09-23T03:02:00.000Z'
          }
        ]
      }
    });

    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const cpItem = w.find('.evaluation-transcript-item--checkpoint');
    expect(cpItem.exists()).toBe(true);
    expect(cpItem.find('.evaluation-transcript-checkpoint__verdict.is-fail').exists()).toBe(true);
    // 答案键被服务端剥离：页面上不该出现「正确答案」字样
    expect(cpItem.text()).not.toContain('正确答案');
  });

  it('同版白板快照回放去重：板变了才画新版（2026-11-04「看图都是一张图」）', async () => {
    const vennRev = (rev: number, firstLeft: string) => ({
      engine: 'svg',
      kind: 'venn',
      board: true,
      boardRevision: rev,
      spec: { left: { head: '常识解释', items: [firstLeft] }, right: { head: '心理学解释', items: ['能测'] }, overlap: { head: '两边都谈', items: ['总迟到'] } }
    });
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      messages: [
        { role: 'assistant', content: '第一次摆板', timestamp: '2026-09-23T02:51:00.000Z', figures: [vennRev(1, '懒、不上心')] },
        { role: 'assistant', content: '同一块板再看一眼', timestamp: '2026-09-23T02:53:00.000Z', figures: [vennRev(1, '懒、不上心')] },
        { role: 'assistant', content: '同版又画一次', timestamp: '2026-09-23T02:54:00.000Z', figures: [vennRev(1, '懒、不上心')] },
        { role: 'user', content: '把这一步画成结构图', timestamp: '2026-09-23T02:55:00.000Z' },
        { role: 'assistant', content: '板更新了', timestamp: '2026-09-23T02:56:00.000Z', figures: [vennRev(2, '懒、不重视')] },
        { role: 'assistant', content: '新版再指一次', timestamp: '2026-09-23T02:57:00.000Z', figures: [vennRev(2, '懒、不重视')] }
      ]
    });

    const w = await mountReady();
    await w.find('.evaluation-transcript-toggle').trigger('click');
    const items = w.findAll('.evaluation-transcript-item');
    expect(items.length).toBe(6);
    // 6 条快照只画 2 次：rev1 首现（第 1 条）、rev2 首现（第 5 条）；重复快照条目零图
    const figCounts = items.map((i) => i.findAll('.stub-figure').length);
    expect(figCounts).toEqual([1, 0, 0, 0, 1, 0]);
    // 新版内容确实画出来（不是把 rev1 留着充数）
    expect(items[4].find('.stub-figure').attributes('data-kind')).toBe('venn');
  });

  it('2026-12-24：卡头「白板更新 N 次」与展开后的白板标签同口径——普通配图不冒充白板，同版重复快照只计一次', async () => {
    const board = (rev: number) => ({ engine: 'visual-canvas', kind: 'visual-canvas', board: true, boardRevision: rev, spec: { title: '同一块板' }, ...(rev < 7 ? { supersededBy: 7 } : {}) });
    const matrix = { engine: 'svg', kind: 'matrix', spec: { title: '两个待比较的改动' } };
    getSessionDetailMock.mockResolvedValue({
      ...detail,
      messages: [
        { role: 'assistant', content: '先看两张表', timestamp: '2026-09-23T02:51:00.000Z', figures: [matrix] },
        ...[1, 2, 3, 4, 5, 6, 7].map((rev, i) => ({
          role: 'assistant',
          content: `第 ${rev} 版板书`,
          timestamp: `2026-09-23T02:5${2 + i}:00.000Z`,
          figures: [board(rev)],
        })),
        // 同版快照重复一次（回看去重后不画第二遍、也不重复计/贴标签）
        { role: 'assistant', content: '同一版再看一眼', timestamp: '2026-09-23T03:01:00.000Z', figures: [board(7)] },
      ],
    });
    const w = await mountReady();
    // 卡头：7 个白板版本（matrix 普通配图不计；重复的 rev7 快照去重后不计）
    expect(w.find('.evaluation-transcript-card__stats').text()).toContain('白板更新 7 次');
    await w.find('.evaluation-transcript-toggle').trigger('click');
    // 展开后：只有白板消息挂标签（7 个），普通配图那条不挂；6 个旧版本显示替代说明、只画最终版 + 配图
    expect(w.findAll('.evaluation-transcript-board-label').length).toBe(7);
    expect(w.findAll('.evaluation-transcript-superseded').length).toBe(6);
    expect(w.findAll('.stub-figure').length).toBe(2);
    const plainItems = w.findAll('.evaluation-transcript-item').filter((it) => !it.find('.evaluation-transcript-board-label').exists());
    expect(plainItems.some((it) => it.text().includes('先看两张表'))).toBe(true);
  });
});