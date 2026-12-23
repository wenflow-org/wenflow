/**
 * 专题对学习者无感（V2GoalConversation）：页面不展示任何专题界面，URL 上的
 * ?topic= / ?code= 只原样交给 useGoalLive，由服务端在发起会话时解析归属。
 *
 * 页面已拆成「页面壳 + useGoalConversation 组合式 + goal-conversation/ 子组件」：
 * 模板断言看页面壳与子组件，路由 / 挂载逻辑的断言看组合式。
 *
 * 四件事必须同时成立，缺一则「无感」破功或入口失效：
 * 1. 页面没有任何专题界面：入口条、口令输入、失效提示、聚焦态都不存在，也不再调专题接口；
 * 2. 灵感胶囊、上次规划、最近会话恢复显示，不再受专题状态控制；
 * 3. URL 上的专题引用在 onMounted 同步给 useGoalLive，且先于 ?seed= 的输入框预填；
 * 4. 未登录兜底链接保留完整路径（深链回跳不丢参数）。
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relative: string) => readFileSync(resolve(here, relative), 'utf8');

const page = read('../V2GoalConversation.vue');
const entryState = read('../goal-conversation/GoalEntryState.vue');
const composable = read('../../../composables/learning/goal-conversation/useGoalConversation.ts');
/** 页面壳 + goal-conversation/ 下全部子组件：学习者能看到的界面都在这些文件里 */
const visibleSources = [
  page,
  ...readdirSync(resolve(here, '../goal-conversation'))
    .filter((name) => name.endsWith('.vue'))
    .map((name) => read(`../goal-conversation/${name}`)),
];

describe('专题对学习者无感：页面', () => {
  it('页面与子组件都没有专题入口条、口令输入与失效提示，也不再调用专题接口', () => {
    for (const source of visibleSources) {
      expect(source).not.toMatch(/topic-entry/);
      expect(source).not.toContain('这个专题暂未开放');
      expect(source).not.toContain('访问口令');
      expect(source).not.toMatch(/topicEntry|topicEntryError|topicLoading|loadTopicEntry|submitTopicCode/);
      expect(source).not.toContain('api/topicPacks');
    }
  });

  it('没有聚焦态：灵感胶囊、上次规划、最近会话照常显示', () => {
    for (const source of visibleSources) expect(source).not.toContain('topicMode');
    expect(entryState).toContain('<div class="entry__cards">');
    expect(entryState).toMatch(/<button v-if="live\.hasSession\(\)" type="button" class="resume"/);
    expect(entryState).toContain('<div v-if="visibleRecentGoals().length" class="recent">');
  });

  it('未登录兜底链接保留当前完整路径', () => {
    // 换设备时是新 origin、没有本机登录 cookie；固定 /goal-conversation 会丢掉 query 与会话 id。
    expect(page).toContain(':href="loginRedirectHref"');
    expect(composable).toMatch(/encodeURIComponent\(route\.fullPath\)/);
  });
});

describe('专题对学习者无感：入口链接的引用', () => {
  it('从 URL 取 ?topic= 与 ?code=，原样交给 useGoalLive（页面自己不解析专题）', () => {
    expect(composable).toMatch(/const slug = typeof route\.query\.topic === 'string' \? route\.query\.topic\.trim\(\) : ''/);
    expect(composable).toMatch(/const code = typeof route\.query\.code === 'string' \? route\.query\.code\.trim\(\) : ''/);
    expect(composable).toMatch(/live\.setTopicEntryRef\(slug \? \{ slug, \.\.\.\(code \? \{ code \} : \{\}\) \} : null\)/);
  });

  it('onMounted 先同步引用、再把 ?seed= 预填进输入框（只预填不自动发送，也不漏掉链接上的专题）', () => {
    const syncAt = composable.indexOf('    syncTopicEntryRef();');
    const seedAt = composable.indexOf('applySeed(seeded);');
    expect(syncAt).toBeGreaterThan(-1);
    expect(seedAt).toBeGreaterThan(syncAt);
    expect(composable, '?seed= 又改回自动发送了').not.toContain('void startWith(seeded);');
  });

  it('URL 在站内变化时重新同步', () => {
    expect(composable).toMatch(/watch\(\s*\(\) => \[route\.query\.topic, route\.query\.code\],\s*syncTopicEntryRef\s*\);/);
  });
});
