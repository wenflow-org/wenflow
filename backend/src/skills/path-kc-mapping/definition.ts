import { RuntimeDefinitionRecord } from '../../composers/definitions/types';

/**
 * path-kc-mapping 运行期定义（P1 参数一致性：defaultTemperature/defaultMaxTokens
 * 镜像 prompts/core/path-kc-mapping.yaml params —— core 为唯一写源）
 */
export const kcMapperRuntimeDefinition: RuntimeDefinitionRecord = {
  id: 'skill:path-kc-mapping',
  displayName: '知识组件映射器',
  description: '将认知概念和子任务分解为 claim 型 KC（含 truthCard v1），标注前置依赖',
  category: 'skill',
  inputSchema: {
    type: 'object',
    properties: {
      cognitiveCore: { type: 'object', description: '认知核心概念集' },
      milestones: { type: 'array', description: '学习里程碑' },
      subtasks: { type: 'array', description: '子任务列表' },
      prerequisiteTree: { type: 'object', description: '前置知识依赖树' },
      existingKcs: { type: 'array', description: '前序阶段 KC 清单（含可选 truthCard）' },
    },
  },
  outputSchema: {
    type: 'object',
    properties: {
      conceptKcs: { type: 'array', description: '概念级 KC（claim 型 KC + truthCard v1）' },
      taskKcLinks: { type: 'array', description: '任务-KC 关联' },
      kcGraph: { type: 'object', description: 'KC 前置依赖图（节点带 conceptId/truthCardVersion）' },
    },
  },
  capabilities: ['kc-mapping', 'knowledge-graph'],
  defaultMaxTokens: 64000,
  defaultTemperature: 0.3,
  source: 'code',
  managedByCode: true,
};
