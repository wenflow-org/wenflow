/**
 * 教学配图服务（owner 口径 2026-09-23：「图片是一种特殊的文字，放在教学中」）。
 *
 * 验收点：
 *   1) 正常：把老师的文字描述渲染成一张图（最终 prompt = 风格前缀 + 描述），带 provider/model 留痕；
 *   2) **图 = 一段文字的渲染**：返回的 `prompt` 可回溯，`caption` 原样保留；
 *   3) 闸门：开关关闭 / 描述过短 / 达每会话上限 → 不生成；
 *   4) **fail-open**：生成失败 / 上游返回空图 → 返回 null，**绝不抛**（课堂不能被图拖垮）。
 */
import {
  buildVisualOpportunity,
  composeTeachingVisualPrompt,
  countTeachingVisuals,
  detectAsciiStructure,
  detectPositionDescription,
  detectStructuralCue,
  detectExerciseLeakInReply,
  detectArgumentClassificationAsk,
  isArgumentClassificationTask,
  stripInLessonAnnotations, endsWithQuestion, shouldWithholdFigureForQuestion, maskFigureForQuestion,
  generateTeachingVisual,
  hasDanglingFigureReference,
  hasIdenticalVisualPrompt,
  isTeachingVisualEnabled,
  isUsableVisualPrompt,
  resolveTeachingVisualMaxPerSession,
  resolveTeachingVisualMaxPerTask,
  resolveTeachingVisualSpec,
  shouldEmitTeachingFigure,
  shouldEmitFigureAmong,
  figureKindCap,
  figureRestatesReply,
  FIGURE_KIND_EVIDENCE,
  chooseFigureKind,
  figureKindHintLine,
  stripDanglingFigureReferences,
  collectFigureNumbers,
  matchPositionCues,
  matchTimeOrderCues,
  collectReplyNumbers,
  figureNumbersFightReply,
  resolveFigureMaxPerKind,
} from '../teaching-visual.service';
import { ImageError } from '../../image/types';
import type { TeachingSessionMessage } from '../TeachingSessionRepository';

/** 脱敏用例的 out 为 null 即表示「整张扣下」，与用例意图不符；显式收窄后再断言字段 */
function mustMask<T>(out: T | null): T {
  if (!out) throw new Error('expected a masked figure');
  return out;
}

const request = { prompt: '一个直角三角形，直角在左下角，两条直角边分别标 3 和 4', caption: '先把边标上', kind: '示意图' };

function messageWithImages(count: number): TeachingSessionMessage {
  return {
    role: 'assistant',
    content: '看这里',
    timestamp: '2026-09-23T00:00:00.000Z',
    images: Array.from({ length: count }, (_, index) => ({
      url: `https://img.example/${index}.png`,
      caption: null,
      prompt: 'p',
      provider: 'agnes',
      model: 'm',
      kind: null,
      createdAt: '2026-09-23T00:00:00.000Z',
    })),
  };
}

const okGenerate = (async () => ({
  provider: 'agnes',
  attempts: ['agnes'],
  model: 'agnes-image-2.5-flash',
  latencyMs: 12_000,
  images: [{ url: 'https://img.example/ok.png', provider: 'agnes' }],
})) as never;

// 2026-09-27 owner 终审：扩散生图默认**停用**（设计文档 §九）。生成能力保留，仅显式 opt-in
// （TEACHING_VISUAL_ENABLED=1）时启用——本文件所有生成类用例由顶层 beforeEach 统一打开；
// 「默认停用」用例自行 delete 开关后断言 false。
beforeEach(() => {
  process.env.TEACHING_VISUAL_ENABLED = '1';
});

afterEach(() => {
  delete process.env.TEACHING_VISUAL_ENABLED;
  delete process.env.TEACHING_VISUAL_MAX_PER_SESSION;
  delete process.env.TEACHING_VISUAL_MAX_PER_TASK;
  delete process.env.TEACHING_DIAGRAM_DISABLED;
});

describe('「图只是复述正文」判据（2026-10-23 外审：86% 判多余）', () => {
  const reply = '改 b 会带动 a，因为两个名字指向同一个对象；改成 a[:] 时外层是新盒子，改外层不影响 a。';
  it('整图措辞都在正文里 → 判复述', () => {
    const fig = { kind: 'grid', spec: { rows: 1, cols: 2, cells: [{ r: 0, c: 0, text: '两个名字指向同一个对象' }, { r: 0, c: 1, text: '改外层不影响 a' }] } };
    expect(figureRestatesReply(fig, reply)).toBe(true);
  });
  it('图里有正文没有的数字 → 不算复述（新数据）', () => {
    const fig = { kind: 'grid', spec: { rows: 1, cols: 2, cells: [{ r: 0, c: 0, text: 't≈0.30 s' }, { r: 0, c: 1, text: '水平位移' }] } };
    expect(figureRestatesReply(fig, reply)).toBe(false);
  });
  it('有连线/节点 → 几何本身是新增信息，不算复述', () => {
    const fig = { kind: 'bipartite', spec: { left: { nodes: [{ id: 'a', label: 'a' }] }, right: { nodes: [{ id: 'o', label: '对象' }] }, edges: [{ from: 'a', to: 'o' }] } };
    expect(figureRestatesReply(fig, reply)).toBe(false);
  });
  it('措辞明显不同 → 不算复述', () => {
    const fig = { kind: 'grid', spec: { rows: 1, cols: 2, cells: [{ r: 0, c: 0, text: '外层新容器、内层共享' }, { r: 0, c: 1, text: '切片只复制第一层' }] } };
    expect(figureRestatesReply(fig, '这一段在讲别的事情，和拷贝关系不大。')).toBe(false);
  });
});

describe('图型提示：只给有专属几何的图型（2026-10-23 用户：文字装框不是图）', () => {
  it('变量名/指向 → bipartite', () => {
    const hit = chooseFigureKind('学生问：b = a 之后改 b[0]，变量名指向的到底是不是同一个对象？');
    expect(hit?.kind).toBe('bipartite');
  });
  it('平抛/两个方向 → cartesian-plot（以前会落成 grid 表格）', () => {
    expect(chooseFigureKind('同一时刻水平方向走了几米，竖直方向落了多高？')?.kind).toBe('cartesian-plot');
    expect(chooseFigureKind('平抛的轨迹到底长什么样？')?.kind).toBe('cartesian-plot');
  });
  it('误区/易错 → split-compare；流程推进 → state-strip（2026-10-26 动作诊所）', () => {
    expect(chooseFigureKind('很多同学在这一步容易错：直接拿 60 除以 400')?.kind).toBe('split-compare');
    expect(chooseFigureKind('你这个步骤弄反了，正确做法是先把单位换算过去')?.kind).toBe('split-compare');
    expect(chooseFigureKind('三次握手的第一步是客户端发 SYN，第二步服务端回 SYN+ACK')?.kind).toBe('state-strip');
    expect(chooseFigureKind('这个请求的生命周期分为四个阶段，按流程推进')?.kind).toBe('state-strip');
  });
  it('泛化「对比/区别」不再落任何图型（没有专属几何就不出图）', () => {
    expect(chooseFigureKind('这两种写法有什么区别？')).toBeNull();
    expect(chooseFigureKind('两种方案的请求路径：跨集群往返几次？')).toBeNull();
  });
  it('提示句不再让人退回 grid/compare', () => {
    const line = figureKindHintLine({ kind: 'bipartite', why: '名字与对象是两列' });
    expect(line).not.toContain('grid');
    expect(line).not.toContain('compare');
    expect(line).toContain('不要拿表格充当图');
  });
});

describe('练习泄漏判据：具体交付物指令（2026-10-23 视觉评审三张全泄漏）', () => {
  const leaky = [
    '现在要你办一件事：把这三句捏成一个完整解释句，写完自己查一遍。',
    '先跑三行，把你的结果贴出，再一起填表。',
    '请补全表格的第二行。',
    '你自己用一句话回答：a 和 b 是不是同一个对象？',
  ];
  const fine = [
    '你说说，为什么改 b 会影响到 a？',
    '这一步你觉得问题出在哪？',
    '如果换成 a[:] 呢，会一样吗？',
  ];
  it('命中交付物指令', () => {
    for (const text of leaky) expect(detectExerciseLeakInReply(text)).toBe(true);
  });
  it('普通苏格拉底追问不误伤', () => {
    for (const text of fine) expect(detectExerciseLeakInReply(text)).toBe(false);
  });
});

