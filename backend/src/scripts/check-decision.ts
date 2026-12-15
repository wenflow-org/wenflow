/**
 * 决策能力冒烟（可选平台模型能力 infraModels.decision）。
 *
 * 用法：cd backend && npm run decision:check
 *
 * 打真实 provider，验证三件事：
 *   1) choice 返回带概率的选项；
 *   2) noul 返回 0~1；
 *   3) score 返回分级期望分与 legend（provider 支持时）。
 * 任一判定错误即退出码 1。
 */

import 'dotenv/config';
import { decide, isDecisionEnabled } from '../services/decision';
import { collectDecisionStartupInspection } from '../services/decision/decision-startup-check';
import { loadPluginProviderConfig } from '../services/plugins/plugin-providers.service';
import { loadInfraModelConfig } from '../services/embedding/infra-config.service';

async function main(): Promise<void> {
  // 平台模型能力（infraModels.decision）与旧插件配置的密钥都在 system.db；
  // 独立脚本不会经过服务启动的预加载，这里按启动顺序水合两次。
  await loadPluginProviderConfig();
  await loadInfraModelConfig();

  // 与启动自检共用同一套迁移提示：旧 provider / 旧环境变量在这里也能看到；
  // 同时会读取 infraModels.decision 作为当前运行时真源。
  const startup = collectDecisionStartupInspection();
  if (startup.level === 'warn') console.warn(`[decision:check] ${startup.message}`);
  else console.log(`[decision:check] ${startup.message}`);

  if (!isDecisionEnabled()) {
    console.error('[decision:check] 决策能力已停用（DECISION_DISABLED=1），跳过冒烟。');
    process.exitCode = 1;
    return;
  }
  if (!startup.configured) {
    process.exitCode = 1;
    return;
  }

  const response = await decide({
    state: {
      ticket_id: 'T-1001',
      content: '订单支付后超过 24 小时仍未到账，用户无法继续使用核心服务，要求立即处理。',
    },
    questions: {
      department: {
        type: 'choice',
        instructions: '应该由哪个团队处理？',
        criteria: { billing: '支付、退款和账单问题', technical: '产品故障和集成问题' },
      },
      escalate: { type: 'noul', instructions: '是否需要立即通知值班人员？' },
      severity: {
        type: 'score',
        instructions: '这个问题有多严重？',
        criteria: ['轻微问题，不影响功能', '部分功能受影响，但存在替代方案', '核心功能不可用，没有替代方案', '造成严重业务或安全影响'],
      },
    },
  });

  const department = response.answers.department;
  const escalate = response.answers.escalate;
  const severity = response.answers.severity;

  console.log(`[decision:check] provider=${response.provider} model=${response.model} ${response.latencyMs}ms（尝试链 ${response.attempts.join('→')}）`);
  console.log(`  choice: ${department?.choice} ${JSON.stringify(department?.probabilities ?? {})}`);
  console.log(`  noul:   ${escalate?.noul}`);
  console.log(`  score:  ${severity?.score} ${JSON.stringify(severity?.probabilities ?? {})}`);

  const problems: string[] = [];
  if (!department?.choice) problems.push('choice 未返回选项');
  if (typeof escalate?.noul !== 'number') problems.push('noul 未返回概率');
  if (severity && typeof severity.score !== 'number') problems.push('score 未返回分值');

  if (problems.length) {
    console.error(`[decision:check] FAIL：${problems.join('；')}`);
    process.exitCode = 1;
    return;
  }
  console.log('[decision:check] PASS');
}

main().catch((error: unknown) => {
  console.error('[decision:check] 运行失败:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
