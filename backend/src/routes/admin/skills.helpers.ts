import { Router, Request, Response } from 'express';
import { getGateway } from '../../gateway';
import { APIRouter } from '../../gateway/api-gateway/router';
import { resolveChatCompletionsUrl } from '../../gateway/api-gateway/chat-protocol-adapter';
import { AgentConfigService } from '../../services/agents/agent-config.service';
import { getAgentManifest, getAgentOfSkill, getCanonicalAgentId } from '../../services/agents/agent-manifest.service';
import {
  getUnifiedSkillStats,
  getSkillSampleInput,
  resolveEffectiveSkillRuntimeConfig,
  toLegacySkillRuntimeStats,
  type SkillStatsRange,
} from '../../services/skill-registry/skill-runtime-contract.service';
import { STAGE_DESIGNER_PROMPT } from '../../skills/path-task-design';
import { buildThinkingPolicy, type ReasoningEffort, type ThinkingMode } from '../../gateway/api-gateway/thinking-policy';
import { validateExternalUrl } from '../../utils/safe-http';
import { GLOBAL_DEFAULT_MAX_TOKENS } from '../../services/agents/resolve-llm-call-params';
import { ADAPTIVE_GUIDANCE_COPY_PROMPT } from '../../skills/profile-adaptive-copy';
import { VIRTUAL_LEARNER_PERSONA_DESIGNER_PROMPT } from '../../skills/simulation-persona-designer';
import { VIRTUAL_LEARNER_SCENARIO_DESIGNER_PROMPT } from '../../skills/simulation-scenario-designer';
import { VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_PROMPT } from '../../skills/simulation-goal-dialogue';
import { VIRTUAL_LEARNER_PATH_EVALUATOR_PROMPT } from '../../skills/simulation-path-evaluate';
import { VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_PROMPT } from '../../skills/simulation-learn-turn';
import { VIRTUAL_LEARNER_REFEREE_PROMPT } from '../../skills/simulation-referee';
import { VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT } from '../../skills/simulation-actor-audit';
import { GOAL_UNDERSTANDING_COMPOSER_PROMPT } from '../../skills/goal-understanding-composer';
import { ACCEPTANCE_EVIDENCE_EVALUATOR_PROMPT } from '../../skills/acceptance-evidence-evaluator';
import { checkSkillsReadinessFromSystemDb } from '../../services/skill-registry/skills-readiness.service';
import { analyzeW2, isRetiredSkill } from '../../services/skill-registry/skills-readiness.service';
import { loadSkillsBookRaw } from '../../services/skill-registry/skills-file';
import { getSkillCompletion } from '../../services/skill-registry/skill-completion.service';
import { listSkillRegistrationNames } from '../../services/skill-registry/skill-registration.service';
import {
  listAgentPromptVersions,
  findAgentContract,
  listActiveAgentPromptAgentIds,
  listActiveAgentPrompts,
  pickActivePromptPerAgent,
} from '../../services/agents/agent-prompt.service';
import {
  scaffoldSkill,
  getScaffoldMeta,
  ScaffoldInputError,
  ScaffoldConflictError,
} from '../../services/skill-registry/skill-scaffold.service';
import { listRawManifestEntries } from '../../services/agents/agent-manifest.service';
import { loadOrchestrationFiles } from '../../services/field-routing/orchestration-file';
import { writeNodeConfigChangeToSystemDb } from '../../services/platform/node-config-change-audit';


export const SKILL_FALLBACK_PROMPTS: Record<string, string> = {
  'path-task-design': STAGE_DESIGNER_PROMPT,
  'profile-adaptive-copy': ADAPTIVE_GUIDANCE_COPY_PROMPT,
  'simulation-persona-designer': VIRTUAL_LEARNER_PERSONA_DESIGNER_PROMPT,
  'simulation-scenario-designer': VIRTUAL_LEARNER_SCENARIO_DESIGNER_PROMPT,
  'simulation-goal-dialogue': VIRTUAL_LEARNER_GOAL_DIALOGUE_SIMULATOR_PROMPT,
  'simulation-path-evaluate': VIRTUAL_LEARNER_PATH_EVALUATOR_PROMPT,
  'simulation-learn-turn': VIRTUAL_LEARNER_LEARN_TURN_SIMULATOR_PROMPT,
  'simulation-referee': VIRTUAL_LEARNER_REFEREE_PROMPT,
  'simulation-actor-audit': VIRTUAL_LEARNER_ACTOR_AUDITOR_PROMPT,
  'goal-understanding-composer': GOAL_UNDERSTANDING_COMPOSER_PROMPT,
  'acceptance-evidence-evaluator': ACCEPTANCE_EVIDENCE_EVALUATOR_PROMPT,
};

export type SkillRuntimeStats = {
  callCount: number;
  successRate: number;
  avgLatency: number;
  lastCalledAt: Date | null;
  /** 统计来源（前端据此决定「查看失败记录」是否有执行层记录可跳） */
  source: 'prompt_call_logs' | 'agent_call_logs' | 'none';
};

export function emptyRuntimeStats(): SkillRuntimeStats {
  return {
    callCount: 0,
    successRate: 1,
    avgLatency: 0,
    lastCalledAt: null,
    source: 'none',
  };
}

