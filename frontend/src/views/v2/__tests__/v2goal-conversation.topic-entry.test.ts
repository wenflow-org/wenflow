/**
 * 开放专题包入口条（V2GoalConversation ?topic=）契约。
 *
 * 这个入口是「B 端配包 → C 端直达」的唯一落点，三件事必须同时成立，缺一则入口失效：
 * 1. 路由参数解析：只认 query.topic，且带 cid 深链恢复时不抢入口态；
 * 2. 归属提交：解析出专题后 setTopicPack(pack.id)，start 随请求带 topicPackId；
 * 3. 失效不堵路：404/403 只退化为一条说明，普通对话仍可开始（不把用户卡在入口）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../V2GoalConversation.vue'), 'utf8');
const liveSource = readFileSync(resolve(here, '../useGoalLive.ts'), 'utf8');
const apiSource = readFileSync(resolve(here, '../../../api/goalConversation.ts'), 'utf8');

describe('专题包入口：路由与归属', () => {
  it('只从 query.topic 取 slug，并在 onMounted 里解析入口', () => {
    expect(source).toMatch(/route\.query\.topic/);
    expect(source).toMatch(/void loadTopicEntry\(topicSlug\.value, entryCode\)/);
  });

  it('带会话 id 的深链优先恢复，不进入专题入口分支', () => {
    expect(source).toMatch(/if \(topicSlug\.value && !cid\)/);
  });

  it('解析成功后把专题 id 交给 useGoalLive（start 才能带上）', () => {
    expect(source).toMatch(/live\.setTopicPack\(pack\.id\)/);
    expect(liveSource).toMatch(/const topicPackId = ref<string \| null>\(null\)/);
    expect(liveSource).toMatch(/export function setTopicPack|function setTopicPack/);
  });

  it('专题不可用（非 403）不设归属：入口失效不阻断普通对话', () => {
    expect(source).toMatch(/topicEntryError\.value = status === 403 \? 'code' : 'missing'/);
    expect(source).toMatch(/live\.setTopicPack\(null\)/);
  });
});

describe('专题包入口：请求体', () => {
  it('start 的两条通道（SSE / 非流式兜底）都携带 topicPackId', () => {
    const startCalls = liveSource.match(/topicPackId: topicPackId\.value \|\| undefined/g) ?? [];
    expect(startCalls.length).toBe(2);
  });

  it('未挂个人资料时 start 不发明文空 materialIds（否则挡掉服务端包内自动挂载）', () => {
    expect(liveSource).toMatch(/const startMaterialIds = topicPackId\.value && !\(attachedMaterialIds\.value\?\.length\)/);
    expect(liveSource).toMatch(/materialIds: startMaterialIds, topicPackId/);
  });

  it('API 层只在有值时序列化 topicPackId，不污染普通对话的请求体', () => {
    expect(apiSource).toMatch(/if \(payload\.topicPackId\) body\.topicPackId = payload\.topicPackId;/);
    expect(apiSource).toMatch(/options\.topicPackId \? \{ topicPackId: options\.topicPackId \} : \{\}/);
  });
});

describe('专题包入口：入口条渲染', () => {
  it('显示专题名、边界一句话与资料份数', () => {
    expect(source).toContain('topic-entry__title');
    expect(source).toContain('topicBoundaryLine');
    expect(source).toContain('已挂 {{ topicEntry.materialCount }} 份资料');
  });

  it('需要口令时给输入口而不是干等（口令进 URL 后可刷新复现）', () => {
    expect(source).toMatch(/topicEntryError === 'code'/);
    expect(source).toMatch(/router\.replace\(\{ name: 'V2GoalConversation', query: \{ \.\.\.route\.query, code \} \}\)/);
  });
});
