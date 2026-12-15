import type { AgentOutput } from './protocol';

function asErrorMessage(error: AgentOutput['error']): string | undefined {
  if (!error) return undefined;
  if (typeof error === 'string') return error;
  return error.message;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

export function normalizeAgentOutput(agentId: string, raw: unknown): AgentOutput {
  const rawRecord = asRecord(raw);
  const base = {
    ...(raw as Partial<AgentOutput> | null | undefined),
    success: !!rawRecord.success,
    schemaVersion: (rawRecord.schemaVersion as string | undefined) || 'agent-output-v1'
  } as AgentOutput;

  // 保留 generatedProfile 字段（虚拟用户画像生成）
  if (rawRecord.generatedProfile) {
    return {
      ...base,
      userVisible: base.userVisible || '画像已生成',
      internal: base.internal || { generatedProfile: rawRecord.generatedProfile },
      generatedProfile: rawRecord.generatedProfile as Record<string, unknown>
    };
  }

  if (base.userVisible && base.internal) {
    return base;
  }

  if (rawRecord.goalConversation) {
    const goalConversation = asRecord(rawRecord.goalConversation);
    const goalConversationInternal = asRecord(goalConversation.internal);
    return {
      ...base,
      userVisible: goalConversation.userVisible as string | undefined,
      internal: goalConversation.internal as AgentOutput['internal'],
      renderHints: {
        ...(goalConversationInternal.quickReplies ? {
          quickReplies: goalConversationInternal.quickReplies as Array<{ text: string; icon?: string }>
        } : {})
      }
    };
  }

  if (rawRecord.output && typeof rawRecord.output === 'object') {
    const output = asRecord(rawRecord.output);
    const visibleFromOutput =
      output.message ||
      output.reasoning ||
      output.topicSummary ||
      output.learningEvaluation;

    return {
      ...base,
      userVisible: base.userVisible || visibleFromOutput as string | undefined,
      internal: base.internal || { output: rawRecord.output }
    };
  }

  if (rawRecord.path) {
    const pathRecord = asRecord(rawRecord.path);
    const milestones = pathRecord.milestones;
    const milestoneCount = milestones && typeof milestones === 'object' && 'length' in milestones
      ? (milestones as { length?: unknown }).length
      : undefined;
    return {
      ...base,
      userVisible: base.userVisible || `学习路径已生成：${pathRecord.name || '未命名路径'}`,
      internal: base.internal || {
        core: {
          stage: 'completed',
          confidence: base.metadata?.confidence || 0.8,
          isCompleted: true
        },
        ext: {
          path: {
            path: rawRecord.path,
            totalMilestones: (milestoneCount as number) || (pathRecord.totalMilestones as number) || 0
          }
        },
        path: rawRecord.path
      },
      renderHints: {
        component: 'learning-path'
      }
    };
  }

  if (rawRecord.progress) {
    const progressRecord = asRecord(rawRecord.progress);
    const metrics = asRecord(progressRecord.metrics);
    const reasoning = metrics.reasoning as string | undefined;
    const suggestion = metrics.suggestion as string | undefined;
    return {
      ...base,
      userVisible: base.userVisible || reasoning || suggestion || '学习进度已更新',
      internal: base.internal || { progress: rawRecord.progress },
      renderHints: {
        component: 'progress-report'
      }
    };
  }

  if (rawRecord.profile || rawRecord.learner) {
    const learnerPayload = rawRecord.learner || {
      profile: rawRecord.profile,
      changes: rawRecord.changes,
      personalization: rawRecord.personalization,
      config: rawRecord.config,
      promptEnhancement: rawRecord.promptEnhancement,
      contentHints: rawRecord.contentHints
    };
    return {
      ...base,
      userVisible: base.userVisible || '学习者模型已更新',
      internal: base.internal || {
        ext: {
          learner: learnerPayload
        },
        learner: learnerPayload
      }
    };
  }

  if (!base.userVisible) {
    base.userVisible = base.success ? `${agentId} 执行完成` : (asErrorMessage(base.error) || `${agentId} 执行失败`);
  }

  if (!base.internal) {
    base.internal = {};
  }

  return base;
}