export async function getSkillRuntimeStats(
  skillNames: string[],
  range: SkillStatsRange = 'all'
): Promise<Map<string, SkillRuntimeStats>> {
  const unified = await getUnifiedSkillStats(skillNames, range);
  const result = new Map<string, SkillRuntimeStats>();
  for (const name of skillNames) {
    const stats = unified.get(name);
    result.set(name, stats ? toLegacySkillRuntimeStats(stats) : emptyRuntimeStats());
  }
  return result;
}

export function normalizePromptText(value: string | null | undefined): string {
  return typeof value === 'string'
    ? value.replace(/\r\n/g, '\n').trim()
    : '';
}

type GeneratedSkillDefinition = {
  displayName?: string;
  name?: string;
  description?: string;
  capabilities?: string[];
  inputSchema?: unknown;
  outputSchema?: unknown;
};

export function buildGeneratedSkillPrompt(
  skill: { definition?: GeneratedSkillDefinition } | null | undefined,
  name: string
): string {
  const definition = skill?.definition || {};
  const capabilities = Array.isArray(definition.capabilities) && definition.capabilities.length
    ? definition.capabilities.join('、')
    : '暂无能力声明';

  return [
    `你是 WenFlow 平台中的 Skill：${definition.displayName || definition.name || name}。`,
    '',
    '职责：',
    definition.description || '根据输入执行该 Skill 的平台能力。',
    '',
    '能力：',
    capabilities,
    '',
    '输入协议：',
    JSON.stringify(definition.inputSchema || {}, null, 2),
    '',
    '输出协议：',
    JSON.stringify(definition.outputSchema || {}, null, 2),
    '',
    '请严格根据输入执行职责，并返回符合输出协议的结果。不要输出与任务无关的解释。',
  ].join('\n');
}

/**
 * 获取所有 Skill 列表（含统计）
 *
 * 统计缓存（性能批 2026-09-30）：runtimeStats 是 boot 扇出之一（7d 全窗扫描），
 * 与 overview/stats 同款 60s TTL + 在途去重；key 含 range 与 skill 名单
 * （registry 热重载换名单后自然换 key）。Skill 定义本体仍每次实时读 gateway，不受缓存影响。
 */
/* 2026-10-01 性能实测：7d 全窗扫描冷载 ~4.8s（boot 扇出之一，与其它启动请求排队后
   拖慢总览首屏）。长窗口（7d/30d/all）的统计对 5min 延迟不敏感 → TTL 提到 5min；
   '24h' 窗口保持 60s（短窗时效敏感）。 */
export const SKILL_LIST_CACHE_TTL_MS = 60 * 1000;
export const SKILL_LIST_CACHE_TTL_LONG_RANGE_MS = 300 * 1000;
export const SKILL_LIST_LONG_RANGES: Set<string> = new Set(['7d', '30d', 'all']);
export const skillListStatsCache = new Map<string, { payload: Map<string, SkillRuntimeStats>; cachedAt: number }>();
export const skillListStatsInflight = new Map<string, Promise<Map<string, SkillRuntimeStats>>>();

export function getSkillRuntimeStatsCached(skillNames: string[], range: SkillStatsRange): Promise<Map<string, SkillRuntimeStats>> {
  const cacheKey = `${range}|${skillNames.join(',')}`;
  const ttl = SKILL_LIST_LONG_RANGES.has(range) ? SKILL_LIST_CACHE_TTL_LONG_RANGE_MS : SKILL_LIST_CACHE_TTL_MS;
  const cached = skillListStatsCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < ttl) {
    return Promise.resolve(cached.payload);
  }
  const inflight = skillListStatsInflight.get(cacheKey);
  if (inflight) return inflight;
  const computation = getSkillRuntimeStats(skillNames, range)
    .then((payload) => {
      skillListStatsCache.set(cacheKey, { payload, cachedAt: Date.now() });
      return payload;
    })
    .finally(() => {
      if (skillListStatsInflight.get(cacheKey) === computation) {
        skillListStatsInflight.delete(cacheKey);
      }
    });
  skillListStatsInflight.set(cacheKey, computation);
  return computation;
}

/** Skill 功能简介的单一来源：代码注册表 `definition.description`（= /admin/skills 列表那一句）。
 *  manifest 里的 description 是另一份人工摘要（与 prompts/skills.yaml 对齐），实测两者对同一
 *  Skill 措辞不同（goal-conversation：注册表「…并收敛到第一版学习方向」vs manifest「…收集学习目标」），
 *  列表与详情各印一句等于同一实体两套说法。注册表未注册（外挂能力 / scaffold 期）时才回落 manifest。 */
export function registrySkillDescription(skillName: string): string {
  try {
    return String(getGateway().getSkill(skillName)?.definition?.description || '');
  } catch {
    return '';
  }
}

/** 启动预热（schedulers 装配调用）：把技能目录页默认窗口的统计重算移出用户路径。
 *  7d 是前端默认窗口、all 是可选长窗——两者共用同一覆盖索引，冷首触合计 ~1s（后台付费一次）。 */
export async function warmSkillListStatsCache(): Promise<void> {
  const names = getGateway().matchSkills({}).map((s) => s.definition.name);
  await Promise.all([
    getSkillRuntimeStatsCached(names, '7d'),
    getSkillRuntimeStatsCached(names, 'all'),
  ]);
}


/**
 * 获取使用趋势（最近7天调用统计）
 */

/**
 * 获取分类中文标签
 */
export function getCategoryLabel(category: string): string {
  const labels: Record<string, string> = {
    parsing: '解析类',
    generation: '生成类',
    analysis: '分析类',
    retrieval: '检索类',
    computation: '计算类'
  };
  return labels[category] || category;
}

