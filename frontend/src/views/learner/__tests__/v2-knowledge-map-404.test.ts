/**
 * EDGE-03：知识图谱 ?pathId=nope 的 404 不是可重试的暂时错误。
 * 404 → 明确“图谱不存在”文案 + “查看全部图谱”（去掉 pathId 并 load(null)）；
 * 非 404 → 保留“加载失败”+“重试”，重试当前 pathId。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent } from 'vue';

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

const ExplorerStub = defineComponent({
  name: 'MkGraphExplorer',
  props: {
    error: { type: String, default: '' },
    errorActionText: { type: String, default: '' },
    pathId: { type: String, default: null },
  },
  emits: ['retry', 'update:path-id'],
  template: '<div class="ge-stub" :data-error="error" :data-action="errorActionText"><button class="ge-act" type="button" @click="$emit(\'retry\')">{{ errorActionText }}</button></div>',
});

function errorWithStatus(status: number, message: string) {
  return { status, response: { status }, message };
}

async function mountMap(query: Record<string, unknown>) {
  routeMock.query = query;
  const w = mount(V2KnowledgeMap, {
    global: { stubs: { V2Nav: true, MkGraphExplorer: ExplorerStub } },
  });
  await flushPromises();
  return w;
}

describe('知识图谱 404 / 非 404 错误态', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    routeMock.query = {};
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it('404：显示“该路径的图谱不存在或已被删除”，动作“查看全部图谱”去掉 pathId 并加载全部', async () => {
    routeMock.query = { pathId: 'nope' };
    getConceptGraph
      .mockRejectedValueOnce(errorWithStatus(404, '路径不存在'))
      .mockResolvedValueOnce({ nodes: [], edges: [], meta: { paths: [] } });

    const w = await mountMap({ pathId: 'nope' });
    expect(getConceptGraph).toHaveBeenCalledWith({ pathId: 'nope' });
    const stub = w.find('.ge-stub');
    expect(stub.attributes('data-error')).toBe('该路径的图谱不存在或已被删除');
    expect(stub.attributes('data-action')).toBe('查看全部图谱');
    expect(warnSpy).toHaveBeenCalled();

    await w.find('.ge-act').trigger('click');
    await flushPromises();
    expect(replaceMock).toHaveBeenCalledWith({ query: {} });
    expect(getConceptGraph).toHaveBeenLastCalledWith(undefined);
    expect(w.find('.ge-stub').attributes('data-error')).toBe('');
    w.unmount();
  });

  it('404 清 pathId 时保留其它查询参数', async () => {
    routeMock.query = { pathId: 'nope', from: 'learning-state' };
    getConceptGraph.mockRejectedValueOnce(errorWithStatus(404, '路径不存在'));
    const w = await mountMap(routeMock.query);
    await w.find('.ge-act').trigger('click');
    await flushPromises();
    expect(replaceMock).toHaveBeenCalledWith({ query: { from: 'learning-state' } });
    w.unmount();
  });

  it('非 404：保留“知识图谱加载失败，请稍后重试。”与“重试”，重试当前 pathId 不跳全部', async () => {
    routeMock.query = { pathId: 'path-1' };
    getConceptGraph.mockRejectedValue(errorWithStatus(500, '服务暂时不可用'));
    const w = await mountMap({ pathId: 'path-1' });
    const stub = w.find('.ge-stub');
    expect(stub.attributes('data-error')).toBe('知识图谱加载失败，请稍后重试。');
    expect(stub.attributes('data-action')).toBe('重试');
    expect(errorSpy).toHaveBeenCalled();

    await w.find('.ge-act').trigger('click');
    await flushPromises();
    expect(getConceptGraph).toHaveBeenCalledTimes(2);
    expect(getConceptGraph).toHaveBeenLastCalledWith({ pathId: 'path-1' });
    expect(replaceMock).not.toHaveBeenCalled();
    w.unmount();
  });
});
