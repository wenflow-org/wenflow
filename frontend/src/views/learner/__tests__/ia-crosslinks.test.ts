/**
 * 学习者端 IA 横向互链测试：
 * - V2KnowledgeMap 读取 URL `?pathId=` 并聚焦指定路径，切换路径时同步 `?pathId=` 到 URL
 * - V2LearningState 「掌握分布」区块提供通往 `/knowledge-map` 的直达入口
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readLearningPageSource } from '../../../test-utils/learningPageSource';
import { flushPromises, mount } from '@vue/test-utils';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const getConceptGraph = vi.hoisted(() => vi.fn());
const replaceMock = vi.hoisted(() => vi.fn());
const pushMock = vi.hoisted(() => vi.fn());
const routeMock = vi.hoisted(() => ({ query: {} as Record<string, unknown> }));

vi.mock('@/api/learning', () => ({ learningAPI: { getConceptGraph } }));
vi.mock('@/composables/useIsDark', () => ({ useIsDark: () => ({ value: false }) }));
vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>();
  return {
    ...actual,
    useRoute: () => routeMock,
    useRouter: () => ({ replace: replaceMock, push: pushMock }),
  };
});

import V2KnowledgeMap from '../V2KnowledgeMap.vue';

const here = dirname(fileURLToPath(import.meta.url));
const learningStateSrc = readFileSync(resolve(here, '../V2LearningState.vue'), 'utf8');
const learningPageSrc = readLearningPageSource();

describe('学习者端横向互链（状态 ↔ 图谱 ↔ 课堂）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    routeMock.query = {};
    getConceptGraph.mockResolvedValue({
      nodes: [{ id: 'c1', label: '贝叶斯定理', stability: 0.9 }],
      edges: [],
      meta: {
        paths: [
          { id: 'path-1', title: '概率思维' },
          { id: 'path-2', title: '财报分析' },
        ],
      },
    });
  });

  it('V2KnowledgeMap 读取 URL ?pathId= 直接加载指定路径，并在切换路径时同步 URL', async () => {
    routeMock.query = { pathId: 'path-2' };
    const explorerStub = {
      name: 'MkGraphExplorer',
      props: ['pathId', 'paths', 'nodes'],
      emits: ['update:path-id'],
      template: '<div class="ge-stub" :data-path="pathId"><button class="switch-all" @click="$emit(\'update:path-id\', null)" /></div>',
    };
    const w = mount(V2KnowledgeMap, {
      global: { stubs: { V2Nav: true, MkGraphExplorer: explorerStub } },
    });
    await flushPromises();

    expect(getConceptGraph).toHaveBeenCalledWith({ pathId: 'path-2' });
    expect(w.find('.ge-stub').attributes('data-path')).toBe('path-2');

    await w.find('.switch-all').trigger('click');
    await flushPromises();
    expect(replaceMock).toHaveBeenCalledWith({ query: {} });
    expect(getConceptGraph).toHaveBeenLastCalledWith(undefined);
    w.unmount();
  });

  it('V2LearningState 掌握分布头包含前往 /knowledge-map 的直达入口', () => {
    expect(learningStateSrc).toContain('to="/knowledge-map"');
    expect(learningStateSrc).toContain('查看图谱 ›');
  });

  it('V2LearningPage 知识点图谱弹窗跳转完整图谱时携带当前 pathId', () => {
    expect(learningPageSrc).toContain("{ path: '/knowledge-map', query: { pathId } }");
  });
});
