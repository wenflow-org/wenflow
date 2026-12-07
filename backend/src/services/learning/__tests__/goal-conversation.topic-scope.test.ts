/**
 * 复用未完成会话时的专题边界回填（2026-12-07 实测回归）。
 *
 * 背景：复用分支只更新 materialIds / topicPackId 列，不改 collectedData；
 * path 交接从 `collectedData.topicScope` 取边界，缺了就会退化成用户原目标。
 */
import { mergeTopicScopeIntoCollectedData } from '../goal-conversation.helpers';

const SCOPE = {
  id: 'pack-1',
  slug: 'quadratic',
  title: '二次函数专题',
  audience: '初三学生',
  include: ['图像与性质'],
  exclude: ['竞赛题'],
};

describe('mergeTopicScopeIntoCollectedData', () => {
  it('保留已有键并写入边界快照', () => {
    const raw = JSON.stringify({ collected: { pace: 'slow' }, messages: [{ role: 'user', content: 'hi' }] });
    const merged = JSON.parse(mergeTopicScopeIntoCollectedData(raw, SCOPE));
    expect(merged.topicScope).toEqual(SCOPE);
    expect(merged.collected).toEqual({ pace: 'slow' });
    expect(merged.messages).toHaveLength(1);
  });

  it('旧边界被本次声明覆盖（同一会话换包不残留）', () => {
    const raw = JSON.stringify({ topicScope: { id: 'old', title: '旧专题' } });
    const merged = JSON.parse(mergeTopicScopeIntoCollectedData(raw, SCOPE));
    expect(merged.topicScope).toEqual(SCOPE);
  });

  it('collectedData 缺失或损坏时重建，不抛', () => {
    expect(JSON.parse(mergeTopicScopeIntoCollectedData(null, SCOPE)).topicScope).toEqual(SCOPE);
    expect(JSON.parse(mergeTopicScopeIntoCollectedData('{not json', SCOPE)).topicScope).toEqual(SCOPE);
    expect(JSON.parse(mergeTopicScopeIntoCollectedData('[]', SCOPE)).topicScope).toEqual(SCOPE);
  });
});