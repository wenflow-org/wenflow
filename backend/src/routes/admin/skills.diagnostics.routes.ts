import { Router, Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { getGateway } from '../../gateway';
import { validateBody } from '../../core/validation';
import { AppError, BadRequestError, NotFoundError, isAppError } from '../../core/app-error';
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
import {
  SafeHttpBodyLimitError,
  SafeHttpTimeoutError,
  safeHttpStreamRequest,
  validateExternalUrl,
} from '../../utils/safe-http';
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

import {
  SKILL_FALLBACK_PROMPTS,
  normalizePromptText,
  buildGeneratedSkillPrompt,
} from './skills.helpers';

/**
 * POST /:name/model-probe 请求体：四个覆盖项全部可选，缺省跟随 resolve/默认值；
 * timeoutMs 沿用 Number() 口径（数字字符串可转换）。未知字段透传，不收紧既有行为。
 */
const modelProbeBodySchema = z.object({
  thinkingMode: z.string().optional(),
  reasoningEffort: z.string().optional(),
  testInput: z.string().optional(),
  timeoutMs: z.coerce.number().optional(),
}).passthrough().prefault({});

export function registerSkillDiagnosticRoutes(router: Router): void {
/**
 * POST /:name/model-probe — 模型延迟探测（不执行 handler，直发上游）
 *
 * 用该 skill 的 resolve 路由（model/thinking/effort/endpoint）+ ACTIVE prompt，按
 * 指定思考档发一次流式请求，返回延迟与质量指标。admin 改为表单里的思考档后，
 * 点「试测」即可看新档位真实表现，不落库、不改配置。
 *
 * body（均可覆盖 resolve 后的生效值）:
 * - thinkingMode: 'default' | 'enabled' | 'disabled'（不传=跟随 resolve）
 * - reasoningEffort: 'default' | 'low' | 'high' | 'max'
 * - testInput: 附加的 user 消息（默认给个最小探测指令）
 * - timeoutMs: 覆盖超时（默认 180s）
 */
router.post('/:name/model-probe', validateBody(modelProbeBodySchema), async (req: Request, res: Response, next: NextFunction) => {
  const startedAt = Date.now();
  try {
    const { name } = req.params;
    const body = (req.body || {}) as {
      thinkingMode?: string;
      reasoningEffort?: string;
      testInput?: string;
      timeoutMs?: number;
    };

    // 1) resolve 真实路由（继承 skill_model_configs / agent / platform）
    const routerInstance = new APIRouter();
    const route = await routerInstance.resolve({ skillId: name }, req.user?.userId);

    // 2) 加载 ACTIVE prompt（与 gateway 同源，编译产物优先）
    const agentId = `skill:${name}`;
    const agentConfig = new AgentConfigService();
    const active = await agentConfig.getActivePrompt(agentId);
    const systemPrompt = active?.systemPrompt || '';
    if (!systemPrompt) {
      throw new BadRequestError(`Skill「${name}」无 ACTIVE prompt`);
    }

    // 3) 档位覆盖（低层已支持 low 透传；提 max 收敛 high）
    const thinkingMode = body.thinkingMode || route.thinkingMode || 'default';
    const reasoningEffort = body.reasoningEffort || route.reasoningEffort || 'default';
    const effectiveEffort = thinkingMode === 'disabled' ? 'default' : reasoningEffort;

    // 4) 发流式请求（与 executor 同协议：stream + include_usage）
    const endpoint = resolveChatCompletionsUrl(route.endpoint);

    // 4.5) SSRF 防护（安全审计 M3，与运行时执行器同源）：探测目标必须通过 safe-http 地址校验
    // （拒绝私网/本机/链路本地/元数据地址，生产强制 HTTPS）。此前这里是全站唯一绕过 safe-http
    // 的裸 fetch 点，且解密后的 apiKey 会随请求外发，endpoint 可被配置指到任意地址。
    const probePrivateNetworkPolicy = route.privateNetworkPolicy
      || (route.source === 'user-provider' || route.source === 'user-agent-override'
        ? 'public-only'
        : 'runtime');
    try {
      await validateExternalUrl(endpoint, { privateNetworkPolicy: probePrivateNetworkPolicy });
    } catch (error) {
      throw new BadRequestError(
        `探测目标地址被拒绝：${error instanceof Error ? error.message : String(error)}`,
      );
    }

    const userMsg = body.testInput?.trim() || '请用一句简短的中文说明你接到的指令并输出一个最小 JSON 示例。';
    const timeoutMs = Math.min(180_000, Math.max(10_000, Number(body.timeoutMs) || 180_000));

    // 与运行时同源：输出预算取 ACTIVE prompt 声明值（不再硬编码 131072），
    // 思考字段按模型能力 + 预算分离构造（见 doc/MODEL_GATEWAY_DESIGN.md §4.3/§4.4）。
    const declaredMaxTokens = typeof active?.maxTokens === 'number' ? active.maxTokens : undefined;
    const thinkingPolicy = buildThinkingPolicy({
      modelId: route.model,
      thinkingMode: thinkingMode as ThinkingMode,
      reasoningEffort: effectiveEffort as ReasoningEffort,
      maxTokens: declaredMaxTokens,
    });

    const requestBody: Record<string, unknown> = {
      model: route.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userMsg },
      ],
      max_tokens: thinkingPolicy.maxTokens ?? declaredMaxTokens ?? GLOBAL_DEFAULT_MAX_TOKENS,
      stream: true,
      stream_options: { include_usage: true },
      ...(thinkingPolicy.thinking ? { thinking: thinkingPolicy.thinking } : {}),
      ...(thinkingPolicy.reasoningEffort ? { reasoning_effort: thinkingPolicy.reasoningEffort } : {}),
    };

    // 探测响应体硬上限：SSE 正常远小于此值；只防“无上限流缓冲”把内存吃满。
    // 同时 safeHttpStreamRequest 会按校验过的 IP 钉选连接，消除 validate 与 fetch 之间的
    // DNS 重绑定窗口（旧实现在这里用裸 fetch，是全站唯一绕过 safe-http 的出口）。
    const PROBE_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    const decoder = new TextDecoder();
    let buf = '';
    let content = '';
    let reasoning = '';
    let finish = '';
    interface ProbeUsage {
      completion_tokens?: number;
      prompt_tokens?: number;
      completion_tokens_details?: { reasoning_tokens?: number };
    }
    let usage: ProbeUsage | null = null;
    let firstContentAt: number | null = null;
    let firstReasonAt: number | null = null;
    let upstreamStatus = 0;
    let errText = '';
    let sseDone = false;

    const consumeChunk = (chunk: Buffer) => {
      if (upstreamStatus && upstreamStatus !== 200) {
        if (errText.length < 300) {
          errText += chunk.toString('utf8', 0, Math.min(chunk.length, 300 - errText.length));
        }
        return;
      }
      if (sseDone) return;
      buf += decoder.decode(chunk, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { sseDone = true; break; }
        try {
          const evt = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }>;
            usage?: ProbeUsage;
          };
          const delta = evt.choices?.[0]?.delta;
          if (delta) {
            if (typeof delta.content === 'string' && delta.content) {
              if (firstContentAt === null) firstContentAt = Date.now() - startedAt;
              content += delta.content;
            }
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
              if (firstReasonAt === null) firstReasonAt = Date.now() - startedAt;
              reasoning += delta.reasoning_content;
            }
          }
          if (typeof evt.choices?.[0]?.finish_reason === 'string' && evt.choices[0].finish_reason) {
            finish = evt.choices[0].finish_reason;
          }
          if (evt?.usage) usage = evt.usage;
        } catch { /* partial chunk */ }
      }
    };

    try {
      const streamResult = await safeHttpStreamRequest(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${route.apiKey}`,
        },
        body: requestBody,
        timeoutMs,
        totalTimeoutMs: timeoutMs,
        maxResponseBytes: PROBE_MAX_RESPONSE_BYTES,
        privateNetworkPolicy: probePrivateNetworkPolicy,
        onHeaders: (status) => { upstreamStatus = status; },
        onChunk: consumeChunk,
      });
      upstreamStatus = streamResult.status;
    } catch (error: unknown) {
      const timedOut = error instanceof SafeHttpTimeoutError;
      const tooLarge = error instanceof SafeHttpBodyLimitError;
      const errorMessage = error && typeof error === 'object' && 'message' in error
        ? String((error as { message?: unknown }).message || '')
        : '';
      throw new AppError(
        timedOut
          ? `上游 ${timeoutMs}ms 内未响应（超时）`
          : tooLarge
            ? `上游响应超过 ${Math.round(PROBE_MAX_RESPONSE_BYTES / 1024 / 1024)}MB 上限`
            : errorMessage || '上游请求失败',
        {
          status: timedOut ? 504 : 502,
          expose: true,
          details: {
            durationMs: Date.now() - startedAt,
            resolved: {
              model: route.model,
              thinkingMode,
              reasoningEffort: effectiveEffort,
              source: route.source,
              endpoint,
            },
            aborted: timedOut,
          },
        },
      );
    }

    if (upstreamStatus !== 200) {
      throw new AppError(`上游返回 ${upstreamStatus}`, {
        status: 502,
        expose: true,
        details: {
          durationMs: Date.now() - startedAt,
          upstreamStatus,
          resolved: {
            model: route.model,
            thinkingMode,
            reasoningEffort: effectiveEffort,
            source: route.source,
            endpoint,
          },
          errText: errText.trim(),
        },
      });
    }

    const durationMs = Date.now() - startedAt;
    const opens = (content.match(/\{/g) || []).length;
    const closes = (content.match(/\}/g) || []).length;
    let jsonOk = 'bad';
    try {
      const parsed = JSON.parse(content.replace(/^```(?:json)?\s*|```$/g, '').trim());
      jsonOk = parsed && typeof parsed === 'object' ? 'ok' : 'bad';
    } catch { jsonOk = 'bad'; }

    return res.json({
      success: true,
      data: {
        durationMs,
        ttftContentMs: firstContentAt,
        ttftReasoningMs: firstReasonAt,
        contentChars: content.length,
        reasoningChars: reasoning.length,
        completionTokens: usage?.completion_tokens ?? null,
        reasoningTokens: usage?.completion_tokens_details?.reasoning_tokens ?? null,
        promptTokens: usage?.prompt_tokens ?? null,
        finish,
        jsonOk,
        bracesBalanced: opens === closes,
        resolved: {
          model: route.model,
          thinkingMode,
          reasoningEffort: effectiveEffort,
          source: route.source,
          endpoint,
        },
        contentPreview: content.slice(0, 400),
      },
    });
  } catch (error: unknown) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    const errorMessage = error && typeof error === 'object' && 'message' in error
      ? String((error as { message?: unknown }).message || '')
      : '';
    next(new AppError(errorMessage || '模型延迟探测失败', {
      status: 500,
      expose: true,
      details: { durationMs: Date.now() - startedAt },
    }));
  }
});

/**
 * 获取 Skill 当前生效 Prompt
 */
router.get('/:name/effective-prompt', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name } = req.params;
    const gateway = getGateway();
    const skill = gateway.getSkill(name);

    if (!skill) {
      // 兜底：teaching-peer-reinforcement 等以 skill: 前缀注册到 agent 体系的节点
      // 不在 SkillRegistry 中，但仍然有 active prompt 可读
      const promptService = new AgentConfigService();
      const agentId = `skill:${name}`;
      const activePrompt = await promptService.getActivePrompt(agentId);
      const fallbackPrompt = SKILL_FALLBACK_PROMPTS[name] || null;

      if (activePrompt) {
        const fallbackNormalized = normalizePromptText(fallbackPrompt);
        const activeNormalized = normalizePromptText(activePrompt.systemPrompt);
        const promptDrift = !!fallbackPrompt && activeNormalized !== fallbackNormalized;
        return res.json({
          success: true,
          data: {
            source: 'db-active',
            editable: true,
            agentId,
            prompt: activePrompt,
            fallbackPrompt,
            promptDrift,
            driftDetail: fallbackPrompt ? {
              activeVersion: activePrompt.version,
              fallbackAvailable: true,
              activeMatchesCode: !promptDrift,
            } : null,
          },
        });
      }

      if (fallbackPrompt) {
        return res.json({
          success: true,
          data: {
            source: 'code-fallback',
            promptMode: 'code-fallback',
            editable: true,
            agentId,
            prompt: {
              id: null,
              agentId,
              version: null,
              name: `${name} fallback prompt`,
              description: '代码内置默认 Prompt',
              systemPrompt: fallbackPrompt,
              model: null,
              temperature: null,
              maxTokens: null,
              status: 'FALLBACK',
            },
            fallbackPrompt,
            promptDrift: false,
            driftDetail: {
              activeVersion: null,
              fallbackAvailable: true,
              activeMatchesCode: true,
            },
          },
        });
      }

      throw new NotFoundError('Skill not found');
    }

    const promptService = new AgentConfigService();
    const agentId = `skill:${name}`;
    const activePrompt = await promptService.getActivePrompt(agentId);
    const fallbackPrompt = SKILL_FALLBACK_PROMPTS[name] || null;
    const fallbackNormalized = normalizePromptText(fallbackPrompt);

    if (activePrompt) {
      const activeNormalized = normalizePromptText(activePrompt.systemPrompt);
      const promptDrift = !!fallbackPrompt && activeNormalized !== fallbackNormalized;

      return res.json({
        success: true,
        data: {
          source: 'db-active',
          editable: true,
          agentId,
          prompt: activePrompt,
          fallbackPrompt,
          promptDrift,
          driftDetail: fallbackPrompt ? {
            activeVersion: activePrompt.version,
            fallbackAvailable: true,
            activeMatchesCode: !promptDrift,
          } : null,
        },
      });
    }

    if (fallbackPrompt) {
      return res.json({
        success: true,
        data: {
          source: 'code-fallback',
          promptMode: 'code-fallback',
          editable: true,
          agentId,
          prompt: {
            id: null,
            agentId,
            version: null,
            name: `${name} fallback prompt`,
            description: '代码内置默认 Prompt',
            systemPrompt: fallbackPrompt,
            model: null,
            temperature: null,
            maxTokens: null,
            status: 'FALLBACK',
          },
          fallbackPrompt,
          promptDrift: false,
          driftDetail: {
            activeVersion: null,
            fallbackAvailable: true,
            activeMatchesCode: true,
          },
        },
      });
    }

    const generatedPrompt = buildGeneratedSkillPrompt(skill, name);
    return res.json({
      success: true,
      data: {
        source: 'generated-default',
        promptMode: 'generated-default',
        editable: true,
        agentId,
        prompt: {
          id: null,
          agentId,
          version: null,
          name: `${name} generated default prompt`,
          description: '根据 Skill 定义生成的默认 Prompt 草案',
          systemPrompt: generatedPrompt,
          model: null,
          temperature: null,
          maxTokens: null,
          status: 'GENERATED',
        },
        fallbackPrompt: generatedPrompt,
        promptDrift: false,
        driftDetail: {
          activeVersion: null,
          fallbackAvailable: true,
          activeMatchesCode: true,
        },
      },
    });
  } catch (error) {
    if (isAppError(error)) {
      next(error);
      return;
    }
    next(new AppError(error instanceof Error ? error.message : 'Unknown error', {
      status: 500,
      expose: true,
    }));
  }
});

}
