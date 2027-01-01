/**
 * V2LearningPage 挂载回归（拆分安全网，先于检查点域外迁补齐）：
 * - 新开课：AI 开场白气泡 + 开场行动台（quickReplies/question 收进面板）+ 知识点面板汇总
 * - 恢复续课：历史双通道回填（主对话气泡 + 伴学浮窗 peer 标记消息）、开场景卡片承接恢复横幅、待处理检查点
 * - 检查点提交：选项校验 → 流式提交（onJudgement 先行上锁）→ 反馈与防重交（3s 自动收起不在此断言）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  requestGet: vi.fn(),
  startSession: vi.fn(),
  getSessionDetail: vi.fn(),
  getLatestTaskEvaluation: vi.fn(),
  streamSubmitCheckpoint: vi.fn(),
  submitCheckpoint: vi.fn(),
  streamSendMessage: vi.fn(),
  sendMessage: vi.fn(),
  streamContinueSession: vi.fn(),
  finalizeSessionReliably: vi.fn(),
}));

vi.mock('@/utils/api', () => ({
  default: { get: api.requestGet, post: vi.fn() },
  API_BASE_URL: '/api',
}));

vi.mock('@/api/aiTeaching', () => ({
  createTeachingIdempotencyKey: (scope: string) => `${scope}:test-key`,
  aiTeachingAPI: {
    startSession: api.startSession,
    startReviewSession: vi.fn(),
    getSessionDetail: api.getSessionDetail,
    getLatestTaskEvaluation: api.getLatestTaskEvaluation,
    streamSendMessage: api.streamSendMessage,
    sendMessage: api.sendMessage,
    streamContinueSession: api.streamContinueSession,
    streamSubmitCheckpoint: api.streamSubmitCheckpoint,
    submitCheckpoint: api.submitCheckpoint,
    finalizeSessionReliably: api.finalizeSessionReliably,
    pauseSession: vi.fn().mockResolvedValue(1),
    resumeSession: vi.fn(),
    resetSession: vi.fn(),
    streamSendPeerMessage: vi.fn(),
    sendPeerMessage: vi.fn(),
  },
}));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 'task_1' }, query: {} }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

import V2LearningPage from '../V2LearningPage.vue';

const PENDING_CP = {
  id: 'cp_1',
  type: 'single_choice',
  title: '作用域小测',
  question: '下面哪个说法正确？',
  options: [
    { id: 'opt_a', text: '函数内声明的变量只在函数内可见' },
    { id: 'opt_b', text: '全局变量在任何地方都不可见' },
  ],
};

function mockTaskInfo() {
  api.requestGet.mockResolvedValue({
    title: '理解函数作用域',
    pathTitle: 'Python 入门路径',
    learningPathId: 'lp_1',
  });
}

async function mountPage() {
  const w = mount(V2LearningPage, { global: { stubs: { 'router-link': true } } });
  await flushPromises();
  await flushPromises();
  return w;
}

describe('V2LearningPage 挂载回归', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTaskInfo();
    api.getLatestTaskEvaluation.mockResolvedValue({});
  });

  it('新开课：开场白气泡 + 行动台收进面板 + 知识点面板汇总', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_new',
      revision: 2,
      mode: 'new',
      opening: {
        message: '我们开始学函数作用域吧。',
        question: '你之前写过函数吗？',
        quickReplies: [{ text: '直接开始' }, { text: '先举个例子' }],
      },
      knowledgePoints: [
        { id: 'k1', name: '函数定义', status: 'mastered' },
        { id: 'k2', name: '变量作用域', status: 'learning', progress: 40 },
      ],
    });

    const w = await mountPage();

    // 任务标题与路径名（boot 的 task 信息拉取）
    expect(w.find('.learn__title strong').text()).toContain('理解函数作用域');
    expect(w.find('.learn__title small').text()).toContain('Python 入门路径');

    // 开场白成 AI 气泡；引导 question 与快选紧贴气泡（2026-11-26 从底部面板移回消息流）
    const bubbles = w.findAll('.msg--ai .msg__bubble');
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0].text()).toContain('我们开始学函数作用域吧');
    expect(w.find('.opening-line').exists()).toBe(true);
    expect(w.find('.opening-line__question').text()).toContain('你之前写过函数吗');
    expect(w.findAll('.opening-line .reply')).toHaveLength(2);

    // 知识点面板头部（2026-09-27 收敛）：只保留掌握胶囊，进行中胶囊退役
    expect(w.find('.kp__head').text()).toContain('1/2 已掌握');
    expect(w.find('.kp__head').text()).not.toContain('进行中');
    expect(w.find('.kp__chip--mastered').exists()).toBe(true);
    expect(w.find('.kp__chip--progress').exists()).toBe(false);
    expect(w.find('.kp__list').text()).toContain('已掌握');
    expect(w.find('.kp__list').text()).toContain('学习中 · 40%');

    // 知识点从左侧遮罩抽屉改为头部下方非模态浮窗：入口仍切换展示，面板内可再次收起
    const kpButton = w.find('.learn__kpbtn');
    const kpPanel = w.find('#learn-kp-panel');
    expect(kpPanel.classes()).not.toContain('kp--open');
    await kpButton.trigger('click');
    expect(kpPanel.classes()).toContain('kp--open');
    expect(kpButton.attributes('aria-expanded')).toBe('true');
    await kpPanel.find('.kp__head').trigger('click');
    expect(kpPanel.classes()).not.toContain('kp--open');

    w.unmount();
  });

  it('知识点浮窗点外面收起：不再有遮罩，点浮窗内部不收、点聊天区即收', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_kp',
      revision: 2,
      mode: 'new',
      opening: { message: '我们开始吧。', question: '准备好了吗？', quickReplies: [{ text: '开始' }] },
      knowledgePoints: [
        { id: 'k1', name: '函数定义', status: 'mastered' },
        { id: 'k2', name: '变量作用域', status: 'learning', progress: 40 },
      ],
    });
    // 文档层点击监听要真实冒泡到 document → 必须挂到文档树（其余用例不需要 DOM 事件冒泡）
    const w = mount(V2LearningPage, { attachTo: document.body, global: { stubs: { 'router-link': true } } });
    await flushPromises();
    await flushPromises();

    const panel = w.find('#learn-kp-panel');
    expect(w.find('.kp-scrim').exists(), '遮罩层又回来了').toBe(false);

    await w.find('.learn__kpbtn').trigger('click');
    expect(panel.classes()).toContain('kp--open');

    // 点浮窗内部（面板头以外的地方）：不收
    panel.element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(panel.classes()).toContain('kp--open');

    // 点聊天输入区（浮窗之外）：收起 —— 浮窗非模态，对话区本来就可点
    w.find('textarea').element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flushPromises();
    expect(panel.classes()).not.toContain('kp--open');

    // Esc 同样收起（焦点不在输入控件内时）
    await w.find('.learn__kpbtn').trigger('click');
    expect(panel.classes()).toContain('kp--open');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flushPromises();
    expect(panel.classes()).not.toContain('kp--open');

    w.unmount();
  });

  it('恢复续课：主对话与伴学双通道回填，开场景卡片承接，待处理检查点可见', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_resumed',
      revision: 7,
      mode: 'resumed',
      scene: { kind: 'resume', title: '接着上次的作用域' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 8,
      messages: [
        { role: 'user', content: '什么是作用域？' },
        { role: 'assistant', content: '作用域是变量的可见范围。', peer: false },
        { role: 'assistant', content: '卡在这里了？我用费曼方式给你讲。', peer: true, peerStrategy: 'feynman' },
      ],
      pendingCheckpoint: PENDING_CP,
    });

    const w = await mountPage();

    // 主对话只回填非 peer 消息（user + assistant 各一条）
    const userMsgs = w.findAll('.msg--user');
    const aiMsgs = w.findAll('.msg--ai');
    expect(userMsgs).toHaveLength(1);
    expect(userMsgs[0].text()).toContain('什么是作用域？');
    expect(aiMsgs).toHaveLength(1);
    expect(aiMsgs[0].text()).toContain('可见范围');

    // peer 标记消息进伴学浮窗（小测占用输入区 → 小测卡内的「问伴学」入口）
    // 2026-12-05 走查：续课卡收成一行轻提示（class=resume-line），不再是 oscene 大卡
    expect(w.find('.tutor__resume').exists()).toBe(false);
    expect(w.find('.resume-line').exists()).toBe(true);
    expect(w.find('.oscene').exists()).toBe(false);
    expect(w.find('.composer__peer-side').exists()).toBe(false);
    expect(w.find('.checkpoint__peer').text()).toBe('问伴学');

    // 待处理检查点回填可见（标题 + 选项）
    expect(w.find('.checkpoint').exists()).toBe(true);
    expect(w.find('.checkpoint__head strong').text()).toContain('作用域小测');
    expect(w.findAll('.checkpoint__option')).toHaveLength(2);

    w.unmount();
  });

  it('恢复续课：历史只有老师开场白（学员尚未发言）时不显示「接着上次继续」，直接呈现开场白', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_opened_only',
      revision: 1,
      mode: 'resumed',
      scene: { kind: 'resume', title: '接着上次的作用域' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 1,
      messages: [
        {
          role: 'assistant',
          content: '先看一段模型输出：这是一条只有老师开场白、学员还没发言的旧会话。',
          timestamp: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
        },
      ],
    });

    const w = await mountPage();

    // 开场白照常回填；但「没有学员发言」不算上次学过的进度，续课条/恢复条都不出现。
    expect(w.findAll('.msg--ai').length).toBeGreaterThan(0);
    expect(w.find('.resume-line').exists()).toBe(false);
    expect(w.find('.tutor__resume').exists()).toBe(false);
    expect(w.find('.oscene').exists()).toBe(false);
    w.unmount();
  });

  it('检查点题干里的 Markdown 加粗渲染为 strong，不出现原始星号', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_resumed_markdown',
      revision: 2,
      mode: 'resumed',
      scene: { kind: 'resume', title: '接着上次的表头口径' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 3,
      messages: [{ role: 'assistant', content: '继续。', peer: false }],
      pendingCheckpoint: {
        ...PENDING_CP,
        title: '**不能**直接拼接',
        question: '下面哪种情况**不能**直接拼？',
      },
    });

    const w = await mountPage();

    const head = w.find('.checkpoint__head');
    expect(head.text()).not.toContain('**');
    expect(head.find('strong strong').text()).toBe('不能');
    expect(head.text()).toContain('不能直接拼接');

    w.unmount();
  });

  it('恢复续课分级：短中断（<30min）不弹大卡，走细条幅；末尾已是完整教师回复时不发请求', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_resumed_fresh',
      revision: 3,
      mode: 'resumed',
      scene: { kind: 'resume', title: '接着上次的作用域' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 4,
      messages: [
        { role: 'user', content: '什么是变量提升？', timestamp: new Date(Date.now() - 5 * 60 * 1000).toISOString() },
        { role: 'assistant', content: '变量提升是指声明被移到作用域顶部。', timestamp: new Date(Date.now() - 4 * 60 * 1000).toISOString() },
      ],
    });

    const w = await mountPage();

    // 短中断：大卡让位，细条幅承担恢复提示
    expect(w.find('.oscene').exists()).toBe(false);
    expect(w.find('.tutor__resume').exists()).toBe(true);
    expect(w.find('.tutor__resume-go').exists()).toBe(true);
    /* 2026-12-05 课堂走查 P0：末尾是完整的教师回复 ⇒ 轮到学生说了，
       按钮不能再叫「接着讲」（那一下会多发一轮教师回复，实录里就是两条气泡复读同一个例子）。
       这里它只负责「回到最新一句」。 */
    expect(w.find('.tutor__resume-go').text()).toBe('回到最新');
    // 历史照常回填
    expect(w.findAll('.msg--ai').length).toBeGreaterThan(0);

    // 点它不发任何请求
    api.streamContinueSession.mockClear();
    api.sendMessage.mockClear();
    await w.find('.tutor__resume-go').trigger('click');
    expect(api.streamContinueSession).not.toHaveBeenCalled();
    expect(api.sendMessage).not.toHaveBeenCalled();

    w.unmount();
  });

  it('恢复续课：末尾是未获回复的学生消息时，条幅回到「接着讲」并触发续讲', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_resumed_unanswered',
      revision: 3,
      mode: 'resumed',
      scene: { kind: 'resume', title: '接着上次的作用域' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 4,
      messages: [
        { role: 'assistant', content: '那你先说说，闭包捕获了什么？', timestamp: new Date(Date.now() - 6 * 60 * 1000).toISOString() },
        { role: 'user', content: '捕获了外层的变量。', timestamp: new Date(Date.now() - 5 * 60 * 1000).toISOString() },
      ],
    });
    api.streamContinueSession.mockImplementation(async (_sid, _rev, cbs = {}) => {
      cbs.onDelta?.('对，捕获的是变量而不是值。');
      return { revision: 5, aiResponse: '对，捕获的是变量而不是值。' };
    });

    const w = await mountPage();

    expect(w.find('.tutor__resume-go').text()).toBe('接着讲');
    await w.find('.tutor__resume-go').trigger('click');
    await flushPromises();
    expect(api.streamContinueSession).toHaveBeenCalledTimes(1);

    w.unmount();
  });

  it('恢复续课分级：长回归（≥30min）recap 有价值时仍出大卡，卡内只有主按钮 + 小字重开链接', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_resumed_late',
      revision: 5,
      mode: 'resumed',
      scene: { kind: 'continuation', title: '接着上一课往下学' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 6,
      messages: [
        { role: 'user', content: '闭包是什么？', timestamp: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString() },
        { role: 'assistant', content: '闭包是函数与其词法环境的组合。', timestamp: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
      ],
    });

    const w = await mountPage();

    // 长回归：recap 卡有真实价值 → 大卡出现、条幅让位
    expect(w.find('.oscene').exists()).toBe(true);
    expect(w.find('.tutor__resume').exists()).toBe(false);
    // 卡收敛：只剩主按钮；重新开始降级为小字链接；先看看已删
    expect(w.find('.oscene__actions .btn-ghost').exists()).toBe(false);
    expect(w.text()).not.toContain('先看看');

    w.unmount();
  });

  it('恢复续课：resume 场景的六行大卡已压成一行，不复述本节要解决', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_resumed_line',
      revision: 5,
      mode: 'resumed',
      scene: { kind: 'resume', title: '从上次离开的地方接着学' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 6,
      messages: [
        { role: 'user', content: '闭包是什么？', timestamp: new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString() },
        { role: 'assistant', content: '闭包是函数与其词法环境的组合。', timestamp: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString() },
      ],
    });

    const w = await mountPage();
    const line = w.find('.resume-line');
    expect(line.exists()).toBe(true);
    // 只剩「从这继续 / 重新开始」两个出口
    expect(line.find('.resume-line__go').text()).toBe('从这继续');
    expect(line.find('.resume-line__restart').text()).toBe('重新开始');
    // 目标大段与剧透举例都不在了
    expect(line.text()).not.toContain('本节要解决');
    expect(line.text()).not.toContain('从上次离开的地方接着学');
    expect(w.find('.oscene').exists()).toBe(false);
    w.unmount();
  });

  it('检查点提交：空选拦截 → 流式提交 onJudgement 先行 → 反馈展示与防重交上锁', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_resumed',
      revision: 7,
      mode: 'resumed',
      scene: { kind: 'resume' },
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 8,
      messages: [{ role: 'user', content: '上一问' }, { role: 'assistant', content: '上一答' }],
      pendingCheckpoint: PENDING_CP,
    });
    api.streamSubmitCheckpoint.mockImplementation(async (_sid, _cpId, _payload, _rev, cbs = { onDelta: undefined, onJudgement: undefined }) => {
      cbs.onJudgement?.({ passed: true, judgedBy: 'exact-match', detail: null });
      cbs.onDelta?.('回答正确。作用域规定了名字的查找范围。');
      return { revision: 9, passed: true, feedback: '回答正确。作用域规定了名字的查找范围。' };
    });

    const w = await mountPage();
    const submit = () => w.find('.checkpoint__actions .btn-primary').trigger('click');

    // 未选选项直接提交：本地拦截，不发请求
    await submit();
    await flushPromises();
    expect(api.streamSubmitCheckpoint).not.toHaveBeenCalled();
    expect(w.find('.checkpoint__feedback').text()).toContain('请先选择一个选项');

    // 选中 opt_a 后提交：流式提交携带选项与 revision
    await w.findAll('.checkpoint__option')[0].find('input').setValue(true);
    await submit();
    await flushPromises();
    expect(api.streamSubmitCheckpoint).toHaveBeenCalledWith(
      's_resumed', 'cp_1', { selectedOptionIds: ['opt_a'] }, 8, expect.anything()
    );

    // 判定反馈展示（答对为 ok 档），提交按钮消失（防重交上锁，只剩「继续」）
    const feedback = w.find('.checkpoint__feedback');
    expect(feedback.classes()).toContain('checkpoint__feedback--ok');
    expect(feedback.text()).toContain('回答正确');
    expect(w.find('.checkpoint__actions .btn-primary').exists()).toBe(false);
    expect(w.find('.checkpoint__actions').text()).toContain('继续');

    w.unmount();
  });

  it('完课门禁：完成回合后输入锁定，收尾追问不再打进已终态化的会话', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_done',
      revision: 2,
      mode: 'new',
      opening: { message: '我们开始吧。', question: '准备好了吗？', quickReplies: [{ text: '开始' }] },
    });
    api.streamSendMessage.mockResolvedValue({
      revision: 3,
      aiResponse: '这节课到这儿就可以了。明天按格式报回来就行。',
      isCompletion: true,
    });
    api.finalizeSessionReliably.mockResolvedValue({ wrapup: { summary: { topicSummary: '收官' }, progress: { newlyMastered: ['k1'] } } });

    const w = await mountPage();
    const before = api.streamSendMessage.mock.calls.length;

    // 发一条触发完成候选的回复
    await w.find('textarea').setValue('我明白了');
    await w.find('[aria-label="发送"]').trigger('click');
    await flushPromises();
    await flushPromises();

    // 完成面板：wrapup 落库、输入区锁死（textarea 原生禁用 + 发送键置灰）
    expect(api.streamSendMessage.mock.calls.length).toBe(before + 1);
    expect(w.find('.finish').exists()).toBe(true);
    expect(w.find('textarea').attributes('disabled')).toBeDefined();
    expect(w.find('[aria-label="发送"]').classes()).toContain('composer__send--off');

    // 教师收尾追问还在屏上，但再点发送/回车都不产生新请求、不重复用户气泡
    const userBubbles = w.findAll('.msg--user').length;
    await w.find('[aria-label="发送"]').trigger('click');
    await w.find('textarea').trigger('keydown.enter');
    await flushPromises();
    expect(api.streamSendMessage.mock.calls.length).toBe(before + 1);
    expect(w.findAll('.msg--user')).toHaveLength(userBubbles);
    expect(w.text()).not.toContain('这次回复失败了');

    w.unmount();
  });

  it('R19：自动收束等待结算时，回合先收尾（不再拖着「本回合仍在生成…」）', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_done_slow',
      revision: 2,
      mode: 'new',
      opening: { message: '我们开始吧。', question: '准备好了吗？' },
    });
    api.streamSendMessage.mockResolvedValue({
      revision: 3,
      aiResponse: '这节课到这儿就可以了。',
      isCompletion: true,
    });
    // 结算链（wrapup LLM 等）很慢：一直不返回
    api.finalizeSessionReliably.mockReturnValue(new Promise(() => {}));

    const w = await mountPage();
    await w.find('textarea').setValue('我明白了');
    await w.find('[aria-label="发送"]').trigger('click');
    await flushPromises();
    await flushPromises();

    // 结算浮层已接管；回合不再显示「本回合仍在生成…」
    expect(w.find('.settle, .finish').exists()).toBe(true);
    expect(w.text()).not.toContain('本回合仍在生成');
    w.unmount();
  });

  it('收束卡：完课信号不再自动结算，学员点「完成并结算」才 finalize', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_close',
      revision: 2,
      mode: 'new',
      opening: { message: '我们开始吧。', question: '准备好了吗？' },
    });
    api.streamSendMessage.mockResolvedValue({
      revision: 3,
      aiResponse: '这一节可以结了。',
      isCompletion: true,
      closureProposal: {
        kind: 'lesson-complete',
        title: '这一节可以结了',
        lines: ['本课覆盖：函数作用域', '确认后会结算本节；如果还想再练，可以继续。'],
        acceptLabel: '完成并结算',
        declineLabel: '再练一会儿',
        revision: 3,
      },
    });
    api.finalizeSessionReliably.mockResolvedValue({ wrapup: { summary: { topicSummary: '收官' } } });

    const w = await mountPage();
    await w.find('textarea').setValue('我明白了');
    await w.find('[aria-label="发送"]').trigger('click');
    await flushPromises();
    await flushPromises();

    // 卡片出现、没有自动结算
    expect(w.find('.closure').exists()).toBe(true);
    expect(w.find('.closure').text()).toContain('这一节可以结了');
    expect(api.finalizeSessionReliably).not.toHaveBeenCalled();

    await w.find('.closure .btn-primary').trigger('click');
    await flushPromises();
    expect(api.finalizeSessionReliably).toHaveBeenCalled();
    // 收束卡上的「完成并结算」本身就是学员的明确确认：不再让服务端二次弹 409 门禁卡。
    const payload = api.finalizeSessionReliably.mock.calls.at(-1)?.[1] as Record<string, unknown> | undefined;
    expect(payload).toMatchObject({ action: 'complete_task', confirmOpenQuestion: true });

    w.unmount();
  });

  it('收束卡：点「再练一会儿」关闭卡片并继续上课，不结算', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_more',
      revision: 2,
      mode: 'new',
      opening: { message: '我们开始吧。', question: '准备好了吗？' },
    });
    api.streamSendMessage.mockResolvedValue({
      revision: 3,
      aiResponse: '这一节可以结了。',
      isCompletion: true,
      closureProposal: {
        kind: 'lesson-complete',
        title: '这一节可以结了',
        lines: ['本课覆盖：函数作用域'],
        acceptLabel: '完成并结算',
        declineLabel: '再练一会儿',
        revision: 3,
      },
    });

    const w = await mountPage();
    await w.find('textarea').setValue('我明白了');
    await w.find('[aria-label="发送"]').trigger('click');
    await flushPromises();
    await flushPromises();

    expect(w.find('.closure').exists()).toBe(true);
    await w.find('.closure .btn-ghost').trigger('click');
    await flushPromises();
    expect(w.find('.closure').exists()).toBe(false);
    expect(api.finalizeSessionReliably).not.toHaveBeenCalled();

    w.unmount();
  });

  it('陈旧 revision 重试：用户气泡只推一次（skipUserPush 修复双渲染）', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_stale',
      revision: 2,
      mode: 'new',
      opening: { message: '我们开始吧。', question: '准备好了吗？', quickReplies: [{ text: '开始' }] },
    });
    const staleErr = { response: { data: { error: { code: 'TEACHING_SESSION_STALE' } } } };
    api.streamSendMessage
      .mockRejectedValueOnce(staleErr)
      .mockResolvedValue({ revision: 4, aiResponse: '接着说。' });

    const w = await mountPage();

    await w.find('textarea').setValue('第一条');
    await w.find('[aria-label="发送"]').trigger('click');
    await flushPromises();
    await flushPromises();

    // 首轮失败回退重发：同一条用户消息只渲染一个气泡
    expect(w.findAll('.msg--user')).toHaveLength(1);
    expect(w.findAll('.msg--user')[0].text()).toContain('第一条');
    // 重发成功：AI 气泡落定，不再有失败提示
    expect(w.findAll('.msg--ai .msg__bubble').length).toBeGreaterThan(0);
    expect(w.text()).not.toContain('这次回复失败了');

    w.unmount();
  });
});

