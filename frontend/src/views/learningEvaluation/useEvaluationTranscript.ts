/**
 * LearningEvaluationPage 当堂对话/小测回放/时长计算（拆分自页面 SFC，行为不变）。
 */
import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue';
import { aiTeachingAPI, type SessionDetail, type WrapupArtifact } from '@/api/aiTeaching';
import { countBoardUpdates } from './transcriptBoards';

export interface TranscriptCheckpoint {
  checkpointId?: string;
  title?: string;
  question?: string;
  type?: string;
  options?: Array<{ id: string; text: string }>;
  selectedOptionIds?: string[];
  /** 简答作答原文（历史行不带：服务端按隐私约定不落原文；此处由对话回放兜底取） */
  answerText?: string;
  passed?: boolean;
  submittedAt?: string;
}

export type TranscriptEntry =
  | { kind: 'message'; key: string; ts: number; stage?: string; message: SessionDetail['messages'][number] }
  | { kind: 'checkpoint'; key: string; ts: number; stage?: string; checkpoint: TranscriptCheckpoint };

export function useEvaluationTranscript(options: {
  sessionDetail: Ref<SessionDetail | null>;
  mainDialogueMessages: ComputedRef<SessionDetail['messages']>;
  wrapup: ComputedRef<WrapupArtifact>;
}) {
  const { sessionDetail, mainDialogueMessages, wrapup } = options;

  /* 小测回放条目（2026-11-04 走查）：题面/选项/学生选择/对错在 teachingState.checkpointHistory，
     服务端 getSessionDetail 已剥答案键（correctOptionIds 绝不下发）。按 submittedAt 编进对话
     时间线，旧课同样可回放。 */
  const transcriptCheckpoints = computed<TranscriptCheckpoint[]>(() => {
    const state = sessionDetail.value?.state as Record<string, unknown> | null | undefined;
    const history = Array.isArray(state?.checkpointHistory) ? state!.checkpointHistory : [];
    return (history as TranscriptCheckpoint[]).filter((c) => c && (c.question || c.title));
  });

  /** 同一道检查点可能重答多次：历史按时间追加，按 checkpointId 取最后一次。
      之前直接 filter(passed===false)，同题两次未通过会在「错题与巩固」里重复出现。 */
  const missedCheckpoints = computed<TranscriptCheckpoint[]>(() => {
    const latest = new Map<string, TranscriptCheckpoint>();
    for (const checkpoint of transcriptCheckpoints.value) {
      if (checkpoint.passed !== false) continue;
      const key = checkpoint.checkpointId?.trim()
        || `${checkpoint.question || checkpoint.title || ''}`;
      if (!key) continue;
      latest.set(key, checkpoint);
    }
    return [...latest.values()];
  });

  const probeDueMap = ref<Record<string, string>>({});
  async function loadRetentionProbeSchedule() {
    try {
      const probes = await aiTeachingAPI.getRetentionProbesDue();
      const map: Record<string, string> = {};
      for (const p of probes || []) {
        const key = String(p.label || p.conceptKey || '').trim();
        if (!key) continue;
        const dt = p.scheduledAt ? new Date(p.scheduledAt) : null;
        if (dt && !Number.isNaN(dt.getTime())) {
          map[key] = `预计 ${dt.getMonth() + 1}月${dt.getDate()}日 重练`;
        }
      }
      probeDueMap.value = map;
    } catch {
      // 复习计划读取失败不阻断反馈页主展示
    }
  }

  const reviewScheduleItems = computed(() => {
    const prog = wrapup.value?.progress;
    const names = Array.from(new Set([
      ...(Array.isArray(prog?.movedToReview) ? prog!.movedToReview : []),
      ...(Array.isArray(prog?.stillLearning) ? prog!.stillLearning : []),
    ])).filter((n) => typeof n === 'string' && n.trim());
    return names.map((label) => ({
      label,
      scheduleText: probeDueMap.value[label] || '已加入复习计划',
    }));
  });

  const toTs = (value: unknown): number => {
    const t = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isNaN(t) ? 0 : t;
  };

  /** 简答作答是否只能从对话推断（无 checkpointId 或无精确命中）：模板据此标注来源 */
  function answerIsInferred(cp: TranscriptCheckpoint): boolean {
    if (cp.answerText?.trim() || (cp.selectedOptionIds || []).length) return false;
    return answerWithSource(cp).inferred;
  }

  function formatChosenOptions(cp: TranscriptCheckpoint): string {
    const answerText = cp.answerText?.trim();
    if (answerText) return answerText;
    const chosen = cp.selectedOptionIds || [];
    if (chosen.length) {
      const opts = cp.options || [];
      return chosen
        .map((id) => opts.find((o) => o.id === id)?.text || id)
        .join('、');
    }
    // 简答题：服务端按隐私约定不落作答原文，但学员当时的原话就在课堂对话里
    //（提交时以「我的答案：…」落成 user 消息，并带该消息自己的 checkpointId）。
    // 优先按 id 精确配对；存量会话没有 id 才回退按时间邻近猜。
    return answerWithSource(cp).text || '已提交作答';
  }

  /**
   * 在课堂对话里回捞简答作答。
   *
   * 2026-12-08 外部走查 P0-2：此处原先是**纯按时间猜**——取「该检查点提交时间之前最近的一条
   * 学员消息」。重问（换表征后换了题面）之后这条猜法会捞到原题那次作答，于是报告里出现
   * 「学员没见过的题面 + 他对另一道题的回答」，比留占位更糟。
   * 现在先按消息上的 checkpointId 精确配对（写入侧 2026-12-08 起会带上），存量消息无 id 时
   * 才回退旧逻辑，且回退结果要标成推断来源，不得当作事实展示。
   */
  function answerWithSource(cp: TranscriptCheckpoint): { text: string; inferred: boolean } {
    const messages = sessionDetail.value?.messages || [];
    const cpId = String(cp.checkpointId || '').trim();
    if (cpId) {
      const exact = messages.filter(
        (m) => m.role === 'user' && String((m as { checkpointId?: string }).checkpointId || '').trim() === cpId
      );
      // 同题重答会有多条，取最后一条（与 checkpointHistory 取最后一次的口径一致）
      const last = exact[exact.length - 1];
      const text = String(last?.content || '').trim().replace(/^我的答案[:：]\s*/, '');
      if (text) return { text, inferred: false };
    }
    const guessed = guessAnswerFromTranscript(cp);
    return { text: guessed, inferred: !!guessed };
  }

  /** 存量兜底：没有 checkpointId 时按提交时间邻近后捞，结果一律视为推断 */
  function guessAnswerFromTranscript(cp: TranscriptCheckpoint): string {
    const messages = sessionDetail.value?.messages || [];
    const deadline = toTs(cp.submittedAt);
    const candidates = messages.filter((m) => m.role === 'user');
    if (!candidates.length) return '';
    const picked = (deadline
      ? [...candidates].reverse().find((m) => !toTs(m.timestamp) || toTs(m.timestamp) <= deadline)
      : candidates[candidates.length - 1]) || candidates[candidates.length - 1];
    const text = String(picked?.content || '').trim();
    if (!text) return '';
    // 去掉提交时加的内部模板前缀，只留学员自己的话。
    return text.replace(/^我的答案[:：]\s*/, '');
  }

  function jumpToTranscript() {
    transcriptExpanded.value = true;
    nextTick(() => {
      document.getElementById('sec-transcript')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /* 当堂对话默认**整块折叠**（2026-11-06 走查）：用户刚从课堂出来，进报告页是看总结的，
     不是把聊天记录再读一遍。此前默认铺开最近两条（长讲解一条就几百字），底部这个模块
     仍然占掉小半屏且没有"可以收起来"的预期。现在只有标题行 + 一颗展开按钮。
     导出图片/打印前会临时全展开，避免导出的报告缺内容。 */
  const transcriptExpanded = ref(false);
  const transcriptEntries = computed<TranscriptEntry[]>(() => {
    // 白板快照去重（2026-11-04 用户反馈「看图都是一张图」）：直播时每回合内联当前板快照
    // 是对的（学生始终看得到板），但回放时同版快照逐条重画——本例 6 条图只有 2 个版本，
    // 每版重复 3 次。回放语义改为「板变了才画新版」：按 boardRevision（缺省退回 spec 内容）
    // 与 mermaid code 去重，重复快照不再渲染，正文照常回放。
    const seenBoardSigs = new Set<string>();
    const boardSig = (figure: { boardRevision?: number; spec?: unknown }): string => (
      figure.boardRevision != null ? `r${figure.boardRevision}` : JSON.stringify(figure.spec ?? null)
    );
    /* 小测回放锚点（2026-11-08 外评 #1）：checkpointHistory 只带 submittedAt（结算时刻），
       直接按它全局排序，小测卡会排到学生作答气泡与 AI 点评之后——「先批改完、最后才出题卡」
       的因果倒置。回放改为按题面文本把小测卡锚回提问的那条 assistant 消息正下方（出题正文 →
       学生作答 → 判定卡的自然顺序）；题面对不上的旧数据退回 submittedAt 排序。 */
    const normForAnchor = (text: unknown): string => String(text ?? '').replace(/[\s*#>`「」『』]/g, '');
    const anchoredByMessage = new Map<number, TranscriptCheckpoint[]>();
    const unanchoredCheckpoints: TranscriptCheckpoint[] = [];
    let anchorCursor = 0;
    for (const checkpoint of transcriptCheckpoints.value) {
      const q = normForAnchor(checkpoint.question || checkpoint.title);
      let matchedAt = -1;
      if (q) {
        const messages = mainDialogueMessages.value;
        for (let i = anchorCursor; i < messages.length; i += 1) {
          const candidate = messages[i];
          if (candidate.role === 'assistant' && normForAnchor(candidate.content).includes(q)) {
            matchedAt = i;
            break;
          }
        }
      }
      if (matchedAt >= 0) {
        anchorCursor = matchedAt + 1;
        const bucket = anchoredByMessage.get(matchedAt) || [];
        bucket.push(checkpoint);
        anchoredByMessage.set(matchedAt, bucket);
      } else {
        unanchoredCheckpoints.push(checkpoint);
      }
    }
    const entries: TranscriptEntry[] = [];
    mainDialogueMessages.value.forEach((message, index) => {
      // 无条件过滤：filter 天然放行首次出现的快照（同时登记签名），其后同版快照被剔
      const freshFigures = (message.figures || []).filter((f) => {
        const sig = 'b' + boardSig(f);
        if (seenBoardSigs.has(sig)) return false;
        seenBoardSigs.add(sig);
        return true;
      });
      const freshDiagrams = (message.diagrams || []).filter((d) => {
        const sig = 'm' + d.code;
        if (seenBoardSigs.has(sig)) return false;
        seenBoardSigs.add(sig);
        return true;
      });
      const dropped = freshFigures.length !== (message.figures || []).length
        || freshDiagrams.length !== (message.diagrams || []).length;
      const view = dropped ? { ...message, figures: freshFigures, diagrams: freshDiagrams } : message;
      entries.push({
        kind: 'message' as const,
        key: `m-${index}-${message.timestamp || ''}`,
        ts: toTs(message.timestamp),
        message: view,
      });
      for (const checkpoint of anchoredByMessage.get(index) || []) {
        entries.push({
          kind: 'checkpoint' as const,
          key: `cp-${index}-${checkpoint.checkpointId || checkpoint.submittedAt || ''}`,
          ts: toTs(checkpoint.submittedAt),
          checkpoint,
        });
      }
    });
    // 锚不上的旧课数据：按 submittedAt 稳定插回时间线（同刻消息在前，与旧排序口径一致）。
    // 不能整体重排——锚定卡的真实位置（紧跟题面）优先于它的结算时间戳。
    const fallbackEntries: TranscriptEntry[] = unanchoredCheckpoints.map((checkpoint, index) => ({
      kind: 'checkpoint' as const,
      key: `cp-fb-${index}-${checkpoint.checkpointId || checkpoint.submittedAt || ''}`,
      ts: toTs(checkpoint.submittedAt),
      checkpoint,
    }));
    fallbackEntries.sort((a, b) => a.ts - b.ts);
    const merged: TranscriptEntry[] = [];
    let fallbackCursor = 0;
    for (const entry of entries) {
      while (fallbackCursor < fallbackEntries.length && fallbackEntries[fallbackCursor].ts < entry.ts) {
        merged.push(fallbackEntries[fallbackCursor]);
        fallbackCursor += 1;
      }
      merged.push(entry);
    }
    merged.push(...fallbackEntries.slice(fallbackCursor));

    /* 课堂回看的阶段锚点（2026-11-24）：回放此前只有一条条消息，读起来像聊天记录导出；
       这里给「开场 / 白板出现 / 检查点 / 收束」四个真实节点加分隔，和课堂页的节奏对齐。
       只标第一次出现的位置，不按每条消息重复；没有对应节点时自然不出现。 */
    const stageAt = new Map<number, string>();
    if (merged.length) stageAt.set(0, '开场');
    const firstVisual = merged.findIndex((entry) => entry.kind === 'message'
      && ((entry.message.figures?.length || 0) > 0 || (entry.message.diagrams?.length || 0) > 0));
    if (firstVisual > 0) stageAt.set(firstVisual, '白板出现');
    const firstCheckpoint = merged.findIndex((entry) => entry.kind === 'checkpoint');
    if (firstCheckpoint > 0) stageAt.set(firstCheckpoint, '课堂检查点');
    const lastIndex = merged.length - 1;
    if (lastIndex > 0 && merged[lastIndex].kind === 'message') stageAt.set(lastIndex, '完成');

    return merged.map((entry, index) => (
      stageAt.has(index) ? { ...entry, stage: stageAt.get(index) } : entry
    ));
  });
  /* 计数同源（2026-11-06 修 bug）：卡头此前报 mainDialogueMessages.length（只有 user/assistant
     消息），而展开按钮报 transcriptEntries.length - 2（消息 + 小测回放卡），于是出现过
     「47 条消息 / 展开更早的 54 条」这种总数小于分项的自相矛盾。现在两边都读 transcriptEntries，
     卡头也就是这一条时间线的总条数。 */
  const transcriptTotalCount = computed(() => transcriptEntries.value.length);
  /** 回看卡头的两个真实读数：白板更新 = 回看里出现的不同白板版本数（transcriptBoards.countBoardUpdates；
      按 boardRevision 去重，缺省按 spec 内容）。
      2026-12-24 走查：旧实现数「有任一未作废 figure 或 diagram 的消息」——把普通教学配图（matrix 等非白板图）
      也数成白板更新，且与转录里逐条挂的「白板更新」标签两套口径（3-2 卡头 2 次 / 展开 8 个标签）。
      小测按时间线里的回放卡计。不用消息总数去凑。 */
  const transcriptBoardCount = computed(() => countBoardUpdates(
    transcriptEntries.value.flatMap((entry) => (entry.kind === 'message' ? (entry.message.figures || []) : [])),
  ));
  const transcriptCheckpointCount = computed(() => transcriptEntries.value.filter((entry) => entry.kind === 'checkpoint').length);
  /** 本节终版知识白板：倒序取最后一次更新的板书/视觉画布，置顶到课后总结卡里帮助 1 秒回忆整课结构 */
  const finalBoardFigure = computed(() => {
    const entries = transcriptEntries.value;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 迁移自既有 SFC：动态后端/错误载荷逐字段判空，保持原行为
    let fallback: any = null;
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      if (entry.kind !== 'message') continue;
      const figs = entry.message.figures || [];
      for (let j = figs.length - 1; j >= 0; j -= 1) {
        const f = figs[j];
        if (!f) continue;
        if (f.kind === 'visual-canvas' || f.board) return f;
        if (!fallback) fallback = f;
      }
    }
    return fallback;
  });
  const visibleTranscriptEntries = computed(() => (
    transcriptExpanded.value ? transcriptEntries.value : []
  ));
  // 折叠触发器只说动作（2026-11-28 文案查重）：卡头统计 Pill 已有「N 条对话 / 小测 N 道」，
  // 按钮再写「展开 19 条对话」就把同一个数字说两遍。数量归 Pill，按钮只讲展开/收起。
  const transcriptToggleLabel = computed(() => (
    transcriptExpanded.value ? '收起对话' : '展开对话'
  ));
  /** 导出前展开全部对话（返回是否临时展开，便于导出后恢复用户原本的折叠状态） */
  const expandTranscriptForExport = async () => {
    if (!transcriptTotalCount.value || transcriptExpanded.value) return false;
    transcriptExpanded.value = true;
    await nextTick();
    return true;
  };

  /* 会话活跃时长（分钟）：wrapup 缺省时用消息时间戳估算，间隔 > 30 分钟视为暂停 */
  const activeDurationMinutes = computed(() => {
    const minutes = sessionDetail.value?.wrapup?.duration ?? sessionDetail.value?.duration;
    if (typeof minutes === 'number' && minutes > 0) return minutes;
    const times = mainDialogueMessages.value
      .map((m) => (m.timestamp ? new Date(m.timestamp).getTime() : NaN))
      .filter((t) => Number.isFinite(t))
      .sort((a, b) => a - b);
    if (times.length < 2) return 0;
    let active = 0;
    for (let i = 1; i < times.length; i++) {
      active += Math.min((times[i] - times[i - 1]) / 60000, 30);
    }
    return Math.max(0, Math.round(active));
  });

  const durationSeconds = computed(() => Math.max(0, Math.round(activeDurationMinutes.value * 60)));

  const getMessageRoleLabel = (role: string) => (role === 'assistant' ? 'AI 导师' : '你');

  const formatMessageTime = (value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return {
    transcriptCheckpoints, missedCheckpoints, loadRetentionProbeSchedule, reviewScheduleItems,
    answerIsInferred, formatChosenOptions, answerWithSource, guessAnswerFromTranscript, jumpToTranscript,
    transcriptExpanded, transcriptEntries, transcriptTotalCount, transcriptBoardCount,
    transcriptCheckpointCount, finalBoardFigure, visibleTranscriptEntries, transcriptToggleLabel,
    expandTranscriptForExport, activeDurationMinutes, durationSeconds,
    getMessageRoleLabel, formatMessageTime,
  };
}
