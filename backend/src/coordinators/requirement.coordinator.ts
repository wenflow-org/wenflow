import { logger } from '../utils/logger';
import goalConversationService from '../services/learning/goal-conversation.service';
import { resolveCapacity } from '../services/learning/capacity-authority';

const COORDINATOR_ID = 'goal-agent';

class RequirementCoordinator {
  readonly id = COORDINATOR_ID;

  async start(userId: string, goal: string, options?: { contextMode?: 'recent' | 'full'; materialIds?: string[]; topicPackId?: string; topicPackValidation?: boolean; idempotencyKey?: string; onConversation?: (conversationId: string) => void }) {
    logger.info('[requirement-coordinator] start', {
      agentId: this.id,
      userId,
      goalPreview: goal.slice(0, 120),
      contextMode: options?.contextMode || 'recent'
    });
    return goalConversationService.startConversation(userId, goal, options);
  }

  async step(conversationId: string, reply: string, userId: string, options?: { contextMode?: 'recent' | 'full'; confirmProposal?: boolean; materialIds?: string[]; meta?: Record<string, number> | null; idempotencyKey?: string; idempotencyAction?: 'reply' | 'regenerate' }) {
    logger.info('[requirement-coordinator] step', {
      agentId: this.id,
      userId,
      conversationId,
      replyPreview: reply.slice(0, 120),
      contextMode: options?.contextMode || 'recent'
    });
    return goalConversationService.continueConversation(conversationId, reply, userId, options);
  }

  /**
   * ⚠️ 同步生成并锁定一版路径（**非用户入口**）。
   * 用户侧「再补充点信息」走 `step()`（只更新方案、等显式确认，见 doc/architecture/GOAL_PATH_CLARIFICATION_CONTRACT.md 的确认边界）；
   * 虚拟学习者 path-review→replan 直调 `goalConversationService.regeneratePath`。
   * 保留本方法仅为兼容非用户调用方，请勿从用户路由接入。
   */
  async regenerate(conversationId: string, userId: string, adjustments?: string) {
    logger.info('[requirement-coordinator] regenerate', {
      agentId: this.id,
      userId,
      conversationId,
      hasAdjustments: Boolean(adjustments?.trim())
    });
    return goalConversationService.regeneratePath(conversationId, userId, adjustments);
  }

  async reset(conversationId: string, userId: string) {
    logger.info('[requirement-coordinator] reset', {
      agentId: this.id,
      userId,
      conversationId
    });
    return goalConversationService.deleteConversation(conversationId, userId);
  }

  async getConversation(conversationId: string, userId: string) {
    return goalConversationService.getConversation(conversationId, userId);
  }

  async quickGenerate(userId: string, params: { goal: string; level?: string; timePerDay?: string; learningStyle?: string; }) {
    logger.info('[requirement-coordinator] quick-generate', {
      agentId: this.id,
      userId,
      goalPreview: params.goal.slice(0, 120)
    });
    return goalConversationService.quickGeneratePath(userId, {
      goal: params.goal,
      level: params.level || 'beginner',
      // #106：默认可用时间由 capacity-authority 统一提供（不再在本处写死 1 小时）
      timePerDay: params.timePerDay || resolveCapacity({ timePerDay: params.timePerDay }).display,
      learningStyle: params.learningStyle || 'mixed'
    });
  }
}

export const requirementCoordinator = new RequirementCoordinator();
export default requirementCoordinator;