/**
 * 开场引导的恢复对位（2026-11-02 走查：同一节课看到「两个问题」）。
 * question/quickReplies 与开场白分开落库（messages[0].analysis），刷新恢复时按直播同一套规则
 * 摆回面板；旧数据（正文里粘着 question、analysis 没有 question 字段）只出现一次，不重复。
 */
describe('开场引导恢复对位', () => {
  it('学习者未开口时刷新：气泡只放定位语，question 摆回面板，全屏只有一处问题', async () => {
    api.startSession.mockResolvedValue({ sessionId: 's_restore', revision: 3, mode: 'resumed', scene: { kind: 'relearn', title: '重新学这一课' } });
    api.getSessionDetail.mockResolvedValue({
      revision: 3,
      messages: [{
        role: 'assistant',
        content: '这节课拿六个真实考试句子，练一件事：先找时间标志词、再判断动作性质。',
        analysis: {
          openingMode: 'self-assess',
          quickReplies: [{ text: '先讲「时间标志词」怎么找' }, { text: '直接开始标六个句子' }],
          question: '你平时做这类题，是先扫时间词，还是先凭语感把选项读一遍？',
        },
      }],
    });

    const w = await mountPage();
    const questionText = '你平时做这类题，是先扫时间词，还是先凭语感把选项读一遍？';

    // 气泡 = 定位语（question 不在气泡里）
    const bubble = w.find('.msg--ai .msg__bubble');
    expect(bubble.text()).toContain('先找时间标志词');
    expect(bubble.text()).not.toContain(questionText);
    // 面板 = question + 动作选项
    expect(w.find('.opening-line__question').text()).toBe(questionText);
    expect(w.findAll('.reply')).toHaveLength(2);
    // 全屏只有一处问题
    expect(w.text().split(questionText).length - 1).toBe(1);

    w.unmount();
  });

  it('旧数据（正文里粘着 question、analysis 无 question 字段）只出现一次，不重复', async () => {
    api.startSession.mockResolvedValue({ sessionId: 's_legacy', revision: 4, mode: 'resumed', scene: { kind: 'relearn', title: '重新学这一课' } });
    const legacyQuestion = '「since 2019」和「last Friday」在你眼里是同一类信号吗？';
    api.getSessionDetail.mockResolvedValue({
      revision: 4,
      messages: [{
        role: 'assistant',
        content: `这节课拿六个句子练时间标志词。\n\n${legacyQuestion}`,
        analysis: { openingMode: 'self-assess', quickReplies: [{ text: '先讲「时间标志词」' }] },
      }],
    });

    const w = await mountPage();
    // 没有 question 字段就不摆面板那一行；正文里的那份原样保留 → 仍然只有一处
    expect(w.find('.opening-line__question').exists()).toBe(false);
    expect(w.text().split(legacyQuestion).length - 1).toBe(1);

    w.unmount();
  });

  it('已经上过课再刷新：不重建动作选项（旧动作不该在课中重新冒出来）', async () => {
    api.startSession.mockResolvedValue({ sessionId: 's_mid', revision: 9, mode: 'resumed', scene: null });
    api.getSessionDetail.mockResolvedValue({
      revision: 9,
      messages: [
        { role: 'assistant', content: '开场定位语。', analysis: { quickReplies: [{ text: '先讲「X」' }], question: '你之前接触过吗？' } },
        { role: 'user', content: '直接开始' },
        { role: 'assistant', content: '好，第一句先圈时间词。' },
      ],
    });

    const w = await mountPage();
    expect(w.find('.opening-line').exists()).toBe(false);
    expect(w.find('.opening-line__question').exists()).toBe(false);
    expect(w.findAll('.reply')).toHaveLength(0);

    w.unmount();
  });
});

