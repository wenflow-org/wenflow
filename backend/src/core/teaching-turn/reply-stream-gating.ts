/**
 * Phase 2 高危回合流式控流判据（纯函数，放 core/ 避免 skills↔services 跨层耦合）：
 * - 判错重答且尚未共享答案键 → 延后流式（等整包经答错防泄题守卫清洗后再推给客户端）
 * - 本轮需要出新检查点（emitCheckpoint=true）→ 延后流式（等同轮复述守卫确认）
 * - 常规讲解/对话轮 → false（保持实时 token 级流式体验零回退）
 */
export function shouldDeferTeachingReplyStream(input: {
  controls?: {
    emitCheckpoint?: boolean;
    checkpointVerdict?: { passed?: boolean; correctAnswer?: string | null } | null;
    exitTicketVerdict?: { passed?: boolean; correctAnswer?: string | null } | null;
  } | null;
} | null | undefined): boolean {
  const c = input?.controls;
  if (!c) return false;
  if (c.checkpointVerdict && c.checkpointVerdict.passed === false && !c.checkpointVerdict.correctAnswer) {
    return true;
  }
  if (c.exitTicketVerdict && c.exitTicketVerdict.passed === false && !c.exitTicketVerdict.correctAnswer) {
    return true;
  }
  if (c.emitCheckpoint === true) {
    return true;
  }
  return false;
}
