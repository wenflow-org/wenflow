/**
 * LearningEvaluationPage 动作/导出/导航（拆分自页面 SFC，行为不变）。
 */
import { nextTick, ref, type ComputedRef, type Ref } from 'vue';
import type { RouteLocationNormalizedLoaded, Router } from 'vue-router';
import { askConfirm } from '@/views/admin/useConfirm';
import { aiTeachingAPI, type SessionDetail } from '@/api/aiTeaching';
import { toast } from '@/utils/toast';
import api from '@/utils/api';
import { unwrap } from '@/views/learner/unwrap';
import { isClosureGateCode, resolveClosureGateCopy, resolveClosureGateMessage } from '@/views/learner/closureGate';
import { replanModeForRecommendation } from '@/utils/replanSignal';

export function useEvaluationActions(options: {
  route: RouteLocationNormalizedLoaded;
  router: Router;
  taskId: ComputedRef<string>;
  sessionId: ComputedRef<string>;
  learningPathDetailBasePath: ComputedRef<string>;
  learningPathsPath: ComputedRef<string>;
  learnBasePath: ComputedRef<string>;
  sessionDetail: Ref<SessionDetail | null>;
  reportRef: Ref<HTMLElement | null>;
  exportingImage: Ref<boolean>;
  completeTaskBusy: Ref<boolean>;
  settleBlocked: Ref<{ code: string; title: string; message: string } | null>;
  subjectiveDifficulty: Ref<number | undefined>;
  durationSeconds: ComputedRef<number>;
  transcriptExpanded: Ref<boolean>;
  expandTranscriptForExport: () => Promise<boolean>;
}) {
  const {
    route, router, taskId, sessionId, learningPathDetailBasePath,
    learningPathsPath, learnBasePath, sessionDetail, reportRef,
    exportingImage, completeTaskBusy, settleBlocked, subjectiveDifficulty,
    durationSeconds, transcriptExpanded, expandTranscriptForExport,
  } = options;

  const goBackToPath = (forceRefresh?: boolean) => {
    const pathId = (route.query.pathId as string) || '';
    if (pathId) {
      const query: Record<string, string> = {};
      if (forceRefresh) query.t = String(Date.now());
      router.push({ path: `${learningPathDetailBasePath.value}/${pathId}`, query });
      return;
    }
    /* 无 pathId（历史页等入口进来）：优先回到 SPA 来路，别把用户甩到路径列表（2026-09-23） */
    if (!forceRefresh) {
      const back = router.options.history.state.back;
      if (typeof back === 'string' && back.startsWith('/')) {
        router.back();
        return;
      }
    }
    router.push(learningPathsPath.value);
  };

  /** 结算门禁恢复：回到课堂继续最后一次作答（路径 id 有则带上，返回时仍能回到路径详情） */
  const goAnswerLastQuestion = () => {
    const pathId = (route.query.pathId as string) || '';
    router.push({
      path: `${learnBasePath.value}/${taskId.value}`,
      query: pathId ? { pathId } : undefined
    });
  };

  const handleAction = async (action: 'end' | 'continue-task' | 'complete-task' | 'end-only') => {
    if (action === 'end-only') {
      /* 与课堂页同一颗持久出口：结束学习不计入完成（服务端 end_only）。
         服务端对 end_only 豁免全部收束判据，因此它就是「所有门禁都可用」的那条路。 */
      if (completeTaskBusy.value) return;
      completeTaskBusy.value = true;
      settleBlocked.value = null;
      try {
        const result = await aiTeachingAPI.finalizeSessionReliably(sessionId.value, {
          action: 'end_only',
          revision: sessionDetail.value?.revision || 0,
          reason: 'manual-end'
        });
        if (sessionDetail.value) sessionDetail.value.revision = result.revision;
        toast.success('本次学习已结束，本次不计入任务完成进度');
        goBackToPath(true);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
      } catch (err: any) {
        const recoveredRevision = err?.finalization?.revision;
        if (sessionDetail.value && Number.isInteger(recoveredRevision)) {
          sessionDetail.value.revision = recoveredRevision;
        }
        toast.error(err?.response?.data?.error?.message || err?.message || '结束学习失败');
      } finally {
        completeTaskBusy.value = false;
      }
      return;
    }
    if (action === 'continue-task') {
      /* P27（2026-11-01 走查实锤）：任务已结算时直进课堂，boot() 会拿到 mode:'completed'
         并原路 replace 回本页（后端拒绝为已完成任务开新课的守卫），一来一回表现为
         「点了没反应」。先探任务态：已完成 → 带 ?mode=extension 进延伸课（课堂页既有通道，
         #124——基于本课加练，不结算任务）；未完成/探测失败 → 维持原语义回课堂继续本任务。 */
      try {
        const task = unwrap<{ status?: string } | null>(await api.get(`/learning/tasks/${taskId.value}`));
        if (task?.status === 'completed') {
          const pathId = route.query.pathId as string | undefined;
          router.push({
            path: `${learnBasePath.value}/${taskId.value}`,
            query: { mode: 'extension', ...(pathId ? { pathId } : {}) },
          });
          return;
        }
      } catch { /* 探测失败按未完成处理：常规课堂入口本来就能进 */ }
      router.push(`${learnBasePath.value}/${taskId.value}`);
      return;
    }

    if (action === 'complete-task') {
      if (completeTaskBusy.value) return;
      completeTaskBusy.value = true;
      settleBlocked.value = null;
      try {
        const result = await aiTeachingAPI.finalizeSessionReliably(sessionId.value, {
          action: 'complete_task',
          revision: sessionDetail.value?.revision || 0,
          // 仅作历史兼容/幂等请求身份：服务端以 computeEffectiveDurationMinutes 的有效时长
          // 作为台账/指标/报告的唯一口径（见 SessionFinalizationService.resolveEffectiveDurationMinutes）。
          actualMinutes: Math.ceil(durationSeconds.value / 60),
          subjectiveDifficulty: subjectiveDifficulty.value
        });
        if (sessionDetail.value) sessionDetail.value.revision = result.revision;
        toast.success('已将本任务标记为完成');
        goBackToPath(true);
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
      } catch (err: any) {
        const recoveredRevision = err?.finalization?.revision;
        if (sessionDetail.value && Number.isInteger(recoveredRevision)) {
          sessionDetail.value.revision = recoveredRevision;
        }
        const errorBody = err?.response?.data?.error;
        const code = String(err?.code || errorBody?.code || err?.finalization?.lastErrorCode || '');
        const message = String(errorBody?.message || err?.message || '');
        // 与课堂页同一组门禁、同一份文案与下一步入口（末问 / 小测 / 末次检查 / 课堂契约）。
        if (isClosureGateCode(code)) {
          settleBlocked.value = {
            code,
            title: resolveClosureGateCopy(code).title,
            message: resolveClosureGateMessage(code, message)
          };
        } else {
          toast.error(message || '标记任务完成失败');
        }
      } finally {
        completeTaskBusy.value = false;
      }
      return;
    }

    settleBlocked.value = null;
    goBackToPath();
  };

  const handleAdvisoryAction = async (action: string) => {
    const detail = sessionDetail.value;
    const advisory = detail?.advisory;
    if (!detail || !advisory?.shouldSuggest) return;

    // 轻埋点：保留/稍后/预览/已采用此前零服务端记录（审计无法区分「没处置」与「点了保留」）。
    // 失败不影响提示与主流程，静默降级。
    const reportAdvisoryResponse = (a: 'keep' | 'later' | 'preview' | 'adopt') => {
      const sid = sessionId.value;
      if (!sid) return;
      void aiTeachingAPI.recordAdvisoryResponse(sid, a).catch(() => { /* 埋点失败静默 */ });
    };

    if (action === 'keep') {
      toast.success('已保留当前学习计划');
      // 本地同步已决策态：按钮区立即换成已保持提示，不用等重进页面拉 learnerResponse
      if (detail.advisory) {
        detail.advisory.learnerResponse = { action: 'keep', at: new Date().toISOString() };
      }
      reportAdvisoryResponse('keep');
      return;
    }
    if (action === 'later') {
      toast.info('已保留建议，你可以稍后再决定');
      reportAdvisoryResponse('later');
      return;
    }
    if (action === 'preview') {
      reportAdvisoryResponse('preview');
      await askConfirm({
        title: advisory.ui.title || '调整建议',
        // 2026-11-04 与 CompletionCard 同口径剥离已存库安抚句：模板已不再生成，弹窗不得再复现「不会覆盖/影响已完成内容」
        message: (advisory.ui.body || '')
          .replace(/该调整只会调整后续阶段的课程安排，(?:不会覆盖|不影响)你已完成的内容。/g, '')
          .trim() || advisory.rationale,
        confirmText: '知道了',
        danger: false,
      });
      return;
    }

    const resolvedAction = action === 'confirm' ? advisory.recommendation : action;
    if (!['reinforce', 'slow_down', 'resequence', 'accelerate'].includes(resolvedAction)) {
      toast.warning('当前建议不需要调整学习路径');
      return;
    }

    const learningPathId = route.query.pathId as string;
    if (!learningPathId) {
      toast.warning('当前会话缺少学习路径信息，暂无法调整下一阶段');
      return;
    }

    const ok = await askConfirm({
      title: '调整当前路径',
      message: '将调整当前路径的后续阶段，已完成任务不受影响。',
      confirmText: '调整路径',
      danger: false,
    });
    if (!ok) return;

    try {
      const reasonMap: Record<string, string> = {
        reinforce: '根据课后建议，为下一阶段补强关键薄弱点',
        resequence: '根据课后建议，调整下一阶段顺序以降低理解风险',
        accelerate: '根据课后建议，压缩下一阶段以加快推进',
        slow_down: '根据课后建议，放慢下一阶段节奏'
      };
      const res = await api.post(`/learning/paths/${learningPathId}/replan`, {
        triggerSource: 'ai-teaching',
        mode: replanModeForRecommendation(resolvedAction),
        reason: reasonMap[resolvedAction],
        // 用户已在本弹窗二次确认：跳过 awaiting-confirmation，直接执行重设计
        requireConfirmation: false,
        evidence: {
          advisoryAction: resolvedAction,
          advisory,
          wrapup: detail.wrapup,
          taskId: taskId.value,
          taskTitle: detail.topic
        }
      });
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
      const replanRes = (res as any)?.data || res;
      if (replanRes?.status === 'awaiting-confirmation' || replanRes?.enabled === false) {
        toast.warning('调整方案已生成，需在路径页确认后生效');
      } else {
        // P1-7：真执行也是漏斗的一档，此前只记保留/稍后/预览，执行永远显示为 0。
        reportAdvisoryResponse('adopt');
        toast.success('已调整当前路径的后续阶段');
      }
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
    } catch (err: any) {
      toast.error(err?.message || '调整下一阶段失败');
    }
  };

  const formatTime = (seconds: number) => {
    const totalMins = Math.round(seconds / 60);
    if (totalMins < 1) return '不足 1 分钟';
    if (totalMins < 60) return `${totalMins} 分钟`;
    const hours = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    return mins ? `${hours} 小时 ${mins} 分` : `${hours} 小时`;
  };

  const getExportFilename = () => {
    const topic = sessionDetail.value?.topic || '学习评估';
    const date = new Date().toISOString().slice(0, 10);
    // 过滤文件名非法字符，避免下载失败
    const safeTopic = topic.replace(/[\\/:*?"<>|]/g, '_');
    return `${safeTopic}-${date}`;
  };

  /** 仅图片导出瞬间为 true：长报告折叠课堂回看后，导出的摘要图里带一条说明。 */
  const exportTranscriptOmitted = ref(false);
  /* 单张 PNG 的保守安全上限：Chromium 单边约 32767px、总面积约 268M；
     这里留一半余量，也避开移动 WebKit 的 16M 像素上限。页面在 1920 视口
     实测 2735px 高 → ×2 = 5470px，正常摘要远低于上限。 */
  const EXPORT_IMAGE_SCALE = 2;
  const MAX_EXPORT_CANVAS_SIDE = 16000;
  const MAX_EXPORT_CANVAS_AREA = 64_000_000;

  /** 展开全文后按 2× 截图会超过浏览器单张 canvas 上限？无布局的测试环境（0）按不超限处理。 */
  const exportCanvasWouldOverflow = (el: HTMLElement) => {
    const width = el.scrollWidth;
    const height = el.scrollHeight;
    if (width <= 0 || height <= 0) return false;
    const canvasWidth = Math.ceil(width * EXPORT_IMAGE_SCALE);
    const canvasHeight = Math.ceil(height * EXPORT_IMAGE_SCALE);
    return canvasWidth > MAX_EXPORT_CANVAS_SIDE
      || canvasHeight > MAX_EXPORT_CANVAS_SIDE
      || canvasWidth * canvasHeight > MAX_EXPORT_CANVAS_AREA;
  };

  const exportImage = async () => {
    if (!reportRef.value || exportingImage.value) return;
    exportingImage.value = true;
    const transcriptWasExpanded = transcriptExpanded.value;
    const expandedForExport = await expandTranscriptForExport();
    let collapsedForCanvasLimit = false;
    /* html2canvas-pro 不识别 CSS zoom：报告在 .v2-page 内（≥1600 视口 zoom 1.08–1.3），
       它会拿视觉 rect 当布局坐标，导出图按 1/zoom 缩小、右侧留白或被裁。导出期间把
       页面 zoom 摘掉（还原后无痕），截完再恢复。 */
    const zoomHost = reportRef.value.closest('.v2-page') as HTMLElement | null;
    try {
      await nextTick();
      /* 2026-12-16 按钮级走查 P2：完整展开长课回看后（实测 66,385px 高），2× 画布达
         3150×131,638，超过浏览器上限，toDataURL 返回 data:,（下载 0 字节却提示成功）。
         超限时图片版退回摘要：临时折叠课堂回看并明确告知，仍保留摘要/掌握度/反馈等报告主体；
         完整对话继续走打印/PDF（支持分页，不受单张画布限制）。 */
      if (exportCanvasWouldOverflow(reportRef.value)) {
        if (transcriptExpanded.value) {
          transcriptExpanded.value = false;
          collapsedForCanvasLimit = true;
          await nextTick();
        }
        exportTranscriptOmitted.value = true;
        await nextTick();
      }
      if (zoomHost) {
        zoomHost.style.setProperty('zoom', '1');
        await nextTick();
      }
      const { default: html2canvas } = await import('html2canvas-pro');
      const canvas = await html2canvas(reportRef.value, {
        scale: EXPORT_IMAGE_SCALE,
        useCORS: true,
        // 取当前主题画布色（暗色下导出也跟随暗色）；--canvas 全局必有值，去掉了旧 hex 死兜底
        backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim(),
        logging: false,
      });
      const dataUrl = canvas.toDataURL('image/png');
      /* 空 canvas 的 toDataURL 是 data:,；绝不能继续触发下载并提示成功。 */
      if (!dataUrl || !dataUrl.startsWith('data:image/png')) {
        throw new Error('图片生成失败，请改用「打印或另存为 PDF」');
      }
      const link = document.createElement('a');
      link.download = `${getExportFilename()}.png`;
      link.href = dataUrl;
      link.click();
      toast.success(exportTranscriptOmitted.value ? '报告较长，已导出摘要图片；完整回看请用「打印或另存为 PDF」' : '图片已导出');
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
    } catch (err: any) {
      toast.error(err?.message || '导出图片失败');
    } finally {
      exportTranscriptOmitted.value = false;
      if (collapsedForCanvasLimit && transcriptWasExpanded) transcriptExpanded.value = true;
      else if (expandedForExport) transcriptExpanded.value = false;
      if (zoomHost) zoomHost.style.removeProperty('zoom');
      exportingImage.value = false;
    }
  };

  const exportPdf = async () => {
    const collapsedForExport = await expandTranscriptForExport();
    window.print();
    if (collapsedForExport) transcriptExpanded.value = false;
  };

  /* ── 头部 ⋮ 子菜单（ImmersiveMenu 接管开合/点外关闭/Esc） ── */

  function pickHeadMenu(kind: 'image' | 'pdf' | 'back' | 'continue' | 'complete') {
    if (kind === 'image') void exportImage();
    else if (kind === 'pdf') void exportPdf();
    else if (kind === 'continue') void handleAction('continue-task');
    else if (kind === 'complete') void handleAction('complete-task');
    else goBackToPath();
  }

  return {
    exportTranscriptOmitted, goBackToPath, goAnswerLastQuestion, handleAction, handleAdvisoryAction,
    formatTime, getExportFilename, exportImage, exportPdf, pickHeadMenu,
  };
}