describe('开场景与要点条的层级（2026-12-18 走查）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTaskInfo();
    api.getLatestTaskEvaluation.mockResolvedValue({});
  });

  it('重学卡在要点条之后、滚动区内；折叠行只留 tag/标题/展开，待巩固进悬停', async () => {
    api.startSession.mockResolvedValue({
      sessionId: 's_relearn_order', revision: 7, mode: 'resumed',
      scene: { kind: 'relearn', title: '上次没完全掌握的这次补上', recap: { unresolved: ['知识点A', '知识点B'] } },
      knowledgePoints: [{ name: '知识点A', status: 'learning', progress: 30 }],
    });
    api.getSessionDetail.mockResolvedValue({
      revision: 7,
      messages: [
        { role: 'user', content: '上次的问题', timestamp: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString() },
        { role: 'assistant', content: '上次的回答', timestamp: new Date(Date.now() - 3 * 60 * 60 * 1000 + 1000).toISOString() },
      ],
      knowledgePoints: [{ name: '知识点A', status: 'learning', progress: 30 }],
      state: {},
    });

    const w = await mountPage();
    const kids = Array.from(w.find('.tutor__scroll').element.children) as HTMLElement[];
    const barIdx = kids.findIndex((el) => el.classList.contains('lessonbar'));
    const sceneIdx = kids.findIndex((el) => el.classList.contains('oscene'));
    expect(barIdx).toBeGreaterThanOrEqual(0);
    expect(sceneIdx).toBeGreaterThan(barIdx);
    expect(w.find('.tutor > .oscene').exists()).toBe(false);
    expect(w.find('.oscene--compact').exists()).toBe(true);
    expect(w.find('.oscene__compact-note').exists()).toBe(false);
    const title = w.find('.oscene__compact-title');
    expect(title.attributes('title')).toContain('上次待巩固：知识点A、知识点B');
    expect(title.text()).toContain('上次没完全掌握的这次补上');
    w.unmount();
  });
});
