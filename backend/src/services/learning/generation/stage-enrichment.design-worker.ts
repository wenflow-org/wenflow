/* eslint-disable @typescript-eslint/no-explicit-any */
import prisma from '../../../config/database';
import { logger } from '../../../utils/logger';
import { withTransaction } from '../../../utils/with-transaction';
import { executeSkill } from '../../../skills';
import { recordKcMappingDegradation } from './kc-mapping-degradation';
import { runWithPathGenerationContext } from './generation-request-context';
import { auditPathStageAgentsSandboxRefs } from './stage-sandbox-ref-audit';
import { stageDesignerDefinition } from '../../../skills/path-task-design';
import {
  applyGranularityBoundsToHints,
  clampHintsToOneSitting,
  clampStageMinutesToBudget,
  clampStageTasksToHints,
  ONE_SITTING_MAX_HOURS,
  orderStageTasksByTopology,
  remapStageTaskReferences,
  repairForwardReferences,
} from '../path-planning-hints';
import {
  appendDescriptionNote,
  buildCapacityDeficitNote,
  buildPathFillNote,
  reconcileDeliveryConservation,
} from './path-fill-note';
import { auditStageBudget } from './stage-budget-invariant';
import { resolveTargetTotalHoursFromData } from './path-budget-clamp';
import { auditGeneratedPath, reorderStageTasks } from './path-structure-integration';
import { sanitizeUserFacingText } from '../user-facing-text';
import { detectStageFiller, isStageFiller, detectCrossStageFiller, isCrossStageFiller } from './stage-filler';
import { buildSupplementRequest, mergeSupplementTasks, needsLessonSupplement } from './stage-task-supplement';
import { applyCrossStageDedup, buildExistingStageTitles } from './stage-cross-stage-dedup';
import { detectCrossStageActionRepeat } from './stage-cross-stage-action';
import {
  supplementZeroRefStage,
  createZeroRefSupplementGate,
  type ZeroRefSupplementAudit,
} from './stage-material-supplement';
import { schoolAnchorCoverage, type PathSchoolAnchor } from './school-anchor';
import { buildAnchorGoalNote } from './school-anchor-goal';
import { mapAndPersistKcAnnotation, mergeKcStageAnnotation, bindKcLinksToSubtaskIds, type KcAnnotation } from './kc-annotation';
import { assembleStageDesignerChannels } from '../../field-dispatcher';
import { extractPromptMaterials, STAGE_MATERIAL_LIMITS, collectMaterialSectionRefs } from '../../materials/material-prompt-projection';
import { buildSectionSemanticOrder } from '../../materials/material-semantic-order';
import { summarizeSectionRefPositions } from '../../materials/material-refs';
import { auditStageMaterialCoverage } from './stage-material-coverage-audit';
import type { PreviousStageOutcome } from './progressive-design';
import {
  assertGenerationRunFence,
  assertStageTasksPresent,
  calculateStageProgress,
} from '../path-generation-status';
import { assertPathMutationSafe, isPathMutationConflictError } from '../path-mutation-safety';
import { conceptRegistryService } from '../../learner/concept-registry.service';
import { conceptGraphService } from '../../learner/concept-graph.service';
import { normalizeConceptKey } from '../../memory/concept-key';
import {
  buildConceptMap,
  generateDisplayLabel,
  getSceneFramingNormalizedInput,
  normalizePathTaskType,
  parsePathCognitiveDesign,
  parsePathPromptTemplate,
  resolveMilestoneConcept,
  resolvePersistedNormalizedInput,
  resolveTaskConcept,
} from '../learning.helpers';
import type { GeneratePathData } from '../learning.types';
import { createDomainEvent } from '../../../events/contracts';
import { enqueueDomainEvent } from '../../../events/outbox.repository';
import { dashboardGuidanceSnapshotService } from '../../learner/DashboardGuidanceSnapshotService';
import {
  claimQueuedGenerationRun,
  failGenerationRun,
  getActiveGenerationRun,
  heartbeatGenerationRun,
  recordPathGenerationStageLog,
  restorePathAfterMutationConflict,
  restorePathStatusAfterRunSettled,
  startGenerationHeartbeat,
  updatePathGenerationStatus,
  createGenerationId,
} from './run-lifecycle';
import { listEmptyMilestoneIds } from './retry-policy';
import { applyPlanningMaterialScope, scopePrerequisiteTreeToStage } from './stage-enrichment';
import { detectUnjudgeableAcceptance } from './stage-acceptance-guard';
import { detectArtifactProductionTasks, looksLikeCraftSubject } from './stage-artifact-guard';

