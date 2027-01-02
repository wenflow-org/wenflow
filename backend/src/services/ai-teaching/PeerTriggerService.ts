import type { TeachingTurnOutput } from '../../core/teaching-turn/types';
import type { TeachingSessionRecord } from './TeachingSessionRepository';
import { peerTriggerConfig } from '../../config/pedagogy.config';
import { resolveUnderstandingReading } from './checkpoint-shared';
import { resolveHelpRequest } from './student-intent';
import type { TeachingPrecheck } from './teaching-precheck.service';
import { logger } from '../../utils/logger';
import { isMainTeachingAssistantMessage } from './teaching-main-transcript';

export type PeerTriggerReason =
  | 'model-control'
  | 'help-intent'
  | 'emotional-distress'
  | 'peer-critique'
  | 'low-understanding-window';

export class PeerTriggerService {
  /** 返回触发原因（null 表示不触发）；供下游按原因选择伴学策略。 */
  evaluateReason(
    session: TeachingSessionRecord,
    teachingOutput: TeachingTurnOutput,
    studentMessage: string,
    precheck?: TeachingPrecheck | null
  ): PeerTriggerReason | null {
    const reason = this.evaluate(session, teachingOutput, studentMessage, precheck);
    if (reason) {
      // peer 触发率量测埋点：分母为 teaching-turn skill span（agent_call_logs），
      // 收集一段时间后据此评估是否值得把 peer 文本并入 teaching-turn 单次输出。
      logger.debug('[peer-trigger] fired', {
        reason,
        sessionId: session.id,
        understanding: teachingOutput.analysis?.understanding ?? null,
      });
    }
    return reason;
  }

  /** `precheck`：本轮前置判定；求助意图只认判定，没有判定就是没有求助（无词面兜底）。 */
  shouldTrigger(
    session: TeachingSessionRecord,
    teachingOutput: TeachingTurnOutput,
    studentMessage: string,
    precheck?: TeachingPrecheck | null
  ): boolean {
    return this.evaluateReason(session, teachingOutput, studentMessage, precheck) !== null;
  }

  private evaluate(
    session: TeachingSessionRecord,
    teachingOutput: TeachingTurnOutput,
    studentMessage: string,
    precheck?: TeachingPrecheck | null
  ): PeerTriggerReason | null {
    const current = resolveUnderstandingReading(teachingOutput.analysis?.understanding);
    const help = resolveHelpRequest(precheck);

    // 等待作答态（P1-14 修复②；2026-12-07 升级；2026-12-10 去词面）：
    // 老师本轮正在布置独立作业/等学生自己作答时，自动触发一律让路——学生尚未作答，
    // 此时递出的"类比/反例/边界追问"就是解题钥匙。
    // 判据只认 teaching-turn 的 control.awaitingLearnerResponse（模型产出的确定值），
    // 不再扫回复正文里的「你自己写/不给提示/发给我」——那是关键词拦截。
    // **连 model-control 也压掉**：模型在同一轮既要求伴学又声明等作答时，以"等作答"为准
    // （学生明确求助也不例外——独立作业期间不打断，是既有的 P1-14 口径）。
    if (teachingOutput.control?.awaitingLearnerResponse === true) {
      // 情绪缓冲（emotional-distress）只做纯共情安抚、不泄露解题钥匙：非正式检查点且不在冷却内时豁免压制；
      // 其余提示/挑错型伴学仍严格让路给学生独立作答。
      if (
        process.env.TEACHING_ROUTING_V2 !== '0'
        && !teachingOutput.control?.checkpoint
        && precheck?.emotionalDistress === true
        && !this.isInCooldown(session)
      ) {
        return 'emotional-distress';
      }
      logger.debug('[peer-trigger] suppressed: awaiting-learner-work', {
        reason: 'control.awaitingLearnerResponse',
        sessionId: session.id,
      });
      return null;
    }

    if (teachingOutput.control.shouldTriggerPeer) {
      return 'model-control';
    }

    // 会话内冷却：紧邻几轮老师消息刚带过伴学插话 → 本轮不再自动触发（给学生的作答和老师的推进留空档，
    // 2026-09-25 真课实测"怎么/为什么"逢问必弹、两轮两弹）。model-control 不受冷却限制——那是教学模型本轮的显式要求。
    if (this.isInCooldown(session)) {
      return null;
    }

    if (process.env.TEACHING_ROUTING_V2 !== '0' && precheck?.emotionalDistress === true) {
      // 情绪缓冲优先于普通求助：主导师保持冷静聚焦结构，挫败/自我否定先交由伴学同辈承接。
      return 'emotional-distress';
    }

    // 求助意图：只认决策模型判定；没有判定就是没有求助（意图门已无词面兜底）。
    if (help.requested) {
      return 'help-intent';
    }

    if (process.env.TEACHING_ROUTING_V2 !== '0') {
      // 低地位同辈纠错：学生流畅复述套话且未崩盘时，由伴学抛出似是而非的同伴理解请其挑错。
      if (precheck?.roteParaphrase === true && (current === null || current >= 0.5)) {
        return 'peer-critique';
      }
    }

    const windowSize = peerTriggerConfig.analysisWindowSize;
    const recentAnalyses = session.messages
      .filter((message) => isMainTeachingAssistantMessage(message) && message.analysis)
      .slice(-windowSize)
      .flatMap((message) => (message.analysis ? [message.analysis] : []));

    if (recentAnalyses.length >= windowSize) {
      // 只统计**有读数**的回合（2026-11-01 修复）：null/缺失是「本轮不可观测」，不是「理解度 0」——
      // 旧实现 `item.understanding || 0` 把无读数当 0，会把均值拖到阈值以下凭空触发伴学；
      // 末行 `null < threshold` 同样为真（null 转 0），是同一处语义混淆。
      const readings = recentAnalyses
        .map((item) => resolveUnderstandingReading(item.understanding))
        .filter((value): value is number => value !== null);
      if (current !== null && readings.length > 0) {
        const avgUnderstanding = readings.reduce((sum, value) => sum + value, 0) / readings.length;
        if (avgUnderstanding < peerTriggerConfig.understandingThreshold && current < peerTriggerConfig.understandingThreshold) {
          return 'low-understanding-window';
        }
      }
    }

    return null;
  }

  /** 最近 cooldownAssistantTurns 条助手消息里是否已有伴学插话（peerMessage 内嵌于老师消息）。 */
  private isInCooldown(session: TeachingSessionRecord): boolean {
    const window = Math.max(1, peerTriggerConfig.cooldownAssistantTurns ?? 2);
    const recentAssistant = session.messages
      .filter((message) => isMainTeachingAssistantMessage(message))
      .slice(-window);
    return recentAssistant.some((message) => Boolean(message.peerMessage));
  }
}

export const peerTriggerService = new PeerTriggerService();
