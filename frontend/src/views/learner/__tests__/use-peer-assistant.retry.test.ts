/**
 * 2026-12-20 P1：伴学失败气泡一键重试（同问题重发、不重复 me、重试中/再次失败清晰）+ 布局契约。
 * 外部实测：贝叶斯第 1 课问 P(A|B)/P(B|A) 报错「这次没接上，等下再跟我说一句试试。」后无任何出口。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ref } from 'vue';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { usePeerAssistant } from '../usePeerAssistant';

const streamMock = vi.hoisted(() => vi.fn());
const plainMock = vi.hoisted(() => vi.fn());
vi.mock('@/api/aiTeaching', () => ({
  aiTeachingAPI: { streamSendPeerMessage: streamMock, sendPeerMessage: plainMock },
}));

const QUESTION = 'P(A|B) 和 P(B|A) 为什么不是同一个数？';
const bizError = () => Object.assign(new Error('bad gateway'), { transport: false });

function setup() {
  const session = ref({ sessionId: 'sid-1', revision: 1 });
  const peer = usePeerAssistant(session);
  peer.openPeerByUser();
  return peer;
}

describe('伴学失败气泡：一键重试同一问题（2026-12-20 P1）', () => {
  beforeEach(() => { streamMock.mockReset(); plainMock.mockReset(); });

  it('失败气泡带原问题 retryText；重试原地替换成功回复，不新增 me、不新增气泡', async () => {
    streamMock.mockRejectedValueOnce(bizError());
    const peer = setup();
    await peer.sendPeerDirect(QUESTION);
    expect(peer.peerItems.value.map((i) => i.role)).toEqual(['me', 'peer']);
    const failed = peer.peerItems.value[1];
    expect(failed.text).toBe('这次没接上，等下再跟我说一句试试。');
    expect(failed.failed).toBe(true);
    expect(failed.retryText).toBe(QUESTION);
    expect(peer.peerSending.value).toBe(false);

    streamMock.mockResolvedValueOnce({
      peerResponse: '因为 P(A|B)=P(A∩B)/P(B)，而 P(B|A)=P(A∩B)/P(A)，分母不同。',
      peerStrategy: 'feynman',
      peerFollowUpQuestions: ['再举个数字例子？', '那全概率公式呢？'],
    });
    await peer.sendPeerDirect({ retry: true, text: failed.retryText! });

    expect(peer.peerItems.value).toHaveLength(2);
    expect(peer.peerItems.value.filter((i) => i.role === 'me')).toHaveLength(1);
    expect(peer.peerItems.value[1]).toMatchObject({ role: 'peer', strategy: 'feynman', failed: false, retrying: false });
    expect(peer.peerItems.value[1].text).toContain('分母不同');
    expect(peer.peerItems.value[1].retryText).toBeUndefined();
    expect(peer.peerItems.value[1].followUps).toEqual(['再举个数字例子？', '那全概率公式呢？']);
    // 重试发出的仍是同一问题（同 session）
    expect(streamMock).toHaveBeenCalledTimes(2);
    expect(streamMock.mock.calls[1].slice(0, 2)).toEqual(['sid-1', QUESTION]);
    expect(peer.peerSending.value).toBe(false);
  });

  it('重试中：retrying=true、peerSending=true、按钮文案状态可辨，气泡数不变；成功后复原', async () => {
    streamMock.mockRejectedValueOnce(bizError());
    const peer = setup();
    await peer.sendPeerDirect(QUESTION);
    let release!: (v: unknown) => void;
    streamMock.mockImplementationOnce(() => new Promise((res) => { release = res; }));
    const pending = peer.sendPeerDirect({ retry: true, text: QUESTION });
    expect(peer.peerSending.value).toBe(true);
    expect(peer.peerItems.value).toHaveLength(2);
    expect(peer.peerItems.value[1].retrying).toBe(true);
    expect(peer.peerItems.value[1].failed).toBe(true);
    expect(peer.peerItems.value[1].retryText).toBe(QUESTION);
    // 重试中再次点重试/发送：被 peerSending 拦住，不发第二笔
    await peer.sendPeerDirect({ retry: true, text: QUESTION });
    expect(streamMock).toHaveBeenCalledTimes(2);
    release({ peerResponse: '重试成功', peerStrategy: 'analogy' });
    await pending;
    expect(peer.peerSending.value).toBe(false);
    expect(peer.peerItems.value[1]).toMatchObject({ failed: false, retrying: false, text: '重试成功', strategy: 'analogy' });
    expect(peer.peerItems.value.filter((i) => i.role === 'me')).toHaveLength(1);
  });

  it('重试再次失败：同一气泡保留失败态与原问题、不重复 me/不重复失败气泡，之后仍可再试成功', async () => {
    streamMock.mockRejectedValueOnce(bizError());
    const peer = setup();
    await peer.sendPeerDirect(QUESTION);
    streamMock.mockRejectedValueOnce(bizError());
    await peer.sendPeerDirect({ retry: true, text: QUESTION });
    expect(peer.peerItems.value).toHaveLength(2);
    expect(peer.peerItems.value.filter((i) => i.role === 'me')).toHaveLength(1);
    expect(peer.peerItems.value[1]).toMatchObject({ failed: true, retrying: false, retryText: QUESTION });
    expect(peer.peerItems.value[1].text).toBe('这次没接上，等下再跟我说一句试试。');
    expect(peer.peerSending.value).toBe(false);

    streamMock.mockResolvedValueOnce({ peerResponse: '第三次终于接上了。' });
    await peer.sendPeerDirect({ retry: true, text: QUESTION });
    expect(peer.peerItems.value).toHaveLength(2);
    expect(peer.peerItems.value[1]).toMatchObject({ failed: false, retrying: false, text: '第三次终于接上了。' });
    expect(streamMock).toHaveBeenCalledTimes(3);
    expect(streamMock.mock.calls.every((c) => c[1] === QUESTION)).toBe(true);
  });

  it('传输层失败仍回退非流式（原有行为不丢），成功即正常上屏', async () => {
    streamMock.mockRejectedValueOnce(Object.assign(new Error('net'), { transport: true }));
    plainMock.mockResolvedValueOnce({ peerResponse: '非流式补上的回复' });
    const peer = setup();
    await peer.sendPeerDirect(QUESTION);
    expect(plainMock).toHaveBeenCalledWith('sid-1', QUESTION);
    expect(peer.peerItems.value.map((i) => i.role)).toEqual(['me', 'peer']);
    expect(peer.peerItems.value[1].text).toBe('非流式补上的回复');
    expect(peer.peerItems.value[1].failed).toBeUndefined();
  });
});

describe('伴学遮挡修复：模板/布局契约（2026-12-20 P1）', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/views/learner/learning/LearningPeerDock.vue'), 'utf8');

  it('浮窗按 composer 实测位置固定在输入区上方（不写死 bottom），缩放/输入区变高会跟随', () => {
    expect(src).toContain(':style="dockStyle"');
    expect(src).toContain('function placePeerDock()');
    expect(src).toContain('window.innerHeight - rect.top + gap');
    expect(src).toContain('new ResizeObserver(schedulePlacePeerDock)');
    expect(src).toContain("window.addEventListener('resize', schedulePlacePeerDock)");
  });

  it('≤1023 有蒙层时把主输入区抬到蒙层之上，伴学打开时发送/停止仍可点', () => {
    expect(src).toMatch(/@media \(max-width: 1023px\)[\s\S]*:global\(\.learn:has\(\.peerdock\) \.composer\)[\s\S]*z-index: 79/);
  });

  it('失败气泡有重试按钮（走既有 send-direct 事件，不新增父组件事件），重试中隐藏通用 typing', () => {
    expect(src).toContain('p.failed && p.retryText');
    expect(src).toContain("emit('send-direct', { retry: true, text: p.retryText })");
    expect(src).toContain('重试这个问题');
    expect(src).toContain('重试中…');
    expect(src).toContain('正在重试这个问题…');
    expect(src).toContain('v-if="peerSending && !peerRetrying"');
    expect(src).toContain('const peerRetrying = computed(');
  });
});
