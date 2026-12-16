/**
 * 决策/判定能力公开入口。
 *
 * 旧调用（SystemOne 决策模型）：
 *   import { decide, isDecisionConfigured } from '../services/decision';
 *
 * 统一判定层（推荐新调用点使用）：
 *   import { runJudge, registerJudge } from '../services/decision';
 */

export * from './types';
export {
  decide,
  isDecisionEnabled,
  isDecisionConfigured,
} from './decision.service';
export {
  createDecisionProviders,
  resolveDecisionProviderOrder,
  DEFAULT_DECISION_PROVIDER_ORDER,
  IMPLEMENTED_DECISION_PROVIDERS,
} from './providers';
export * from './judge.types';
export {
  registerJudge,
  getJudge,
  listJudges,
  resetJudgeRegistryForTests,
} from './judge.registry';
export {
  runJudge,
  runJudgeDefinition,
  resolveJudgePolicy,
  classifyJudgeFailure,
  isJudgeGatewayConfiguredSync,
  isJudgeGatewayConfigured,
} from './judge.service';
export {
  buildJudgeCallLogRow,
  shouldPersistJudgeCall,
  persistJudgeCall,
  recordJudgeCall,
  type JudgeCallLogRow,
  type JudgeCallLogAdapter,
} from './judge-call-log.service';
export {
  buildChatJudgeMessages,
  parseChatJudgeOutput,
  isChatJudgeConfigured,
  isChatJudgeConfiguredSync,
  decideByChatModel,
} from './providers/chat-structured';