export function createStageDesignWorker(ctx: Record<string, any>): (stageIndex: number) => Promise<void> {
    const { pathId, runId, data, options, progressive, appendOnly, appendMilestoneIds, restrictMilestoneIds, learningPath, allMilestones, existingStageTitles, parsedTemplate, normalizedInput, pathCognitiveDesign, pathSchoolAnchor, stageDesignerBaseInput, stageDesignRawOutputs, stageMaterialAudit, zeroRefSupplementGate, stageDesignOutputs, stageTaskSummaries, buildStageHints, triggerSource, startTime, inFlightStageItemIds, ctxState } = ctx;
    const processStageDesign = async (stageIndex: number): Promise<void> => {
      const milestone = learningPath.milestones[stageIndex];
      // 全局位次（渐进/追加下 stageIndex 恒从 0 起）：末阶段、前序阶段、阶段地图都按全量路径算。
      const globalStageIndex = Math.max(0, allMilestones.findIndex((item) => item.id === milestone.id));
      const stageStartedAt = new Date();
      const stageItemId = createGenerationId('pgsi');
      inFlightStageItemIds.add(stageItemId);
      await prisma.path_generation_stage_items.create({
        data: {
          id: stageItemId,
          runId,
          milestoneId: milestone.id,
          stageNumber: milestone.stageNumber,
          status: 'processing',
          heartbeatAt: stageStartedAt,
          startedAt: stageStartedAt
        }
      });
      const previousMilestone = globalStageIndex > 0 ? allMilestones[globalStageIndex - 1] : null;
      // 配置式跨轮上下文（第三条链）：routings 表 path-agent 注入行抽值优先，回退手拼
      const { channels: designerChannels, skipped: designerSkipped } =
        await assembleStageDesignerChannels({
          previousMilestone: previousMilestone ? {
            stageNumber: previousMilestone.stageNumber,
            title: previousMilestone.title,
            coreConcept: previousMilestone.coreConceptId || null,
          } : null,
        }).catch(() => ({ channels: {}, skipped: [] }));
      if (designerSkipped.length > 0) {
        logger.warn('[path-generation] path-task-design channels skipped (config-driven extraction)', {
          runId,
          milestoneId: milestone.id,
          skipped: designerSkipped,
        });
      }
      // 逐阶段任务锚（2026-09-28 去等分）：按本阶段实际学时反推 targetSubtasksForStage，
      // 替换共享 baseInput 里的全局 planningHints（全局锚按总学时均摊 + 「恰好 N 课」规则
      // = 5×10 式等分的来源）。clamp 用同一份逐阶段 hints，保证锚与硬上界一致。
      const stageHints = buildStageHints(milestone);
      // 时间降维（2026-11-24）：stageHints 仍用于代码侧 clamps/补课护栏，但**不把小时/任务数配额
      // 交给提示词**——模型只应看到内容体量档与单次坐姿上限，课数由结束节点决定。
      const promptHints = stageHints ? { ...(stageHints as Record<string, any>) } : null;
      if (promptHints) {
        for (const key of [
          'targetSubtasksForStage',
          'stageMinutesBudget',
          'targetTotalHours',
          'targetHoursPerMilestone',
          'targetMinutesPerTask',
          'targetSubtasksPerStage',
          'targetMilestones',
          'subtasksPerStageRange',
          'conceptRange',
          'maxWeeks',
          'maxWeeksSource',
          'paceSignal',
          'capacityDeficit',
        ]) {
          delete promptHints[key];
        }
      }
      const stageNormalizedInput = promptHints && (normalizedInput as any)
        ? { ...(normalizedInput as any), planningHints: promptHints }
        : normalizedInput;
      // 资料章节按阶段位次分配（2026-10-17）：任务层每阶段只带 8 段，此前恒取前 8 段 ⇒
      // 24 章节的包里后 2/3 永远不可见，路径引用恒落原文前部（20 goal A/B：后半引用 9%）。
      // 按阶段位次切连续窗口：首阶段看头、末阶段看尾，整条路径才有机会覆盖全文。
      const materialWindow = {
        stageNumber: milestone.stageNumber,
        stageCount: allMilestones.length,
      };
      // 窗口内语义排序（#119 优化项 2）：只重排同一窗口里的顺序（成员/数量不变），
      // 实证依据=现有引用语义分位 0.54–0.69、模型偏爱先出现的资料。
      // fail-open：embedding 不可用/报错/章节不足时返回 null，按原顺序喂（生成链不受影响）。
      // kill switch：STAGE_MATERIAL_SEMANTIC_ORDER=0。
      let stageSectionOrder: Map<string, number> | null = null;
      if (process.env.STAGE_MATERIAL_SEMANTIC_ORDER !== '0') {
        try {
          const refs = collectMaterialSectionRefs(normalizedInput);
          if (refs.length >= 2) {
            stageSectionOrder = await buildSectionSemanticOrder({
              query: [milestone.title, milestone.goal, milestone.description]
                .map((part) => String(part || '').trim())
                .filter(Boolean)
                .join('；'),
              sections: refs,
            });
          }
        } catch (error) {
          // buildSectionSemanticOrder 自身已 fail-open；这里兜底防将来改动把异常抛出来打断生成
          logger.warn('[path-generation] 阶段资料语义排序失败（按原位次继续）', {
            runId,
            milestoneId: milestone.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      const stageMaterials = extractPromptMaterials(
        normalizedInput,
        STAGE_MATERIAL_LIMITS,
        materialWindow,
        stageSectionOrder,
        // 覆盖约束的语义重排（#119 优化项 3，2026-10-19）：候选放开到全文、
        // 按「窗口分布三分位配额（前/中/后各≥1）+ 语义名次」选节——引用语义分位向窗口内上限
        // 靠拢的同时，后半覆盖不低于窗口方案。fail-open：无名次映射（embedding 不可用）时
        // 自动退回窗口切片路径。kill switch：STAGE_MATERIAL_QUOTA_RERANK=0。
        process.env.STAGE_MATERIAL_QUOTA_RERANK !== '0'
      );
      const previousStageTaskSummary = previousMilestone
        ? (stageTaskSummaries.get(previousMilestone.id)
          ?? (Array.isArray((previousMilestone as any).subtasks) && (previousMilestone as any).subtasks.length
            ? (previousMilestone as any).subtasks.map((task: any) => ({
                title: task.title,
                type: task.taskType ?? null,
                estimatedMinutes: task.estimatedMinutes ?? null,
              }))
            : null))
        : null;
      const stageDesignerInput = {
        milestone: {
          stageNumber: milestone.stageNumber,
          title: milestone.title,
          coreConcept: milestone.coreConceptId || null,
          description: milestone.description || null,
          goal: milestone.goal || null,
          // 2026-11-24 时间降维：estimate-hours 不再是任务设计输入（避免用学时反推课数/分钟）。
          // 保留在 paths/milestones 表供展示与汇总；任务设计只看独立认知闭环。
          // 2026-11-20：loadTarget 存在 cognitiveCore.loadProfile 里，此前没进 milestone 输入，
          // 导致 path-task-design 的「low 时每任务 ≤1 个新概念」规则永远不触发（语法阶段 1
          // 第 1 课挂 3 个 KC 的实证）。这里按 stageNumber 取当前阶段的负荷档位注入。
          loadTarget: (() => {
            const distribution = (parsedTemplate as any)?.cognitiveCore?.loadProfile?.stageLoadDistribution;
            const entry = Array.isArray(distribution)
              ? distribution.find((item: any) => Number(item?.stageNumber) === Number(milestone.stageNumber))
              : null;
            return entry?.loadTarget ?? null;
          })(),
          zpdDistance: (() => {
            const distribution = (parsedTemplate as any)?.cognitiveCore?.loadProfile?.stageLoadDistribution;
            const entry = Array.isArray(distribution)
              ? distribution.find((item: any) => Number(item?.stageNumber) === Number(milestone.stageNumber))
              : null;
            return entry?.zpdDistance ?? null;
          })(),
        },
        ...(previousMilestone ? {
          previousMilestone: {
            // #167：配置抽值（stageNumber/title/coreConcept）与手拼回退二选一后，
            // 再与上一阶段任务摘要合并——原实现以配置抽值优先并直接短路，
            // 使 tasks 分支永不执行，而提示词把 tasks 声明为跨阶段去重/衔接的唯一事实源。
            ...(designerChannels['previousMilestone'] || {
              stageNumber: previousMilestone.stageNumber,
              title: previousMilestone.title,
              coreConcept: previousMilestone.coreConceptId || null,
            }),
            // 幽灵通道修复（2026-10-26）：上一阶段真实任务清单（串行生成后才存在）。
            // 首操作任务借此真正「用上一阶段刚产出的东西」，而非只靠阶段标题猜。
            // 渐进模式下上一阶段的任务在 DB 里（本轮不重新设计它），回退见 previousStageTaskSummary。
            ...(previousStageTaskSummary ? { tasks: previousStageTaskSummary } : {}),
          },
        } : {}),
        ...stageDesignerBaseInput,
        ...(stageMaterials ? { materials: stageMaterials } : {}),
        normalizedInput: stageNormalizedInput,
        // 拓扑（2026-11-18）：planning 已判定的路径类型，任务层据此选形态（builder 作品主线 / exam 真题 / 诊断翻车靶子）
        ...((parsedTemplate as any)?.pathTopology ? { pathTopology: (parsedTemplate as any).pathTopology } : {}),
        // 全路径阶段地图（2026-10-03 A/B 审计实证：path-task-design 逐阶段调用只见当前阶段，
        // 「真实动作前两个阶段」「跨阶段去重」类规则因看不见全局而无法执行——
        // 前置真实动作任务占比 A/B 实测 0.3%→1.4% 几乎未动）。注入全部阶段标题与当前位次，
        // 让单阶段调用具备全局视野；数据来自内存中的 milestones，无额外查询。
        pathStageMap: {
          stageCount: allMilestones.length,
          currentStageNumber: milestone.stageNumber,
          stages: allMilestones.map((m) => ({
            stageNumber: m.stageNumber,
            title: m.title,
            // 2026-11-24：不向任务设计暴露每阶段学时；阶段位次/分工/概念边界足够。
            // 阶段概念边界（2026-11-20）：task-design 需要知道后序阶段解锁了哪些概念，
            // 才能把“不得把后序概念写进本阶段验收”落到概念名而不是只靠标题猜。
            coreConceptName: (m as any).coreConceptName
              || (Array.isArray((parsedTemplate as any)?.cognitiveCore?.coreConcepts)
                ? (parsedTemplate as any).cognitiveCore.coreConcepts.find(
                    (concept: any) => concept?.id && concept.id === (m as any).coreConceptId,
                  )?.name ?? null
                : null),
          })),
        },
        // 全部前序阶段任务标题（2026-10-27 R1 夜批实证：previousMilestone.tasks 只给上一阶段，
        // 阶段 N≥3 看不到更早阶段，跨阶段重复仍占 12/95（duplicateTask 第二大 flag；
        // D14 三个阶段各排一次「回放被岔开的对话」）。标题体积小（≤60 条），全量注入。
        // 2026-11-19：按全局位次取前序；渐进模式下前序阶段的任务已在 DB，摘要缺失时从快照回退。
        ...(globalStageIndex > 0 ? {
          allPreviousStageTasks: (() => {
            const stages = allMilestones
              .slice(0, globalStageIndex)
              .map((m) => ({
                stageNumber: m.stageNumber,
                tasks: (stageTaskSummaries.get(m.id)
                  || (Array.isArray((m as any).subtasks)
                    ? (m as any).subtasks.map((task: any) => ({ title: task.title }))
                    : []))
                  .map((t: any) => t.title)
                  .filter(Boolean),
              }))
              .filter((s) => s.tasks.length > 0);
            // 注入留痕（2026-10-27）：agent_call_logs 输入截断无法验证，显式打日志供夜批核对
            logger.info('[stage-dedup-source] allPreviousStageTasks 已注入', {
              pathId: learningPath.id,
              stageNumber: milestone.stageNumber,
              sourceStages: stages.length,
              sourceTasks: stages.reduce((n, s) => n + s.tasks.length, 0),
            });
            return stages;
          })(),
        } : {}),
        // 渐进式（批次 D）：上一阶段的学习者账本信号——脆弱/挣扎概念、先修缺口、
        // wrapup 里仍未掌握的点。path-task-design 据此调整下一阶段的坡度与回补任务。
        ...(progressive && options.previousStageOutcome
          ? { previousStageOutcome: options.previousStageOutcome }
          : {}),
        repairHints: null,
        ...(pathSchoolAnchor ? { schoolAnchor: pathSchoolAnchor } : {}),
      };
      if (!ctxState.stageSandboxSample) ctxState.stageSandboxSample = stageDesignerInput;
      const stageResult = await executeSkill(stageDesignerDefinition, stageDesignerInput);

      const rawStageTasks = Array.isArray(stageResult?.subtasks) ? stageResult.subtasks : [];
      // hints 硬执行：模型把 subtasksPerStageRange 当软参考（实测 hints=[2,2] 仍给 5 任务/段），
      // 这里按上界兜底裁剪，否则体量锚在上端失效（输出不随锚变化 ⇒ 连校准都测不了）。
      let stageTasks = clampStageTasksToHints(rawStageTasks, stageHints || (normalizedInput as any)?.planningHints, { skipCountCap: true });
      if (stageTasks.length !== rawStageTasks.length) {
        logger.warn(`[stage-hints-clamp] 任务数按 hints 兜底裁剪：stage${milestone.stageNumber} ${rawStageTasks.length} → ${stageTasks.length}`);
      }
      // 补课（2026-09-30）：targetSubtasksForStage 是**下限**（提示词规则 30 早已写明），
      // 但模型惯性仍用长课时顶掉课数（法考案例：每阶段要 30 课、8 阶段 7 个只给 5-10 课，
      // 实交付 0.18×自述预算）。不足锚的 70% 时做**一次**补课调用，补的是清单外的新方向；
      // 同阶段标题近似的换皮课一律丢弃（评审实证：强填产同质化）。补不齐留缺口账，不硬塞。
      // 2026-10-26 双条件（外部评审悖论4）：课数不足**且**分钟未饱和（<75% 预算）才补——
      // 2×30 分钟扎实装满 60 分钟预算而锚是 3 课时，强补只会压薄每课或产凑数任务。
      const wantedLessons = Number((stageHints as any)?.targetSubtasksForStage);
      let supplementAudit: Record<string, unknown> | null = null;
      if (needsLessonSupplement(
        stageTasks,
        wantedLessons,
        (stageHints as any)?.stageMinutesBudget,
        // 与 path-task-design「补课调用」规则同源：只有 exam 路径把课数锚当下限。
        // 2026-11-22 修契约短路：Phase 4 标签退场后契约会话 intentType=null，经 `?? undefined`
        // 会把门禁整个跳过（非考试契约路径按 70% 规则强补，与 Exit Node「宁少勿凑」相反）。
        // 现按三层解析：显式旧标签 > 路径拓扑 exam（契约下由 path-planning 判定）> 其余关闸；
        // 旧数据无标签且无拓扑时保持旧行为（门禁不启用）。
        { intentType: (() => {
            const learnerIntentType = (normalizedInput as any)?.learnerProfile?.intentType;
            const pathTopology = (parsedTemplate as any)?.pathTopology;
            if (learnerIntentType === 'exam' || pathTopology === 'exam') return 'exam';
            if (learnerIntentType !== undefined) return learnerIntentType; // null（契约非考试）→ 门禁启用并关闭
            return undefined; // 极旧数据无标签无拓扑：保持旧行为
          })() },
      )) {
        const initialCount = stageTasks.length;
        const supplementRequest = buildSupplementRequest(
          stageTasks,
          wantedLessons,
          milestone.stageNumber,
          ((stageHints as any)?.subtaskMinutesRange as [number, number]) || null,
        );
        const supplementResult = await executeSkill(stageDesignerDefinition, {
          ...stageDesignerInput,
          supplementRequest,
        }).catch((error: unknown) => {
          logger.warn(`[stage-supplement] 补课调用失败，保留原产出：stage${milestone.stageNumber}`, {
            runId,
            milestoneId: milestone.id,
            error: String(error).slice(0, 200),
          });
          return null;
        });
        const incoming = Array.isArray((supplementResult as any)?.subtasks)
          ? (supplementResult as any).subtasks
          : [];
        if (incoming.length > 0) {
          const { merged, added, dropped, dropReasons } = mergeSupplementTasks(stageTasks, incoming, {
            upper: Number((stageHints as any)?.subtasksPerStageRange?.[1]) || null,
            // 只补首轮缺失的动作族：新增课若把首轮整个认知弧原样重跑，学习者感知到的
            // 就是「同一件事换说法」（评审实证：类型分布逐族重复，字面相似度却 <0.5）。
            requireTypeNovelty: 'taskType',
          });
          if (added.length > 0) {
            stageTasks = clampStageTasksToHints(merged, stageHints || (normalizedInput as any)?.planningHints, { skipCountCap: true });
          }
          supplementAudit = {
            requested: wantedLessons,
            initial: initialCount,
            incoming: incoming.length,
            added: added.length,
            dropped: dropped.length,
            dropReasons,
            final: stageTasks.length,
          };
          logger.warn(`[stage-supplement] stage${milestone.stageNumber} 补课：要 ${wantedLessons} 首轮 ${initialCount} → 新增 ${added.length}（丢弃 ${dropped.length}：近重复${dropReasons.duplicate}/同动作族${dropReasons.typeRepeat}/无类型${dropReasons.noType}/脏数据${dropReasons.invalid}）→ ${stageTasks.length}`, {
            runId,
            milestoneId: milestone.id,
          });
        }
      }
      assertStageTasksPresent(milestone.stageNumber, stageTasks);
      const isFinalStage = globalStageIndex === allMilestones.length - 1;
      // 跨阶段动作族复读拦截（2026-11-18 外评）：标题相似度闸抓不到「换材料重做同一动作」。
      // 阶段 2 若只把阶段 1 的「指认组件 / 抽掉组件看露馅」换一段记录再做一遍，带修复提示重调一次；
      // 重调仍重复则保留原产出并留痕（宁可留痕，不静默清空阶段）。
      if (globalStageIndex > 0) {
        // 渐进/追加 run 只设计当前阶段，stageDesignOutputs 里没有前序阶段 → 从全量快照的
        // 已落库任务补齐，否则跨阶段动作族复读闸在渐进模式下对新路径全程空转。
        const priorTasks = [
          ...allMilestones
            .slice(0, globalStageIndex)
            .flatMap((m) => (Array.isArray((m as any).subtasks) ? (m as any).subtasks : []))
            .map((task: any) => ({
              title: task.title,
              type: task.taskType ?? null,
              description: task.description ?? null,
            })),
          ...stageDesignOutputs
            .filter((stage) => stage.stageNumber < milestone.stageNumber)
            .flatMap((stage) => stage.subtasks as Array<Record<string, unknown>>),
        ];
        const actionRepeat = detectCrossStageActionRepeat(
          stageTasks as Array<Record<string, unknown>>,
          priorTasks,
        );
        if (actionRepeat.repeated) {
          logger.warn('[stage-action-diversity] 检出跨阶段动作族重复，带修复提示重调一次', {
            pathId: learningPath.id,
            stageNumber: milestone.stageNumber,
            repeatedFamilies: actionRepeat.repeatedFamilies,
            previousExamples: actionRepeat.previousExamples,
          });
          // produce（论文/成稿产出）留给最后一个阶段，前序阶段不再把「写正文」当新动作族。
          const availableFamilies = (['diagnose', 'design', 'build', 'produce', 'transfer'] as const)
            .filter((family) => family !== 'produce' || isFinalStage)
            .filter((family) => !actionRepeat.previousFamilies.includes(family));
          const retryResult = await executeSkill(stageDesignerDefinition, {
            ...stageDesignerInput,
            repairHints: {
              actionDiversityFixes: {
                reason: '本阶段任务与前序阶段使用了同一动作族，只是换了材料；学习者会感到同一节课又上了一遍',
                previousFamilies: actionRepeat.previousFamilies,
                repeatedFamilies: actionRepeat.repeatedFamilies,
                previousExamples: actionRepeat.previousExamples,
                requiredNewFamilies: availableFamilies,
                rules: `重写本阶段任务：至少引入一个新动作族（${isFinalStage ? '诊断/纠错、设计/映射、搭建/配置、论证/产出、迁移/综合' : '诊断/纠错、设计/映射、搭建/配置、迁移/综合；论文正文产出留给最后一个阶段'}），不得再让学习者在另一段记录里指认组件、对比缺失组件或重做前序动作；材料可以换，但动作必须升级。`,
              },
            },
          } as any).catch((error: unknown) => {
            logger.warn('[stage-action-diversity] 修复重调失败，保留原产出', {
              pathId: learningPath.id,
              stageNumber: milestone.stageNumber,
              error: String(error).slice(0, 200),
            });
            return null;
          });
          const retryTasks = Array.isArray((retryResult as any)?.subtasks)
            ? (retryResult as any).subtasks as Array<Record<string, unknown>>
            : [];
          if (retryTasks.length > 0) {
            const after = detectCrossStageActionRepeat(retryTasks, priorTasks);
            if (!after.repeated) {
              stageTasks = clampStageTasksToHints(retryTasks, stageHints || (normalizedInput as any)?.planningHints, { skipCountCap: true });
              logger.warn('[stage-action-diversity] 修复重调采纳', {
                pathId: learningPath.id,
                stageNumber: milestone.stageNumber,
                beforeFamilies: actionRepeat.repeatedFamilies,
                afterFamilies: after.currentFamilies,
              });
            } else {
              logger.warn('[stage-action-diversity] 修复重调仍重复，保留原产出', {
                pathId: learningPath.id,
                stageNumber: milestone.stageNumber,
                families: after.repeatedFamilies,
              });
            }
          }
        }
      }
      // 验收越界拦截（2026-10-26 外部评审 #4/#5）：platformJudgment=not_judgeable 时，
      // 验收词必须落在「学习者文字自述 + 可记录练习事实」上——平台是纯文本的，琴声/手型
      // 进不了系统，「声音清晰无闷响」「手型标准」这类判据给了下游 teaching 判官一个
      // 永远无法执行的标准，只能放水（学习者复述形容词即通关）。这里确定性检测越界验收，
      // 命中则带 repairHints.acceptanceFixes 重调**一次**；重调仍越界则放行并留审计
      // （不阻塞、不改写文本——自动拼接前缀会改写语义，比越界更糟）。
      const stagePlatformJudgment = (stageNormalizedInput as any)?.learnerProfile?.platformJudgment;
      if (stagePlatformJudgment === 'not_judgeable') {
        const violations = detectUnjudgeableAcceptance(stageTasks as Array<Record<string, unknown>>);
        if (violations.length > 0) {
          logger.warn('[stage-judgeability] not_judgeable 验收越界，带修复提示重调一次', {
            pathId: learningPath.id,
            stageNumber: milestone.stageNumber,
            violations: violations.map((v) => v.taskTitle),
          });
          const retryResult = await executeSkill(stageDesignerDefinition, {
            ...stageDesignerInput,
            repairHints: {
              acceptanceFixes: {
                reason: '以下任务的验收标准要求平台判定它看不到/听不到的身体动作或声音属性，平台只能依据学习者的文字记录判断',
                rules: '验收必须改写为「平台不判动作质量，只接收学习者自述/复盘」；不得要求打卡、记录练习量或用自评练习事实冒充动作验收；若任务无法删除，保留原理/归因说明，不得生成训练计划或打卡课表',
                tasks: violations,
              },
            },
          } as any).catch((error: unknown) => {
            logger.warn('[stage-judgeability] 验收修复重调失败，保留原产出', {
              pathId: learningPath.id,
              stageNumber: milestone.stageNumber,
              error: String(error).slice(0, 200),
            });
            return null;
          });
          const retryTasks = Array.isArray((retryResult as any)?.subtasks) ? (retryResult as any).subtasks as Array<Record<string, unknown>> : [];
          if (retryTasks.length > 0) {
            const remaining = detectUnjudgeableAcceptance(retryTasks);
            if (remaining.length < violations.length) {
              stageTasks = clampStageTasksToHints(retryTasks, stageHints || (normalizedInput as any)?.planningHints, { skipCountCap: true });
              logger.warn('[stage-judgeability] 验收修复重调采纳', {
                pathId: learningPath.id,
                stageNumber: milestone.stageNumber,
                before: violations.length,
                after: remaining.length,
              });
            }
          }
        }
      }
      // 工件生产课拦截（2026-11-09 外评「伪 PBL 造表味」结构手术第 1 刀）：非创作类学科的
      // 任务被写成「产出XX清单/定稿/回写」时，带修复提示重调一次；仍命中放行留痕
      // （不阻塞、不改写文本——与验收越界守卫同一形状：误伤代价=一次重调，漏检代价=
      // 学习者花一节课替系统做表）。创作类学科（代码/文章/攻略等）工件即目标，不拦。
      const artifactCraftText = [
        (normalizedInput as any)?.problemSpace?.realProblem,
        (normalizedInput as any)?.problemSpace?.scenario,
        (normalizedInput as any)?.confirmedProposal?.learningDirection,
        (normalizedInput as any)?.confirmedProposal?.firstDeliverable,
        (normalizedInput as any)?.subject,
        (normalizedInput as any)?.goal,
      ].filter((v) => typeof v === 'string' && v.trim()).join(' ');
      if (!looksLikeCraftSubject(artifactCraftText)) {
        const artifactViolations = detectArtifactProductionTasks(stageTasks as Array<Record<string, unknown>>);
        if (artifactViolations.length > 0) {
          logger.warn('[stage-artifact] 非创作类路径检出文书生产课，带修复提示重调一次', {
            pathId: learningPath.id,
            stageNumber: milestone.stageNumber,
            violations: artifactViolations.map((v) => v.taskTitle),
          });
          const artifactRetry = await executeSkill(stageDesignerDefinition, {
            ...stageDesignerInput,
            repairHints: {
              artifactFixes: {
                reason: '以下任务是「文书生产课」（让学习者产出清单/卡片/流程图/定稿），而清单一类文档是给学生的教具，不是要花一节课生产的功课',
                rules: '改写成综合实战：把本阶段学的判断与方法在无提示条件下连续应用到带陷阱的新例上并验收做对质量（如「5 个真题分子不看提示连判并写依据」「综合分录 10 题做对 7 道」）；标题/描述/验收里不得出现「产出/定稿/回写/固化 + 清单/卡/流程图」组合；错题要点由平台课后自动生成，不占课时',
                tasks: artifactViolations,
              },
            },
          } as any).catch((error: unknown) => {
            logger.warn('[stage-artifact] 文书课修复重调失败，保留原产出', {
              pathId: learningPath.id,
              stageNumber: milestone.stageNumber,
              error: String(error).slice(0, 200),
            });
            return null;
          });
          const artifactRetryTasks = Array.isArray((artifactRetry as any)?.subtasks)
            ? (artifactRetry as any).subtasks as Array<Record<string, unknown>>
            : [];
          if (artifactRetryTasks.length > 0) {
            const artifactRemaining = detectArtifactProductionTasks(artifactRetryTasks);
            if (artifactRemaining.length < artifactViolations.length) {
              stageTasks = clampStageTasksToHints(artifactRetryTasks, stageHints || (normalizedInput as any)?.planningHints);
              logger.warn('[stage-artifact] 文书课修复重调采纳', {
                pathId: learningPath.id,
                stageNumber: milestone.stageNumber,
                before: artifactViolations.length,
                after: artifactRemaining.length,
              });
            }
          }
        }
      }
      // 阶段内认知动作拓扑序（2026-10-25 外部评审实证）：prompt 规则 65 要求
      // 「建立 → 应用 → 收束」，但只是软约束。实证倒挂：py-clean S5 先 refine(复查脚本)
      // 后 model(写脚本)、eng-syntax S4 先 consolidate(产出流程卡) 后 model(才练嵌套句)、
      // power-train S1 先 execute(踩五档功率) 后 diagnose(定恢复放行判据，用户腿酸未恢复)。
      // 稳定排序，同档内保留模型给的相对顺序；已是正序时恒等变换（零行为变化）。
      const orderedTasks = orderStageTasksByTopology(stageTasks as Array<{ type?: string }>);
      if (orderedTasks.some((task, index) => task !== stageTasks[index])) {
        logger.warn('[stage-topology] 阶段内认知动作顺序倒挂，已确定性重排', {
          pathId: learningPath.id,
          stageNumber: milestone.stageNumber,
          before: (stageTasks as any[]).map((t) => String(t?.type || '?')),
          after: orderedTasks.map((t) => String(t?.type || '?')),
        });
        // 重排必须同步改写描述里的「任务 N」引用，否则原「沿用任务 1」会变成自指
        // （2026-10-26 实测：重排后 5/10 条路径被判 prerequisiteGap，根因全是编号失配）。
        stageTasks = remapStageTaskReferences(stageTasks as any[], orderedTasks as any[]) as typeof stageTasks;
      }
      // 拓扑重排只改编号，语义上的「T3 基于任务4」仍会指向后面的任务：
      // acquire 安全前移；其余跨档前向引用改写为标题，避免留下会再次失配的数字指针。
      const forwardRepair = repairForwardReferences(stageTasks as any[]);
      if (forwardRepair.repaired.length > 0) {
        logger.warn('[stage-topology] 前向任务引用已修复', {
          pathId: learningPath.id,
          stageNumber: milestone.stageNumber,
          repaired: forwardRepair.repaired,
        });
        stageTasks = forwardRepair.tasks as typeof stageTasks;
      }
      // 阶段分钟预算确定性夹（2026-10-25 承诺二次违约修复）：模型对 hints 的分钟锚
      // 遵从率低（实证 uqcit3l：hints 全对——总量 2h/阶段 0.7h/每任务 20 分钟/区间 9-30，
      // 模型仍排出 80+60+113=253 分钟 ≈ 承诺 2.1 倍）。提示词规则之外再加一道代码夹，
      // 在所有补课/置换之后、落库之前执行；只治注水方向，未超预算零变化。
      const stageBudgetMinutes = Number((stageHints as any)?.stageMinutesBudget);
      if (Number.isFinite(stageBudgetMinutes) && stageBudgetMinutes > 0) {
        const beforeMinutes = stageTasks.reduce((sum: number, t: any) => sum + (Number(t?.estimatedMinutes) || 0), 0);
        const clampedTasks = clampStageMinutesToBudget(stageTasks, stageBudgetMinutes, {
          minMinutes: Number((stageHints as any)?.subtaskMinutesRange?.[0]) || 5,
          maxMinutes: Number((stageHints as any)?.subtaskMinutesRange?.[1]) || 30,
        });
        const afterMinutes = clampedTasks.reduce((sum: number, t: any) => sum + (Number(t?.estimatedMinutes) || 0), 0);
        if (afterMinutes !== beforeMinutes || clampedTasks.length !== stageTasks.length) {
          logger.warn('[stage-budget-clamp] 阶段分钟超承诺预算，已确定性压缩', {
            pathId: learningPath.id,
            stageNumber: milestone.stageNumber,
            budgetMinutes: stageBudgetMinutes,
            beforeMinutes,
            afterMinutes,
            tasksBefore: stageTasks.length,
            tasksAfter: clampedTasks.length,
          });
        }
        stageTasks = clampedTasks;
      }
      // 引用覆盖守卫（2026-10-17）：有资料却零引用 = 本阶段任务没有长在资料上
      //（20 goal 复核实证：cpa/mbsr 末阶段）。缺口可见化之后**定向补课**（#119 优化项 1，2026-10-19）：
      // 在路径级闸（每路径最多 1 次调用）下再调一次 path-task-design，只收「带引用且 sectionId
      // 命中本阶段窗口」的新任务；阶段已满（真实跑批常态：任务数被裁到 subtasksPerStageRange
      // 上界）时改为**等量置换**至多 2 条无引用旧任务，阶段任务数不变；闸用完/补不来则维持
      // 原状（只告警，见下方）。
      // 纪律不变：**绝不自动补引用**——引用必须由模型给出并经 skill 侧逐字核对（withMaterialRefs），
      // 系统替模型绑一条不可核对的引用，比缺引用更糟（学习者点开原文会发现对不上）。
      let materialSupplement: ZeroRefSupplementAudit | null = null;
      if (stageMaterials) {
        let stageMaterialSummary = summarizeSectionRefPositions(
          stageTasks.flatMap((task: any) => (Array.isArray(task?.materialRefs) ? task.materialRefs : [])),
        );
        // kill switch：STAGE_MATERIAL_ZERO_REF_SUPPLEMENT=0 关闭补课（A/B 的 old 臂用）。
        // 只关「补课调用」，覆盖审计照常落库——否则 old 臂连缺口都看不见。
        if (stageMaterialSummary.count === 0 && process.env.STAGE_MATERIAL_ZERO_REF_SUPPLEMENT !== '0') {
          const outcome = await supplementZeroRefStage({
            stageNumber: milestone.stageNumber,
            materials: stageMaterials,
            stageTasks,
            designerInput: stageDesignerInput,
            hints: stageHints || (normalizedInput as any)?.planningHints || null,
            gate: zeroRefSupplementGate,
            // 与首轮同一条 skill 调用链（含逐字核对引用、白名单归一），补课只是多带一个 supplementRequest
            callDesigner: (input) => executeSkill(stageDesignerDefinition, input),
          });
          if (outcome.applied) {
            stageTasks = outcome.tasks;
            stageMaterialSummary = summarizeSectionRefPositions(
              stageTasks.flatMap((task: any) => (Array.isArray(task?.materialRefs) ? task.materialRefs : [])),
            );
          }
          materialSupplement = {
            attempted: outcome.attempted,
            applied: outcome.applied,
            reason: outcome.reason,
            mode: outcome.mode,
            needed: outcome.needed,
            incoming: outcome.incoming,
            accepted: outcome.accepted,
            replaced: outcome.replaced,
            rejected: outcome.rejected,
          };
          const supplementLogPayload = {
            runId,
            pathId,
            stageNumber: milestone.stageNumber,
            stageCount: allMilestones.length,
            ...materialSupplement,
            refsAfter: stageMaterialSummary.count,
          };
          if (materialSupplement.attempted && !materialSupplement.applied) {
            // 调了模型仍没拿到带引用的任务：缺口保留，如实告警（不硬塞）
            logger.warn('[stage-material-supplement] 零引用补课未补成（缺口保留）', supplementLogPayload);
          } else {
            logger.info('[stage-material-supplement] 零引用阶段定向补课', supplementLogPayload);
          }
        }
        // 里程碑级引用与任务级分开计数（见 stageMaterialAudit 字段注释）：只读，不参与补课决策。
        const milestoneRefsRaw = (milestone as any)?.materialRefs;
        const stageMilestoneSummary = summarizeSectionRefPositions(
          Array.isArray(milestoneRefsRaw) ? milestoneRefsRaw : [],
        );
        stageMaterialAudit.push({
          stageNumber: milestone.stageNumber,
          refs: stageMaterialSummary.count,
          minSection: stageMaterialSummary.minSection,
          maxSection: stageMaterialSummary.maxSection,
          milestoneRefs: stageMilestoneSummary.count,
          combinedRefs: stageMaterialSummary.count + stageMilestoneSummary.count,
          refScope: 'task',
          ...(materialSupplement ? { materialSupplement } : {}),
        });
        if (stageMaterialSummary.count === 0) {
          logger.warn('[stage-material-window] 本阶段有资料但零引用（任务未长在资料上）', {
            runId,
            pathId,
            stageNumber: milestone.stageNumber,
            stageCount: allMilestones.length,
            materials: stageMaterials.length,
            taskCount: stageTasks.length,
          });
        } else {
          logger.info('[stage-material-window] 本阶段资料引用位置', {
            runId,
            pathId,
            stageNumber: milestone.stageNumber,
            stageCount: allMilestones.length,
            refs: stageMaterialSummary.count,
            minSection: stageMaterialSummary.minSection,
            maxSection: stageMaterialSummary.maxSection,
          });
        }
      }
      // 校内锚覆盖观测（只 warn 不阻断）：阶段目标+课标题是否真的引用了教材册次/考试范围。
      // 评审实证：锚传进上下文却没落进任何阶段——这里把它变成可复盘的事实。
      if (pathSchoolAnchor) {
        const coverage = schoolAnchorCoverage(pathSchoolAnchor, [
          milestone.goal || milestone.title || '',
          ...stageTasks.map((t: any) => String(t?.title || '')),
        ]);
        if (!coverage.referenced) {
          logger.warn(`[school-anchor] stage${milestone.stageNumber} 阶段目标未引用锚要素：${coverage.missing.join('/')}`, {
            runId,
            milestoneId: milestone.id,
            textbook: pathSchoolAnchor.textbook,
          });
        }
      }
      stageDesignRawOutputs[`stage-${milestone.stageNumber}`] = {
        inputPayload: stageDesignerInput,
        rawModelOutput: stageResult?._debug?.rawModelOutput || null,
        extractedJson: stageResult?._debug?.extractedJson || null,
        normalizedOutput: {
          subtasks: stageTasks,
        },
        ...(supplementAudit ? { supplement: supplementAudit } : {}),
        // 零引用补课审计（#119 优化项 1）：原始产出里留档，复算时可对照 prompt_call_logs 复核
        ...(materialSupplement ? { materialSupplement } : {}),
      };
      stageDesignOutputs.push({
        milestoneId: milestone.id,
        stageNumber: milestone.stageNumber,
        subtasks: stageTasks,
      });
      // 幽灵通道修复：记录本阶段任务摘要，供下一阶段 previousMilestone.tasks 注入
      // 键用 milestone.id（渐进/追加下单阶段 run 的 stageIndex 恒 0，用索引会互相覆盖）。
      stageTaskSummaries.set(milestone.id, stageTasks.slice(0, 12).map((task: any) => ({
        title: String(task?.title || '').slice(0, 80),
        type: typeof task?.type === 'string' ? task.type : null,
        estimatedMinutes: Number.isFinite(Number(task?.estimatedMinutes)) ? Number(task.estimatedMinutes) : null,
      })));
      const stageFinishedAt = new Date();
      await prisma.path_generation_stage_items.update({
        where: { id: stageItemId },
        data: {
          status: 'succeeded',
          taskCount: stageTasks.length,
          heartbeatAt: stageFinishedAt,
          finishedAt: stageFinishedAt,
          errorCode: null,
          errorMessage: null
        }
      });
      inFlightStageItemIds.delete(stageItemId);
      ctxState.completedStageCount += 1;
      await heartbeatGenerationRun(
        pathId,
        runId,
        calculateStageProgress(ctxState.completedStageCount, learningPath.milestones.length)
      );
    };
  return processStageDesign;
}
