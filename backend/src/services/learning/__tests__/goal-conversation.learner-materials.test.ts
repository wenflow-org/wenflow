/**
 * 学习者会话的挂载列表（专题对学习者无感，2026-12-13）：包内资料作底座。
 *
 * 背景：前端每个回复回合都会整包回传自己的挂载列表（没挂就是 []），服务端据此覆盖会话的
 * materialIds。只认回传列表的话，发起时挂上的包内资料会在下一轮被 [] 冲掉。
 * 发起与回复两处写入都走这个纯函数，这里锁住合并口径。
 */
import { GOAL_TOPIC_MATERIAL_ATTACH_LIMIT, mergeLearnerMaterialIds } from '../goal-conversation.helpers';

const FULL_POOL = Array.from({ length: GOAL_TOPIC_MATERIAL_ATTACH_LIMIT }, (_, i) => `pk-${i + 1}`);

describe('mergeLearnerMaterialIds', () => {
  it('个人资料在前，包内资料补足', () => {
    expect(mergeLearnerMaterialIds(['p-1', 'p-2'], ['pk-1', 'pk-2'])).toEqual(['p-1', 'p-2', 'pk-1', 'pk-2']);
  });

  it('没挂个人资料（[] 或未声明）：包内全集', () => {
    expect(mergeLearnerMaterialIds([], ['pk-1'])).toEqual(['pk-1']);
    expect(mergeLearnerMaterialIds(undefined, ['pk-1'])).toEqual(['pk-1']);
  });

  it('回传列表里已含包内资料时不重复，保持首次出现的顺序（恢复会话后原样回传是幂等的）', () => {
    expect(mergeLearnerMaterialIds(['p-1', 'pk-1', 'pk-2'], ['pk-1', 'pk-2'])).toEqual(['p-1', 'pk-1', 'pk-2']);
    expect(mergeLearnerMaterialIds(['p-1', 'pk-2', 'pk-1'], ['pk-1', 'pk-2'])).toEqual(['p-1', 'pk-2', 'pk-1']);
  });

  it('合计超过上限：截到 GOAL_TOPIC_MATERIAL_ATTACH_LIMIT 份，个人资料不被挤掉，包内按排序从尾部让位', () => {
    const merged = mergeLearnerMaterialIds(['p-1', 'p-2', 'p-3'], FULL_POOL);
    expect(merged).toHaveLength(GOAL_TOPIC_MATERIAL_ATTACH_LIMIT);
    expect(merged.slice(0, 3)).toEqual(['p-1', 'p-2', 'p-3']);
    expect(merged[GOAL_TOPIC_MATERIAL_ATTACH_LIMIT - 1]).toBe(`pk-${GOAL_TOPIC_MATERIAL_ATTACH_LIMIT - 3}`);
  });

  it('包内没有资料：个人资料原样返回', () => {
    expect(mergeLearnerMaterialIds(['p-1'], [])).toEqual(['p-1']);
    expect(mergeLearnerMaterialIds([], [])).toEqual([]);
  });

  it('上限与大型专题资料池上限同数（100），完整承接 48–100 份专题包', () => {
    expect(GOAL_TOPIC_MATERIAL_ATTACH_LIMIT).toBe(100);
    expect(mergeLearnerMaterialIds([], FULL_POOL)).toHaveLength(100);
  });
});
