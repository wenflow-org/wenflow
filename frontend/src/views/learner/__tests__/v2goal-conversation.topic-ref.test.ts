/**
 * 专题对学习者无感（V2GoalConversation）：页面不展示任何专题界面，URL 上的
 * ?topic= / ?code= 只原样交给 useGoalLive，由服务端在发起会话时解析归属。
 *
 * 四件事必须同时成立，缺一则「无感」破功或入口失效：
 * 1. 页面没有任何专题界面：入口条、口令输入、失效提示、聚焦态都不存在，也不再调专题接口；
 * 2. 灵感胶囊、上次规划、最近会话恢复显示，不再受专题状态控制；
 * 3. URL 上的专题引用在 onMounted 同步给 useGoalLive，且先于 ?seed= 的自动发送；
 * 4. 未登录兜底链接保留完整路径（深链回跳不丢参数）。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../V2GoalConversation.vue'), 'utf8');

describe('专题对学习者无感：页面', () => {
  it('没有专题入口条、口令输入与失效提示，也不再调用专题接口', () => {
    expect(source).not.toMatch(/topic-entry/);
    expect(source).not.toContain('这个专题暂未开放');
    expect(source).not.toContain('访问口令');
    expect(source).not.toMatch(/topicEntry|topicEntryError|topicLoading|loadTopicEntry|submitTopicCode/);
    expect(source).not.toContain('api/topicPacks');
  });

  it('没有聚焦态：灵感胶囊、上次规划、最近会话照常显示', () => {
    expect(source).not.toContain('topicMode');
    expect(source).toContain('<div class="entry__cards">');
    expect(source).toMatch(/<button v-if="live\.hasSession\(\)" type="button" class="resume"/);
    expect(source).toContain('<div v-if="visibleRecentGoals().length" class="recent">');
  });

  it('未登录兜底链接保留当前完整路径', () => {
    // 换设备时是新 origin、没有本机登录 cookie；固定 /goal-conversation 会丢掉 query 与会话 id。
    expect(source).toContain(':href="loginRedirectHref"');
    expect(source).toMatch(/encodeURIComponent\(route\.fullPath\)/);
  });
});

describe('专题对学习者无感：入口链接的引用', () => {
  it('从 URL 取 ?topic= 与 ?code=，原样交给 useGoalLive（页面自己不解析专题）', () => {
    expect(source).toMatch(/const slug = typeof route\.query\.topic === 'string' \? route\.query\.topic\.trim\(\) : ''/);
    expect(source).toMatch(/const code = typeof route\.query\.code === 'string' \? route\.query\.code\.trim\(\) : ''/);
    expect(source).toMatch(/live\.setTopicEntryRef\(slug \? \{ slug, \.\.\.\(code \? \{ code \} : \{\}\) \} : null\)/);
  });

  it('onMounted 先同步引用、再处理 ?seed= 自动发送（带 seed 的直发也不会漏掉链接上的专题）', () => {
    const syncAt = source.indexOf('  syncTopicEntryRef();');
    const seedAt = source.indexOf('void startWith(seeded);');
    expect(syncAt).toBeGreaterThan(-1);
    expect(seedAt).toBeGreaterThan(syncAt);
  });

  it('URL 在站内变化时重新同步', () => {
    expect(source).toMatch(/watch\(\s*\(\) => \[route\.query\.topic, route\.query\.code\],\s*syncTopicEntryRef\s*\);/);
  });
});