describe('teaching-visual 服务', () => {
  it('正常：文字描述 → 一张图（prompt 可回溯 + caption 保留 + provider 留痕）', async () => {
    const image = await generateTeachingVisual({ request, messages: [], deps: { generate: okGenerate } });

    expect(image).not.toBeNull();
    expect(image!.url).toBe('https://img.example/ok.png');
    expect(image!.caption).toBe('先把边标上');
    expect(image!.kind).toBe('示意图');
    expect(image!.provider).toBe('agnes');
    // 图 = 一段文字的渲染：最终 prompt 含风格前缀 + 老师原描述
    expect(image!.prompt).toContain('教学示意图');
    expect(image!.prompt).toContain('直角三角形');
    expect(image!.prompt).toContain('两条直角边分别标 3 和 4');
  });

  it('默认停用（owner 终审 2026-09-27）：未显式开开关 → isTeachingVisualEnabled=false，且不生成', async () => {
    delete process.env.TEACHING_VISUAL_ENABLED;
    expect(isTeachingVisualEnabled()).toBe(false);
    const generate = jest.fn();
    const image = await generateTeachingVisual({ request, messages: [], deps: { generate: generate as never } });
    expect(image).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('描述过短/空白 → 不生成（不值得画）', async () => {
    expect(isUsableVisualPrompt({ prompt: '图' })).toBe(false);
    expect(isUsableVisualPrompt({ prompt: '   ' })).toBe(false);
    const generate = jest.fn();
    expect(await generateTeachingVisual({ request: { prompt: '图' }, messages: [], deps: { generate: generate as never } })).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('每任务闸门已放开（owner 2026-09-25）：默认不限张数，已有图仍可再生成', async () => {
    const messages = [messageWithImages(2)];
    expect(resolveTeachingVisualMaxPerTask()).toBe(Number.POSITIVE_INFINITY);
    const generate = jest.fn(async () => ({
      provider: 'agnes',
      attempts: ['agnes'],
      model: 'agnes-image-2.5-flash',
      latencyMs: 1,
      images: [{ url: 'https://img.example/ok.png', provider: 'agnes' }],
    }));
    const image = await generateTeachingVisual({ request, messages, deps: { generate: generate as never } });
    expect(image).not.toBeNull();
    expect(generate).toHaveBeenCalled();
  });

  it('env 可再收紧每任务上限（回滚用）；0 = 不限', async () => {
    process.env.TEACHING_VISUAL_MAX_PER_TASK = '1';
    const messages = [messageWithImages(1)];
    const generate = jest.fn();
    expect(await generateTeachingVisual({ request, messages, deps: { generate: generate as never } })).toBeNull();
    expect(generate).not.toHaveBeenCalled();
    process.env.TEACHING_VISUAL_MAX_PER_TASK = '0';
    expect(resolveTeachingVisualMaxPerTask()).toBe(Number.POSITIVE_INFINITY);
  });

  it('达每会话上限 → 不生成', async () => {
    process.env.TEACHING_VISUAL_MAX_PER_TASK = '5';
    process.env.TEACHING_VISUAL_MAX_PER_SESSION = '2';
    expect(resolveTeachingVisualMaxPerSession()).toBe(2);
    const messages = [messageWithImages(2)];
    expect(countTeachingVisuals(messages)).toBe(2);
    const generate = jest.fn();
    expect(await generateTeachingVisual({ request, messages, deps: { generate: generate as never } })).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('fail-open：生成抛错 → 返回 null，不抛', async () => {
    const boom = (async () => { throw new Error('upstream 502'); }) as never;
    await expect(generateTeachingVisual({ request, messages: [], deps: { generate: boom } })).resolves.toBeNull();
  });

  it('fail-open：上游返回空图 → null', async () => {
    const empty = (async () => ({ provider: 'agnes', attempts: ['agnes'], model: 'm', latencyMs: 1, images: [] })) as never;
    await expect(generateTeachingVisual({ request, messages: [], deps: { generate: empty } })).resolves.toBeNull();
  });

  it('composeTeachingVisualPrompt：风格前缀固定，描述原样保留', () => {
    const prompt = composeTeachingVisualPrompt({ prompt: '两条平行线被一条斜线穿过' });
    expect(prompt).toContain('教学示意图');
    expect(prompt).toContain('两条平行线被一条斜线穿过');
    expect(prompt).toContain('简洁');
    expect(prompt).toContain('构图');
  });

  it('请求体：代码裁决的精确尺寸（横向结构不再被压成方图）', async () => {
    const generate = jest.fn(async () => ({
      provider: 'agnes',
      attempts: ['agnes'],
      model: 'agnes-image-2.5-flash',
      latencyMs: 1,
      images: [{ url: 'https://img.example/ok.png', provider: 'agnes' }],
    }));
    await generateTeachingVisual({
      request: { prompt: '把甲、乙的位置摆成一条线', kind: '流程图' },
      messages: [],
      deps: { generate: generate as never },
    });
    const [body] = generate.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(body).toMatchObject({ size: '1312x736', ratio: '16:9', responseFormat: 'url' });
  });
});

describe('同 prompt 去重（2026-09-26：不重复计费）', () => {
  const composedPrompt = composeTeachingVisualPrompt(request);

  const messageWithPrompt = (imagePrompt: string): TeachingSessionMessage => ({
    role: 'assistant',
    content: '看这里',
    timestamp: '2026-09-26T00:00:00.000Z',
    images: [{ url: 'https://img.example/1.png', caption: null, prompt: imagePrompt, provider: 'agnes', model: 'm', kind: null, createdAt: '2026-09-26T00:00:00.000Z' }],
  });

  it('hasIdenticalVisualPrompt：composed prompt 全等才判真', () => {
    expect(hasIdenticalVisualPrompt([messageWithPrompt(composedPrompt)], composedPrompt)).toBe(true);
    expect(hasIdenticalVisualPrompt([messageWithPrompt('别的图')], composedPrompt)).toBe(false);
    expect(hasIdenticalVisualPrompt([], composedPrompt)).toBe(false);
    expect(hasIdenticalVisualPrompt(null, composedPrompt)).toBe(false);
    expect(hasIdenticalVisualPrompt([messageWithPrompt(composedPrompt)], '')).toBe(false);
  });

  it('本会话已画过同一 composed prompt → 不再生成（generate 不被调用）', async () => {
    const generate = jest.fn();
    const image = await generateTeachingVisual({
      request,
      messages: [messageWithPrompt(composedPrompt)],
      deps: { generate: generate as never },
    });
    expect(image).toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('同会话不同 prompt（老师换了个画法）→ 正常生成', async () => {
    const generate = jest.fn(async () => ({
      provider: 'agnes',
      attempts: ['agnes'],
      model: 'm',
      latencyMs: 1,
      images: [{ url: 'https://img.example/ok.png', provider: 'agnes' }],
    }));
    const image = await generateTeachingVisual({
      request,
      messages: [messageWithPrompt('另一张图的 prompt')],
      deps: { generate: generate as never },
    });
    expect(image).not.toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
  });
});

describe('瞬时失败有界重试（2026-09-26）', () => {
  const okResult = {
    provider: 'agnes',
    attempts: ['agnes'],
    model: 'm',
    latencyMs: 1,
    images: [{ url: 'https://img.example/ok.png', provider: 'agnes' }],
  };

  it('快速 5xx → 重试一次成功（generate 共调用 2 次）', async () => {
    let calls = 0;
    const generate = jest.fn(async () => {
      calls += 1;
      if (calls === 1) throw new ImageError('IMAGE_UPSTREAM_HTTP_ERROR', 'upstream 502', 502);
      return okResult;
    });
    const image = await generateTeachingVisual({ request, messages: [], deps: { generate: generate as never } });
    expect(image).not.toBeNull();
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('非瞬时失败（请求本身无效）→ 不重试直接 fail-open', async () => {
    const generate = jest.fn(async () => {
      throw new ImageError('IMAGE_REQUEST_INVALID', 'bad request');
    });
    const image = await generateTeachingVisual({ request, messages: [], deps: { generate: generate as never } });
    expect(image).toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('4xx → 不重试（请求问题重试必然复现）', async () => {
    const generate = jest.fn(async () => {
      throw new ImageError('IMAGE_UPSTREAM_HTTP_ERROR', 'upstream 400', 400);
    });
    await generateTeachingVisual({ request, messages: [], deps: { generate: generate as never } });
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('失败耗时超预算（模拟真超时 60s）→ 不重试（不把课堂拖两倍）', async () => {
    let clock = 0;
    const generate = jest.fn(async () => {
      throw new ImageError('IMAGE_UPSTREAM_TIMEOUT', 'timed out');
    });
    const image = await generateTeachingVisual({
      request,
      messages: [],
      deps: {
        generate: generate as never,
        // 第一次调用=起始时间，第二次（预算检查）已过去 61s
        now: () => { clock += 61_000; return new Date(clock); },
      },
    });
    expect(image).toBeNull();
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('重试成功后正常返回图（留痕 provider/model/prompt）', async () => {
    let calls = 0;
    const generate = jest.fn(async () => {
      calls += 1;
      if (calls === 1) throw new ImageError('IMAGE_EMPTY_RESULT', '0 images');
      return okResult;
    });
    const image = await generateTeachingVisual({ request, messages: [], deps: { generate: generate as never } });
    expect(image!.provider).toBe('agnes');
    expect(image!.prompt).toContain('直角三角形');
  });
});

describe('教学配图规格（kind/prompt → 精确尺寸 + 同向 ratio，代码裁决）', () => {
  it('横向 → 16:9(1312x736)；对比 → 4:3；层级/纵向 → 3:4；未命中/空 → 1:1', () => {
    expect(resolveTeachingVisualSpec('流程图')).toEqual({ size: '1312x736', ratio: '16:9' });
    expect(resolveTeachingVisualSpec('位置线')).toEqual({ size: '1312x736', ratio: '16:9' });
    expect(resolveTeachingVisualSpec('时序图')).toEqual({ size: '1312x736', ratio: '16:9' });
    expect(resolveTeachingVisualSpec('对比图')).toEqual({ size: '1152x864', ratio: '4:3' });
    expect(resolveTeachingVisualSpec('层级结构')).toEqual({ size: '864x1152', ratio: '3:4' });
    expect(resolveTeachingVisualSpec('示意图')).toEqual({ size: '1024x1024', ratio: '1:1' });
    // 实测：老师常把 kind 写成笼统"示意图"，方向线索在 prompt 里（提示词已要求注明"横向构图"）
    expect(resolveTeachingVisualSpec('示意图', '一条水平位置线，左端标后、右端标前')).toEqual({ size: '1312x736', ratio: '16:9' });
    expect(resolveTeachingVisualSpec('示意图', '一条位置线：甲在前、乙在后')).toEqual({ size: '1312x736', ratio: '16:9' });
    expect(resolveTeachingVisualSpec('示意图', '横向关系用横向构图')).toEqual({ size: '1312x736', ratio: '16:9' });
    expect(resolveTeachingVisualSpec('示意图', '纵向层级结构，上层是总类')).toEqual({ size: '864x1152', ratio: '3:4' });
    // 回归（实测）：横向位置线里出现"用一条竖直虚线标出间隔距离"（描述辅助线），曾被误判成纵向
    expect(
      resolveTeachingVisualSpec('示意图', '一条从左到右的直线小路……用一条竖直虚线标出小明和小红之间的间隔距离。')
    ).toEqual({ size: '1312x736', ratio: '16:9' });
    expect(resolveTeachingVisualSpec(null)).toEqual({ size: '1024x1024', ratio: '1:1' });
    expect(resolveTeachingVisualSpec('')).toEqual({ size: '1024x1024', ratio: '1:1' });
  });
});

describe('教学配图时机（S1：老师用字符画结构）', () => {
  const assistant = (content: string, images: TeachingSessionMessage['images'] = []): TeachingSessionMessage => ({
    role: 'assistant',
    content,
    timestamp: '2026-09-23T00:00:00.000Z',
    ...(images && images.length ? { images } : {}),
  });

  it('detectAsciiStructure：真的字符结构图为真；行文里单个箭头为假', () => {
    expect(detectAsciiStructure('这条线是：甲（前）●———→ 方向 →')).toBe(true);
    expect(detectAsciiStructure('    西 ←───────────────→ 东\n    ┌────┬───────┬───────┐\n        小明     小红')).toBe(true);
    // 实测漏网：只有箭头、且只有一种结构字符（首版 ≥3 且 ≥2 种会漏）
    expect(detectAsciiStructure('**（前面）小明 → 走的方向 → （后面）小红**')).toBe(true)
    expect(detectAsciiStructure('先看方向：甲→乙，再看前后')).toBe(false);
    expect(detectAsciiStructure('')).toBe(false);
    expect(detectAsciiStructure(null)).toBe(false);
  });

  it('上一轮画了字符结构 且 本任务还没配过图 → suggested=true', () => {
    const opportunity = buildVisualOpportunity([assistant('这条线是：甲（前）●———→ 方向 →')]);
    expect(opportunity).not.toBeNull();
    expect(opportunity!.suggested).toBe(true);
    expect(opportunity!.reason).toBe('ascii-structure');
    // 2026-09-27 双通道重构：去向从扩散生图改为**结构图（diagram/mermaid）**，且明确"别再用字符画"
    expect(opportunity!.instruction).toContain('diagram');
    expect(opportunity!.instruction).toContain('mermaid');
    expect(opportunity!.instruction).not.toContain('输出 `visual`');
  });

  it('上一轮没画字符结构 → 不出信号（不是每轮都配图）', () => {
    expect(buildVisualOpportunity([assistant('我们只看一句话：小明在小红后面。')])).toBeNull();
    expect(buildVisualOpportunity([])).toBeNull();
  });

  it('放开每任务一次后：已配过图、但紧邻上一轮又画了字符结构 → 仍出信号（总量由会话上限兜底）', () => {
    const withImage = assistant('…', [{ url: 'https://img/1.png', caption: null, prompt: 'p', provider: 'agnes', model: 'm', kind: null, createdAt: '2026-09-23T00:00:00.000Z' }]);
    // 旧口径：配过图就不再建议 → 现在只看紧邻上一轮是否画了字符结构
    expect(buildVisualOpportunity([assistant('甲（前）●———→ 方向 →'), withImage])).toBeNull();
    expect(buildVisualOpportunity([withImage, assistant('架子 → 案板边 → 盆')])).not.toBeNull();
  });

  it('两个时机开关都关 → 不出信号（回放对照）', () => {
    delete process.env.TEACHING_VISUAL_ENABLED; // 顶层 beforeEach 默认开着 visual，这里一并关掉
    process.env.TEACHING_DIAGRAM_DISABLED = '1';
    expect(buildVisualOpportunity([assistant('甲（前）●———→ 方向 →')])).toBeNull();
  });

  // 位置线时机（Scope B，2026-09-27 语料实证：学生描述完位置关系 → 外化成图请他核验）
  const user = (content: string): TeachingSessionMessage => ({ role: 'user', content, timestamp: '2026-09-27T00:00:00.000Z' });
  const assistantWithFigure = (content: string): TeachingSessionMessage => ({
    role: 'assistant',
    content,
    timestamp: '2026-09-27T00:00:00.000Z',
    figures: [{
      engine: 'svg',
      kind: 'position-line',
      axis: { min: 0, max: 100, unit: '米', ticks: [] },
      marks: [{ at: 20, label: '甲', dir: 'right' }],
      spans: [],
      guides: [],
      caption: null,
    }],
  });

  it('detectPositionDescription：位置关系描述为真；日常用语为假', () => {
    expect(detectPositionDescription('小明在小红后面 40 米，两个人都往右走')).toBe(true);
    expect(detectPositionDescription('甲在前乙在后，相距 20 米，同向追及')).toBe(true);
    expect(detectPositionDescription('我画好了：左边是小明，右边是小红，中间写 40 米')).toBe(true);
    expect(detectPositionDescription('我后面再看这个知识点')).toBe(false);
    expect(detectPositionDescription('这个函数的返回值是什么')).toBe(false);
    expect(detectPositionDescription('')).toBe(false);
  });

  it('学生描述了位置关系 → 建议输出 figure（位置线），而不是 mermaid', () => {
    const opportunity = buildVisualOpportunity([user('小明在小红后面 40 米，两个人都往右走')]);
    expect(opportunity).not.toBeNull();
    expect(opportunity!.reason).toBe('position-description');
    expect(opportunity!.instruction).toContain('figure');
    expect(opportunity!.instruction).toContain('position-line');
  });

  it('同图型上限：默认 3，可用环境变量收紧或放宽，非法值回落默认', () => {
    expect(resolveFigureMaxPerKind(undefined)).toBe(3);
    process.env.TEACHING_FIGURE_MAX_PER_KIND = '1';
    try {
      expect(resolveFigureMaxPerKind()).toBe(1);
    } finally {
      delete process.env.TEACHING_FIGURE_MAX_PER_KIND;
    }
    expect(resolveFigureMaxPerKind('3')).toBe(3);
    expect(resolveFigureMaxPerKind('abc')).toBe(3);
  });

  it('上一轮已摆过位置线 → 不重复摆；会话上限到了 → 不出信号', () => {
    expect(buildVisualOpportunity([assistantWithFigure('摆好了'), user('小明在小红后面 40 米，都往右走')])).toBeNull();
    process.env.TEACHING_FIGURE_MAX_PER_SESSION = '1';
    try {
      // 历史里已有 1 张、且上一轮不是摆图轮 → 会话上限 1 生效，不再出信号
      expect(buildVisualOpportunity([assistantWithFigure('摆好了'), assistant('下一步看速度差'), user('相距 40 米，同向追及，甲在前')])).toBeNull();
    } finally {
      delete process.env.TEACHING_FIGURE_MAX_PER_SESSION;
    }
  });

  // 结构内容时机（2026-10-18 扩图型）：老师上一轮在讲二维/多对多/象限关系
  it('detectStructuralCue：结构词 + 实质长度才为真', () => {
    expect(detectStructuralCue('一条教育建议往往服务多个目标，所以要成对摆放，看清目标和建议之间的多对多映射关系。')).toBe(true);
    expect(detectStructuralCue('对比一下这两种做法：前者看结果，后者看过程。')).toBe(false); // 太短，宁漏不误
    expect(detectStructuralCue('今天我们继续把上一段读一遍，然后你说说你的理解。')).toBe(false);
  });

  it('老师上一轮讲了二维关系 → 建议输出 figure，并带上图型选择表', () => {
    const opportunity = buildVisualOpportunity([
      assistant('评分点可以先整理成一张两维对账表：行是评分点，列是你答案的段落，逐格判断命中还是重复堆砌，这样容易看出漏答。'),
    ]);
    expect(opportunity).not.toBeNull();
    expect(opportunity!.reason).toBe('structure-content');
    expect(opportunity!.instruction).toContain('matrix');
    expect(opportunity!.instruction).toContain('bipartite');
    expect(opportunity!.instruction).toContain('position-line');
  });

  it('上一轮刚出过图 / 总量到顶 → 结构内容信号退让', () => {
    process.env.TEACHING_FIGURE_MAX_PER_SESSION = '1';
    try {
      expect(
        buildVisualOpportunity([
          assistantWithFigure('这是一张对账矩阵，逐格看命中还是重复堆砌。'),
        ]),
      ).toBeNull();
    } finally {
      delete process.env.TEACHING_FIGURE_MAX_PER_SESSION;
    }
  });

  // 任务级时机（2026-10-18）：任务标题本身就是结构关系时，任务开头就该给一次机会
  it('任务本身是二维关系 → task-structure', () => {
    const opportunity = buildVisualOpportunity([assistant('先说说你的想法。')], '把答案逐条归位到自然/社会经济两大角度');
    expect(opportunity).not.toBeNull();
    expect(opportunity!.reason).toBe('task-structure');
    expect(opportunity!.instruction).toContain('出图前先过三关');
  });

  it('上一轮已出过 mermaid → 不再追问；任务不像结构关系 → 不出信号', () => {
    const withDiagram: TeachingSessionMessage = {
      role: 'assistant',
      content: '先说说你的想法。',
      timestamp: '2026-10-18T00:00:00.000Z',
      diagrams: [{ engine: 'mermaid', code: 'flowchart TD\nA-->B', caption: null }],
    };
    expect(buildVisualOpportunity([withDiagram], '把答案逐条归位到自然/社会经济两大角度')).toBeNull();
    expect(buildVisualOpportunity([assistant('先说说你的想法。')], '读一遍这段材料并复述大意')).toBeNull();
  });

  it('2026-11-24：纯数值表任务 → 不拿 matrix/figure 冒充数据表', () => {
    const table = [
      '| 时间 | 客流 |',
      '| --- | --- |',
      '| 15:00 | 23 |',
      '| 16:00 | 27 |',
      '| 17:00 | 19 |',
      '| 18:00 | 24 |',
    ].join('\n');
    expect(buildVisualOpportunity(
      [assistant('先说说你的想法。')],
      '读一条 15:00—18:00 的客流表，指出最高的一格',
      table,
    )).toBeNull();
  });

  it('2026-11-24：数值表但确实要画曲线 → 仍允许 cartesian-plot', () => {
    const table = '| 时间 | 客流 |\n| 15:00 | 23 |\n| 16:00 | 27 |';
    const opportunity = buildVisualOpportunity(
      [assistant('先说说你的想法。')],
      '读一条客流曲线，看下午的走势',
      table,
    );
    expect(opportunity).not.toBeNull();
    expect(opportunity!.kindHint).toBe('cartesian-plot');
  });
});

describe('论证/分类课：整节课不建板书（isArgumentClassificationTask，2026-11-27）', () => {
  it('标题/描述/验收里有「前提/结论 + 哪一句/指出」→ 判真（板面即答案）', () => {
    expect(isArgumentClassificationTask({
      title: '先把一段话拆成前提与结论',
      description: '认清一段议论里哪一句是它想让你接受的结论、哪几句是拿来支撑它的前提。',
      acceptanceCriteria: 'A 组能指出结论是哪一句、两条前提各是哪句。',
    })).toBe(true);
    expect(isArgumentClassificationTask({ material: '① … ② … ③ 所以说…站不住。' })).toBe(false);
  });

  it('普通内容课/无数值关系任务 → 不误伤板书', () => {
    expect(isArgumentClassificationTask({
      title: '糖酵解发生在细胞质还是线粒体',
      description: '把三个阶段各自的场所与产物对上。',
      material: '阶段｜场所｜产物',
    })).toBe(false);
  });
});

describe('防答案泄漏硬闸门（detectArgumentClassificationAsk，2026-11-27 论证课）', () => {
  it('问「这一句是前提还是结论 / 哪一句在给另一句撑腰」→ 图即答案，整张不出', () => {
    expect(detectArgumentClassificationAsk(
      '所以说他以教人说话为业，站不住——这一句，是被理由撑着的那句，还是拿来撑别人的那句？',
    )).toBe(true);
    expect(detectArgumentClassificationAsk('这两句里，哪一句是结论，哪一句是前提？')).toBe(true);
    expect(detectArgumentClassificationAsk('你觉得哪句在支撑哪句？')).toBe(true);
  });

  it('陈述结论 / 一般提问 → 不误判，正常配图', () => {
    expect(detectArgumentClassificationAsk('这段话的结论是第三句，因为前两句在撑它。')).toBe(false);
    expect(detectArgumentClassificationAsk('你看这一步为什么会失败？')).toBe(false);
    expect(detectArgumentClassificationAsk('')).toBe(false);
  });
});

describe('防答案泄漏硬闸门（detectExerciseLeakInReply，2026-09-24 配图审计）', () => {
  it('真实泄漏样本：同轮布置"你自己排位置"→ 判真', () => {
    // 审计样本 1 的原话（消息 [10]）
    expect(detectExerciseLeakInReply(
      '先不急着查账。我想请你在纸上（或者就在这里用文字）把这些位置横着排一遍，每个位置后面标一句「这时它还是不是一整袋」',
    )).toBe(true);
    expect(detectExerciseLeakInReply('请你把它排成一条时间线，从进货到卖出。')).toBe(true);
    expect(detectExerciseLeakInReply('在纸上画一条位置线，标出前后。')).toBe(true);
    expect(detectExerciseLeakInReply('你先摆一下这几个环节，我们再往下走。')).toBe(true);
  });

  it('正常讲解/不布置动手练习 → 判假（不误伤配图）', () => {
    expect(detectExerciseLeakInReply(
      '同样一样东西，在店里换过几个位置、被人动过之后，它在账上能对上的那个"数"就变了。第一次在架子上，是「一袋25公斤」。',
    )).toBe(false);
    expect(detectExerciseLeakInReply('这就是整件事的根子——没人记它什么时候从"整袋"变成了"半袋"。')).toBe(false);
    expect(detectExerciseLeakInReply('')).toBe(false);
    expect(detectExerciseLeakInReply(null)).toBe(false);
  });

  it('让学生整理成品再交（2026-10-23 第五批外审 #4 原句）→ 判真', () => {
    expect(detectExerciseLeakInReply(
      '你可以把 0.45 m 和 1.25 m 那两行整理成一张能直接贴进报告的小表。',
    )).toBe(true);
    expect(detectExerciseLeakInReply('把这张表贴进报告，明天交。')).toBe(true);
    expect(detectExerciseLeakInReply('你自己先列一张表，再给我看。')).toBe(true);
    // 不是布置交付物的普通说法不该误伤
    expect(detectExerciseLeakInReply('下面这张表是我整理的，你看看哪里对不上。')).toBe(false);
  });
});

describe('课中图不挂结论注（stripInLessonAnnotations，2026-10-23 用户硬指令）', () => {
  it('note 与 caption 一律去掉，几何原样保留', () => {
    const figure = {
      kind: 'cartesian-plot',
      caption: '两个球同时落地',
      spec: { x: { min: 0, max: 3 }, y: { min: 0, max: 1 }, note: '竖直方向完全相同，水平方向才随速度变', series: [{ name: 'a', points: [[0, 1], [1, 0]] }] },
    };
    const out = stripInLessonAnnotations(figure);
    expect(out.caption).toBeUndefined();
    expect(out.spec.note).toBeUndefined();
    expect(out.spec.series).toHaveLength(1);
    expect(out.kind).toBe('cartesian-plot');
  });

  it('本来没有注的图原样返回', () => {
    const bare = { kind: 'venn', spec: { left: { head: '甲' } } };
    expect(stripInLessonAnnotations(bare)).toEqual(bare);
  });
});

describe('读图题不出图：追问句的答案已经在图上（2026-10-23 广度扫测 4/4 拦中）', () => {
  const figure = {
    kind: 'cartesian-plot',
    spec: {
      x: { min: 0, max: 4, ticks: [0, 2, 4] },
      y: { min: 0, max: 5, ticks: [0, 5] },
      series: [{ name: '速度', form: 'linear', k: 1, b: 0 }],
      marks: [{ at: [2, 2], label: '交点' }],
    },
  };

  it('让学生读图/指出答案 → 本轮不出图', () => {
    expect(shouldWithholdFigureForQuestion(figure, '现在请你指着图告诉我：曲线和 x 轴交在哪两个数上？')).toBe(true);
    expect(shouldWithholdFigureForQuestion(figure, '你对着图跟我说一句：这道口子最宽的地方落在时间轴的哪一段？')).toBe(true);
  });

  it('问「为什么」的追问照常出图（图是结构，不是答案）', () => {
    expect(shouldWithholdFigureForQuestion(figure, '两条曲线弯得差那么多，为什么每一刻它们都在同一高度？')).toBe(false);
  });

  it('没有正文 / 空图 → 不拦', () => {
    expect(shouldWithholdFigureForQuestion(figure, '')).toBe(false);
    expect(shouldWithholdFigureForQuestion({ kind: 'venn', spec: {} }, '它在图的哪里？')).toBe(false);
  });

  it('问句后面跟一句收尾指令，仍算追问', () => {
    expect(endsWithQuestion('在光补偿点那一刻，净光合是多少？\n用你自己的话说一句就行。')).toBe(true);
    expect(endsWithQuestion('两个球的落地时间都是 0.4 s，水平位移差一倍。')).toBe(false);
  });
});

describe('悬空图引用剥离（hasDanglingFigureReference / stripDanglingFigureReferences，A/B 报告 D10）', () => {
  it('识别指向不存在的图的引用：括号指引 + 第一人称"我画了…"声称', () => {
    expect(hasDanglingFigureReference('我画了一个结构示意（见图），你对照一下。')).toBe(true);
    expect(hasDanglingFigureReference('这一步看（见下图）就明白了。')).toBe(true);
    expect(hasDanglingFigureReference('我画好了结构图，你可以对照。')).toBe(true);
  });

  it('不误伤：祈使句/正常讲解/无图引用词 → 判假', () => {
    expect(hasDanglingFigureReference('你可以自己画一张流程图试试。')).toBe(false);
    expect(hasDanglingFigureReference('这里的关键是把顺序理清楚，从进货到卖出。')).toBe(false);
    expect(hasDanglingFigureReference('')).toBe(false);
    expect(hasDanglingFigureReference(null)).toBe(false);
  });

  it('识别「摆成图了/图上/照着图/箭头」等真实课堂变体（2026-10-28 f6/f7/f9 实拍）', () => {
    expect(hasDanglingFigureReference('这条链我摆成图了，你对着箭头上的字核一遍就行。')).toBe(true);
    expect(hasDanglingFigureReference('三处的先后看图，你只需盯住最后那个还没填的空。')).toBe(true);
    expect(hasDanglingFigureReference('图上两个问号，就是这条关系在两侧各占的位置。')).toBe(true);
    expect(hasDanglingFigureReference('你照着图，用自己的话说一遍整条。')).toBe(true);
    expect(hasDanglingFigureReference('下面这张图把 b 固定成同一个值，只让 k 变号。')).toBe(true);
    expect(hasDanglingFigureReference('白板上已经有这条直线了，y = 2x + 1。')).toBe(true);
  });

  it('真实变体剥离后逐字成句（不是"不含某些词"就算过）', () => {
    const samples: Array<[string, string]> = [
      ['这条链我摆成图了，你对着箭头上的字核一遍就行。核完选一下下面这道：', '你核一遍就行。核完选一下下面这道：'],
      ['三处的先后看图，你只需盯住最后那个还没填的空。把它的行号补给我。', '三处的先后，你只需盯住最后那个还没填的空。把它的行号补给我。'],
      ['图上两个问号，就是这条关系在两侧各占的位置。下面这道小题你选一下。', '两个问号，就是这条关系在两侧各占的位置。下面这道小题你选一下。'],
      ['图里这条关系已经摆好了：同一个温度轴，往上往下各占一边。你照着图，用自己的话说一遍整条。', '这条关系已经摆好了：同一个温度轴，往上往下各占一边。用自己的话说一遍整条。'],
      ['我把两条对比画在图里了，你先只看一眼：它们 b 一样、k 一个正一个负。', '我已经把两条对比整理了一遍，你先只看一眼：它们 b 一样、k 一个正一个负。'],
    ];
    for (const [sample, expected] of samples) {
      expect(stripDanglingFigureReferences(sample)).toBe(expected);
    }
  });

  /**
   * 2026-11-03 收口：改写口径从「把指代换成一个中性短语」改成「删掉指代本身」。
   * 上一版换进去的是**新的指代对象**（板上→「刚才的对比」、这张图→「下面的对比」），
   * 真人原句一过就露馅——「看这张对照图，左右两栏并排摆着了」被改成
   * 「下面的对比，左右刚才左右对照的两组」（读不通），而屏上根本没有「刚才的对比」这东西。
   * 本用例把"不许引入新指代对象"与"读得通"钉成断言。
   */
  it('删指代而不换新指代：析出文本里不出现凭空造的指代对象，也不留悬空标点', () => {
    const samples = [
      '板上这张图把「总迟到」拆成了两栏——左边是常识解释，右边是心理学解释。',
      '看这张对照图，左右两栏并排摆着了，你自己对一眼。',
      '再看板上两个圈。',
      '图上两个圈，你看中间重叠那格。',
      '图已经放到板上了——左边那圈是常识解释，右边那圈是心理学解释。',
      '白板上已经有这条直线了，y = 2x + 1。',
      '这张结构图就是这两步的先后顺序。',
      '为了帮你把这张图看得更清楚，我画了一个结构示意（见图），你对照一下自己刚填好的三条线。',
    ];
    for (const sample of samples) {
      const out = stripDanglingFigureReferences(sample);
      expect(out).not.toMatch(/刚才的对比|下面的对比|刚才的顺序|刚才那两处/);
      expect(out).not.toMatch(/[看对照顾盯按]着?图|图上|图里|箭头|板上|白板/);
      expect(out).not.toMatch(/^[，,、；;—]/);
      expect(out).not.toMatch(/[，,]{2}|[，,]\s*[。！？]/);
    }
  });

  it('真人走查原句逐条对齐（2026-11-03 心理课 · 学员实拍）', () => {
    const samples: Array<[string, string]> = [
      ['板上这张图把「总迟到」拆成了两栏——左边是常识解释，右边是心理学解释。', '「总迟到」拆成了两栏——左边是常识解释，右边是心理学解释。'],
      ['看这张对照图，左右两栏并排摆着了，你自己对一眼。', '你自己对一眼。'],
      ['再看板上两个圈。', '再看两个圈。'],
      ['图上两个圈，你看中间重叠那格。', '两个圈，你看中间重叠那格。'],
      ['图已经放到板上了——左边那圈是常识解释，右边那圈是心理学解释，中间重叠那格是它们共用的起点。', '左边那圈是常识解释，右边那圈是心理学解释，中间重叠那格是它们共用的起点。'],
    ];
    for (const [sample, expected] of samples) {
      expect(stripDanglingFigureReferences(sample)).toBe(expected);
    }
  });

  it('删指代不会拼出叠词（2026-11-03 心理课真人走查实锤）', () => {
    // 原句「板上这张对照图把「总迟到」拆成了两栏」曾因两条替换规则各改写一次，拼出
    // 「刚才的对比下面的对比把…」。改为删除后不再有替换短语，本用例守住这个结果。
    const out = stripDanglingFigureReferences('板上这张对照图把「总迟到」拆成了两栏——左边是常识解释，右边是心理学解释。');
    expect(out).not.toMatch(/(?:刚才的对比|下面的对比)\s*(?:刚才的对比|下面的对比)/);
    expect(out).toContain('拆成了两栏');
    expect(out).toContain('左边是常识解释');
  });

  it('「下面这张图/白板上」等无动词指代也被剥离（2026-10-29 真 LLM 实测变体）', () => {
    const out = stripDanglingFigureReferences('下面这张图把 b 固定成同一个值，只让 k 从正变到负。');
    expect(out).not.toContain('图');
    expect(out).toContain('b 固定成同一个值');
  });

  it('「我把 X 画在图里了」也被剥离，且保留对比对象（2026-10-29 真 LLM 实测变体）', () => {
    const out = stripDanglingFigureReferences('我把两条对比画在图里了，你先只看一眼：它们 b 一样、k 一个正一个负。');
    expect(out).not.toContain('图里');
    expect(out).toContain('两条对比');
    expect(out).toContain('一个正一个负');
  });

  it('「看这张对照图 / 那张结构图」这类「指代词+修饰语+图」也被识别并剥离（2026-11-02 走查实锤）', () => {
    // 旧正则要求「这张」与「图」紧邻，中间夹「对照/结构」就整条漏网——真课堂上出现的正是这种。
    expect(hasDanglingFigureReference('看这张对照图，左右两栏并排摆着了，你自己对一眼。')).toBe(true);
    expect(hasDanglingFigureReference('这张结构图就是这两步的先后顺序。')).toBe(true);
    expect(hasDanglingFigureReference('那张关系图里 b 一样、k 一个正一个负。')).toBe(true);
    const out = stripDanglingFigureReferences('看这张对照图，左右两栏并排摆着了，你自己对一眼。');
    expect(out).not.toMatch(/(?:这|那)(?:张|幅|个|块)[^，。；！？\n]{0,4}?图/);
    expect(out).not.toMatch(/左右两栏|摆着了/);
    expect(out).toContain('你自己对一眼');
  });

  it('不误伤：无修饰的「左右两列」保留（markdown 表格真的有列）', () => {
    expect(hasDanglingFigureReference('上一轮的分叉就在第一行：左右两列一比就清楚了。')).toBe(false);
    expect(stripDanglingFigureReferences('上一轮的分叉就在第一行：左右两列一比就清楚了。'))
      .toContain('左右两列');
  });

  it('「图已经放到板上了」整段删掉，不留下「图已经放到了」半句（2026-11-03 心理课真人走查实锤）', () => {
    const out = stripDanglingFigureReferences('图已经放到板上了——左边那圈是常识解释，右边那圈是心理学解释，中间重叠那格是它们共用的起点。');
    expect(out).not.toMatch(/板上|放到了|放到/);
    expect(out.startsWith('左边那圈是常识解释')).toBe(true);
    expect(out).toContain('中间重叠那格是它们共用的起点');
  });

  it('剥离后不留悬空括号/重复标点（D10 逐字稿样本）', () => {
    const sample = '为了帮你把这张图看得更清楚，我画了一个结构示意（见图），你对照一下自己刚填好的三条线。';
    const out = stripDanglingFigureReferences(sample);
    expect(out).not.toContain('（见图）');
    expect(out).not.toContain('我画了');
    expect(out).not.toContain('，，');
    expect(out).not.toContain(' 。');
    expect(out).toContain('你对照一下自己刚填好的三条线');
  });
});

describe('同图去重（2026-10-19 地理课实跑：同一张三格表连出两次）', () => {
  const figure = (spec: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    engine: 'svg',
    kind: 'bins',
    spec,
    caption: null,
    ...extra,
  });
  const assistant = (figures: unknown[]) =>
    ({ role: 'assistant', content: '看这张表', figures } as unknown as TeachingSessionMessage);

  it('上一轮没有图 → 出', () => {
    expect(shouldEmitTeachingFigure([{ role: 'assistant', content: '先说说看' } as TeachingSessionMessage], figure({ bins: [{ label: '甲' }] }))).toBe(true);
  });

  it('与上一轮完全相同（kind + 规格）→ 丢；换配色/换说明句仍算同一张', () => {
    const spec = { bins: [{ label: '可迁移', items: [{ label: '气候' }] }] };
    const messages = [assistant([figure(spec, { palette: 'earth', caption: '旧说明' })])];
    expect(shouldEmitTeachingFigure(messages, figure(spec, { palette: 'tech', caption: '新说明' }))).toBe(false);
  });

  it('只改了图内标题/脚注（结构一字未变）→ 仍算同一张', () => {
    const base = { bins: [{ label: '可迁移', items: [{ label: '气候' }] }] };
    const before = [assistant([figure({ ...base, title: '旧标题', note: '旧脚注' })])];
    const after = figure({ ...base, title: '新标题', note: '学生补了一句措辞后的新脚注' });
    expect(shouldEmitTeachingFigure(before, after)).toBe(false);
  });

  it('同样的分类轴再画一张 → 不出（2026-10-20 实跑：一节里三张 bins，只改了措辞与条目数）', () => {
    // 判据从「条目变了就出」收紧为「bins 的标签没变就是同一张分类图」：
    // 修的是「老师每轮都在摆同一张表」——新条目该进正文，不该再画一遍。
    const before = [assistant([figure({ bins: [{ label: '可迁移', items: [{ label: '气候' }] }] })])];
    const after = figure({ bins: [{ label: '可迁移', items: [{ label: '气候' }, { label: '地形' }] }] });
    expect(shouldEmitTeachingFigure(before, after)).toBe(false);
  });

  it('分类轴换了 → 出（换的是问题，不是措辞）', () => {
    const before = [assistant([figure({ bins: [{ label: '可迁移' }] })])];
    const after = figure({ bins: [{ label: '不可迁移' }] });
    expect(shouldEmitTeachingFigure(before, after)).toBe(true);
  });

  it('换图型 → 出', () => {
    const messages = [assistant([{ engine: 'svg', kind: 'compare', spec: { left: {}, right: {} } }])];
    expect(shouldEmitTeachingFigure(messages, figure({ bins: [{ label: '甲' }] }))).toBe(true);
  });

  it('空图 / 无消息 → 不出（不落空壳）', () => {
    expect(shouldEmitTeachingFigure([], null)).toBe(false);
    expect(shouldEmitTeachingFigure(null, figure({ bins: [{ label: '甲' }] }))).toBe(true);
  });
});

describe('视觉教具路由（2026-10-20：形状由内容裁决，不靠模型自觉）', () => {
  it('靶盘：信度/效度类内容路由到 bullseye', () => {
    expect(chooseFigureKind('信度是稳不稳，效度是准不准，点打在靶心附近才算准')?.kind).toBe('bullseye');
    expect(chooseFigureKind('这两个指标每次测都一致，但系统性偏差很稳定')?.kind).toBe('bullseye');
  });

  it('闭环 / 交集 / 二分 / 辐射各自命中', () => {
    expect(chooseFigureKind('这四个部件是一个闭环，一轮结束还要回到起点')?.kind).toBe('cycle');
    expect(chooseFigureKind('这两个动作词最容易混，边界在哪儿要摆出来')?.kind).toBe('venn');
    expect(chooseFigureKind('一条建议往往同时服务两个目标，是多对多')?.kind).toBe('bipartite');
    expect(chooseFigureKind('幼儿园五大领域，一个总概念长出的子领域')?.kind).toBe('tree');
  });

  it('权衡 / 对账 仍按语义落形状；层级与归类改用正文（图型已退役）', () => {
    expect(chooseFigureKind('这是取舍，要看哪边更重')?.kind).toBe('balance');
    expect(chooseFigureKind('逐条核一核对账，看哪一格漏了')?.kind).toBe('matrix');
    // 2026-10-23 用户拍板：阶梯/分栏/对照表都是「文字装框」，不再出图
    expect(chooseFigureKind('先过后一个门槛，再逐级往上')).toBeNull();
    expect(chooseFigureKind('把这个概念归位，分到三类里')).toBeNull();
    expect(chooseFigureKind('对比两种写法的区别')).toBeNull();
  });

  it('没有结构线索 / 空文本 → 不路由（沿用原指南，不硬塞形状）', () => {
    expect(chooseFigureKind('今天我们把这段话读完')).toBeNull();
    expect(chooseFigureKind('')).toBeNull();
    expect(chooseFigureKind(null)).toBeNull();
  });

  it('提示句：命中时写出 kind 与理由；未命中返回空串', () => {
    const line = figureKindHintLine(chooseFigureKind('信度和效度'));
    expect(line).toContain('kind=bullseye');
    expect(line).toContain('稳不准');
    expect(figureKindHintLine(null)).toBe('');
  });
});

describe('路由已接进本轮输入（不是只写了个纯函数）', () => {
  const msg = (role: string, content: string) => ({ role, content, timestamp: Date.now() } as unknown as TeachingSessionMessage);

  it('讲信度×效度的回合：instruction 里带 kind=bullseye', () => {
    const opportunity = buildVisualOpportunity(
      [msg('assistant', '信度是稳不稳，效度是准不准：一组点聚不聚、偏不偏，是两件事。')],
      '区分信度与效度',
    );
    expect(opportunity?.suggested).toBe(true);
    expect(opportunity?.instruction).toContain('kind=bullseye');
  });

  it('讲闭环的回合：instruction 里带 kind=cycle', () => {
    const opportunity = buildVisualOpportunity(
      [msg('assistant', '这四个部件是一个闭环，一轮走完还要回到起点。')],
      '四部件为什么是一个环',
    );
    expect(opportunity?.instruction).toContain('kind=cycle');
  });

  it('没有结构线索：不硬塞形状（instruction 里不出现 kind=）', () => {
    const opportunity = buildVisualOpportunity([msg('assistant', '先把这段材料读完，读完我们再聊。')], '读材料');
    expect(opportunity?.instruction.includes('kind=') ?? false).toBe(false);
  });
});

describe('节奏兜底已停用（2026-10-23 视觉评审：凑出来的图全是批改话术）', () => {
  const turn = (role: 'assistant' | 'user', content: string, figures?: unknown[]) => ({
    role,
    content,
    timestamp: '2026-10-20T13:00:00.000Z',
    ...(figures ? { figures } : {}),
  } as unknown as TeachingSessionMessage);

  const qa: TeachingSessionMessage[] = [];
  for (let i = 0; i < 7; i += 1) {
    qa.push(turn('assistant', `你说得对，再往前走一步：想一想它凭什么是这样？第 ${i} 问。`));
    qa.push(turn('user', `因为它本来就该这样。第 ${i} 答。`));
  }

  it('连续多轮无图不再强制出图（没有学科关系可画就不画）', () => {
    expect(buildVisualOpportunity(qa, '把日志比对接回共识层')).toBeNull();
  });

  it('本课已出过图也不因「隔了 6 轮」再触发', () => {
    const withFigure = [turn('assistant', '先把这条时间线收一下。', [{ kind: 'position-line' }]), ...qa];
    expect(buildVisualOpportunity(withFigure, '把日志比对接回共识层')).toBeNull();
  });
});

describe('形状路由：架构/请求链路不再出对照图（compare 已退役）', () => {
  it('讲架构选型时不再路由到 compare——这类内容用正文讲', () => {
    const hit = chooseFigureKind('架构选型：为什么自研 Raft 而不是继续用 ZooKeeper，要跨集群往返几次？');
    expect(hit).toBeNull();
    const opportunity = buildVisualOpportunity(
      [{ role: 'assistant', content: '外置 ZooKeeper 要跨集群再往返一次，自研 Raft 把共识内置进业务进程。', timestamp: '2026-10-20T00:00:00.000Z' }] as unknown as TeachingSessionMessage[],
      '架构选型：为什么自研 Raft 而不是继续用 ZooKeeper',
    );
    expect(opportunity?.instruction || '').not.toContain('kind=compare');
  });
});

describe('去重加严：同义改写与同类数量上限（2026-10-20 实跑：一节 5 张 bins）', () => {
  const msgWith = (figures: unknown[]) => ({
    role: 'assistant', content: '这轮收个尾。', timestamp: '2026-10-20T00:00:00.000Z', figures,
  } as unknown as TeachingSessionMessage);
  const bins = (labels: string[]) => ({ engine: 'svg', kind: 'bins', spec: { bins: labels.map((l) => ({ label: l, items: [] })) } });

  it('同一分类换个说法（漏判（有信号没停）→ 漏判（该停没停））→ 不出', () => {
    const before = [msgWith([bins(['漏判（有信号没停）', '误判（不该停却停）'])])];
    const after = bins(['漏判（该停没停）', '误判：不该停']);
    expect(shouldEmitTeachingFigure(before, after)).toBe(false);
  });

  it('换了一套分类轴（力类依据 vs 运动状态依据）→ 照出', () => {
    const before = [msgWith([bins(['漏判', '误判'])])];
    const after = bins(['力类依据', '运动状态依据']);
    expect(shouldEmitTeachingFigure(before, after)).toBe(true);
  });

  it('同一图型到 3 张就停手（第四种分类改走文字）', () => {
    const messages = [
      msgWith([bins(['甲一', '甲二'])]),
      msgWith([bins(['乙一', '乙二'])]),
      msgWith([bins(['丙一', '丙二'])]),
    ];
    expect(shouldEmitTeachingFigure(messages, bins(['丁一', '丁二']))).toBe(false);
  });
});

describe('图内数字 vs 正文数字（走查 #15：同一回合两套数）', () => {
  const figure = {
    engine: 'svg',
    kind: 'position-line',
    axis: { min: 0, max: 5, unit: '%' },
    marks: [
      { at: 3.9, label: '新组最高 3.9%', dir: 'none' as const },
      { at: 3.0, label: '新组最低 3.0%', dir: 'none' as const },
    ],
    spans: [{ from: 3.0, to: 3.9, label: '新组自己晃 0.9 个点' }],
    caption: null,
  };

  it('只取标签里的数字，跳过 axis / caption / kind', () => {
    const numbers = collectFigureNumbers(figure);
    expect(numbers).toContain('3.9');
    expect(numbers).toContain('0.9');
    // axis.min/max 是渲染域，不是教学事实
    expect(numbers).not.toContain('5');
  });

  it('两边数字完全不重合 → 判定图文打架；有交集/正文没数 → 不判', () => {
    expect(figureNumbersFightReply(figure, '新组 3.8% 到 3.1%，旧组 3.6% 到 2.9%，各自晃出 0.7 个点')).toBe(true);
    expect(figureNumbersFightReply(figure, '新组最高 3.9%，最低 3.0%，晃了 0.9 个点')).toBe(false);
    expect(figureNumbersFightReply(figure, '先别急着改，想想要量什么')).toBe(false);
    expect(collectReplyNumbers('3.8% 到 3.1%').has('3.8')).toBe(true);
  });
});


describe('出图动机留痕（2026-10-21：为什么调用，由代码回答）', () => {
  it('时间先后线索：竞态类描述能被判为 time-order 时机，并带回命中片段', () => {
    const messages = [
      { role: 'user' as const, content: '我发现先发出的那个请求反而后返回，回来就把新结果覆盖了', timestamp: 't1' },
    ] as TeachingSessionMessage[];
    const opportunity = buildVisualOpportunity(messages, '搜索框竞态');
    expect(opportunity?.reason).toBe('time-order');
    expect(opportunity?.kindHint).toBe('position-line');
    expect(opportunity?.ruleWhy).toContain('时间轴');
    expect(opportunity?.matched?.some((c) => ['先发', '返回', '覆盖'].includes(c))).toBe(true);
  });

  it('空间词判据仍只认空间描述，不会把时间词算成位置描述', () => {
    expect(matchPositionCues('甲在乙前面 20 米，两人都向东走')).toEqual(expect.arrayContaining(['前面', '向东']));
    expect(matchPositionCues('先发出的请求后返回，结果被覆盖')).toEqual([]);
    expect(matchTimeOrderCues('先发出的请求后返回，结果被覆盖').length).toBeGreaterThan(0);
  });
});

describe('时间先后线索的词表覆盖（2026-10-21 实跑）', () => {
  it('学生用「响应回来 / 发的时候」这类口语描述也能命中', () => {
    const line = '左边要是重新数当前的输入，那旧响应回来时看到的“当前输入”是上海，它自己发的时候也是上海';
    const cues = matchTimeOrderCues(line);
    expect(cues.length).toBeGreaterThan(0);
    expect(cues).toEqual(expect.arrayContaining(['响应', '回来', '发的时候']));
  });
});

describe('会话级闸门改读库侧表 + 图型配额按证据等级（2026-10-22）', () => {
  const fig = (kind: string, label: string) => ({
    kind,
    spec: { left: { head: label, items: [label] }, right: { head: label + '2', items: [label + '2'] } },
  });

  it('已落库的同骨架图会被拦下（相似度阈值不再是摆设）', () => {
    const existing = [fig('compare', '把属性删掉')];
    expect(shouldEmitFigureAmong(existing, fig('compare', '把属性删掉'))).toBe(false);
  });

  it('换了一套结构的图照出', () => {
    const existing = [fig('compare', '把属性删掉')];
    const next = { kind: 'compare', spec: { left: { head: '外置协调', chain: [{ label: '共识一' }] }, right: { head: '内置共识', chain: [{ label: '状态机' }] } } };
    expect(shouldEmitFigureAmong(existing, next)).toBe(true);
  });

  it('同图型已满 3 张 → 不再出（内存旧实现里这条也失效过）', () => {
    const existing = [fig('bins', '甲'), fig('bins', '乙'), fig('bins', '丙')];
    expect(shouldEmitFigureAmong(existing, fig('bins', '丁'))).toBe(false);
  });

  it('配额按证据等级分配：位置线 4、对照 3、阶梯 2', () => {
    expect(figureKindCap('position-line', '')).toBe(4);
    expect(figureKindCap('matrix', '')).toBe(4);
    expect(figureKindCap('compare', '')).toBe(3);
    expect(figureKindCap('ladder', '')).toBe(2);
    expect(figureKindCap('balance', '')).toBe(2);
  });

  it('环境变量显式设置时统一覆盖（回归：运维仍能一键收紧）', () => {
    expect(figureKindCap('position-line', '1')).toBe(1);
    expect(figureKindCap('ladder', '5')).toBe(5);
  });

  it('证据等级表覆盖全部图型，未知图型按 D 处理', () => {
    expect(FIGURE_KIND_EVIDENCE['position-line']).toBe('A');
    expect(FIGURE_KIND_EVIDENCE.ladder).toBe('D');
    expect(figureKindCap('未注册图型', '')).toBe(2);
  });
});

describe('读图题脱敏不扣图（maskFigureForQuestion，2026-10-24 外部讨论定案）', () => {
  const plot = {
    kind: 'cartesian-plot',
    spec: {
      x: { min: 0, max: 4 }, y: { min: 0, max: 1 },
      series: [{ name: '抛物线', form: 'parabola', a: -1, b: 0, c: 1 }],
      marks: [{ at: [1, 0], label: '交点 (1,0)' }, { at: [3, 0], label: '交点 (3,0)' }],
      guides: [{ axis: 'y', at: 0.75, label: 't=0.1s · 0.75m' }, { axis: 'y', at: 0.6, label: '同高参照' }],
    },
  };

  it('读图题：点标签挖空成？，带数值的辅助线标签挖掉数值，曲线照常', () => {
    const out = mustMask(maskFigureForQuestion(plot, '现在请你指着图告诉我：曲线和 x 轴交在哪两个数上？'));
    expect(out).not.toBeNull();
    expect(out.spec.marks.map((m) => m.label)).toEqual(['？', '？']);
    expect(out.spec.series).toHaveLength(1);
    expect(out.spec.guides[0].label).not.toMatch(/\d/);
    expect(out.spec.guides[1].label).toBe('同高参照');
  });

  it('非读图轮：原样返回（同一引用语义）', () => {
    expect(maskFigureForQuestion(plot, '两条曲线弯得差那么多，为什么每一刻同高？')).toEqual(plot);
  });

  it('concept-map 复述题：关系名挖空成？，结构照常', () => {
    const cm = { kind: 'concept-map', spec: { nodes: [{ id: 'a', label: '市场' }], edges: [{ from: 'a', to: 'b', label: '需求拉动' }] } };
    const out = mustMask(maskFigureForQuestion(cm, '从海面出发把这几个环节按顺序说一遍，谁推动谁？'));
    expect(out.spec.edges[0].label).toBe('？');
    expect(out.spec.nodes[0].label).toBe('市场');
  });

  it('split-compare 读图题：delta 结论挖空、两栏与分叉行高亮保留（不空壳）', () => {
    const sc = {
      kind: 'split-compare',
      spec: {
        left: { head: '错法', rows: [{ label: '60 ÷ 400' }] },
        right: { head: '正解', rows: [{ label: '60 × 400 ÷ 1000' }] },
        delta: { label: '分叉在第一步：先换算', at: 1 },
      },
    };
    const out = mustMask(maskFigureForQuestion(sc, '两栏在哪一步分岔？为什么是那一步？'));
    expect(out).not.toBeNull();
    expect(out.spec.delta.label).toBe('？');
    expect(out.spec.delta.at).toBe(1);
    expect(out.spec.left.rows[0].label).toBe('60 ÷ 400');
  });

  it('state-strip 读图题：帧名骨架保留、帧内状态挖空', () => {
    const st = {
      kind: 'state-strip',
      spec: {
        frames: [
          { label: 'SYN', items: ['客户端 SYN_SENT'] },
          { label: 'SYN+ACK', items: ['服务端 SYN_RCVD'] },
        ],
      },
    };
    const out = mustMask(maskFigureForQuestion(st, '看图说：每一步双方的状态分别是什么？'));
    expect(out).not.toBeNull();
    expect(out.spec.frames[0].label).toBe('SYN');
    expect(out.spec.frames[1].items).toEqual(['？']);
  });

  it('split-compare 纠错产出轮：正确栏答案行挖成？，错误栏保留当事实骨架', () => {
    const sc = {
      kind: 'split-compare',
      spec: {
        left: { head: '你的写法', tone: 'warn', rows: [{ label: 'I have been to Shanghai last year' }] },
        right: { head: '正确走法', tone: 'ok', rows: [{ label: 'I went to Shanghai last year', sub: '过去时间配过去时' }] },
        delta: { label: '分叉在时态选择', at: 1 },
      },
    };
    const out = mustMask(maskFigureForQuestion(sc, '轮到你了：把右栏的正确句子改出来，错在哪一步？'));
    expect(out).not.toBeNull();
    expect(out.spec.right.rows[0].label).toBe('？');
    expect(out.spec.left.rows[0].label).toBe('I have been to Shanghai last year');
    expect(out.spec.delta.label).toBe('？');
  });

  it('不可脱敏的图型（venn）+ 读图题 → null（整张扣下）', () => {
    const venn = { kind: 'venn', spec: { left: { head: '甲' }, right: { head: '乙' } } };
    expect(maskFigureForQuestion(venn, '既在甲又在乙的同学在图的哪里？')).toBeNull();
  });
});
