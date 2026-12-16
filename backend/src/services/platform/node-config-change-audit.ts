/**
 * node_config_changes 审计写入助手（兼容 re-export）。
 *
 * 通用实现已下沉到 `src/core/node-config-change-audit.ts`，
 * 避免 prompt-lab 等领域反向依赖 platform 形成双向耦合；
 * 既有调用方仍可继续从本模块导入。
 */
export {
  summarizeTextDigest,
  writeNodeConfigChange,
  writeNodeConfigChangeToSystemDb,
  type NodeConfigChangeAuditInput,
  type NodeConfigChangeWriter,
} from '../../core/node-config-change-audit';
