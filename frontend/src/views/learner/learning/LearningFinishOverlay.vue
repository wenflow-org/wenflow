<template>
  <!-- 完成浮层：2026-12-19 降噪重设计——先给结论与一个主操作；统计/契约并成一行次要事实，
       倒计时与「留在此页」收为页脚，避免同屏出现多段说明 + 三枚同权按钮。 -->
  <Transition name="finish-pop">
    <div v-if="completed" class="finish">
      <div class="finish__card">
        <span class="finish__ring">
          <svg viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>
        </span>
        <h2>{{ finishHeading }}</h2>
        <p v-if="finishAction === 'end_only'" class="finish__notcounted">
          本次不计入完成
        </p>
        <p class="finish__lede">{{ summaryText }}</p>
        <div v-if="hasFacts" class="finish__facts">
          <div v-if="durationStat" class="finish__stats">
            <span><b>{{ durationStat.value }}</b>{{ durationStat.label }}</span>
          </div>
          <!-- 证据派生四标签（C3，2026-12-21）：只读 learner_evidence(transfer:evidence) 投影，不是 lessonReport 换算；
               covered 只叫「覆盖」；未掌握/待复测按 blocked reason 如实显示；met 仍 advisory，不因本卡改门。
               无真值表（旧后端/加载失败/未命中）时保留原契约口径：covered 只能叫「已覆盖」，不得冒充「独立完成」。 -->
          <div v-if="hasTruthTable" class="finish__truth" data-testid="finish-truth-table">
            <p class="finish__truth-labels">
              <span>覆盖 {{ truthTotals.covered }}/{{ truthTotals.total }}</span>
              <span>· 独立 {{ truthTotals.independent }}/{{ truthTotals.total }}</span>
              <span>· 已学会 {{ truthTotals.learned }}/{{ truthTotals.total }}</span>
              <span>· 已掌握 {{ truthTotals.mastered }}/{{ truthTotals.total }}</span>
              <button type="button" class="finish__truth-refresh" @click="emit('refresh-evidence')">刷新证据</button>
            </p>
            <p v-if="truthBlockedSummary" class="finish__truth-blocked" role="note">
              待完成：{{ truthBlockedSummary }}
            </p>
            <details class="finish__evidence">
              <summary>证据卡（{{ truthKcs.length }} 个要点）</summary>
              <ul class="finish__evidence-list">
                <li v-for="kc in truthKcs" :key="kc.kcId" class="finish__evidence-kc">
                  <p class="finish__evidence-head">
                    <b>{{ kc.kcName || kc.kcId }}</b>
                    <span class="finish__evidence-tags">
                      <span :class="['finish__tag', kc.covered ? 'is-on' : '']">覆盖</span>
                      <span :class="['finish__tag', kc.independent ? 'is-on' : '']">独立</span>
                      <span :class="['finish__tag', kc.learned ? 'is-on' : '']">已学会</span>
                      <span :class="['finish__tag', kc.mastered ? 'is-on' : '']">已掌握</span>
                    </span>
                  </p>
                  <p v-if="kc.blockedReasons?.length" class="finish__evidence-blocked">
                    {{ kc.blockedReasons.map((r) => r.message).join('；') }}
                  </p>
                  <ul v-if="kc.evidence?.length" class="finish__evidence-rows">
                    <li v-for="ev in kc.evidence" :key="ev.evidenceId" :class="['finish__evidence-row', { 'is-uncounted': !ev.counted }]">
                      <q v-if="ev.quoteText" class="finish__evidence-quote">{{ ev.quoteText }}</q>
                      <span class="finish__evidence-meta">{{ cardMeta(ev) }}</span>
                    </li>
                  </ul>
                  <p v-else class="finish__evidence-empty">暂无该要点的迁移证据</p>
                </li>
              </ul>
            </details>
            <p v-if="truthNotice" class="finish__truth-note">{{ truthNotice }}</p>
          </div>
          <!-- 无真值表时保留原契约口径（覆盖只叫已覆盖；独立证据另列）。 -->
          <p v-else-if="lessonContract && contractCoreKcs.length" class="finish__contract">
            本课重点：已覆盖 {{ contractCoveredCount }}/{{ contractCoreKcs.length }}
            <template v-if="lessonReport"> · 独立证据：{{ independentProgressLabel }}</template>
            <template v-if="lessonReport?.overloadDowngraded"> · 已按负荷保护放宽完成要求</template>
            <template v-if="contractParkingLot.length"> · 课后待探索 {{ contractParkingLot.length }} 个问题</template>
          </p>
          <p v-if="hasTruthTable && lessonContract && contractCoreKcs.length && (lessonReport?.overloadDowngraded || contractParkingLot.length)" class="finish__contract">
            <template v-if="lessonReport?.overloadDowngraded">已按负荷保护放宽完成要求</template>
            <template v-if="lessonReport?.overloadDowngraded && contractParkingLot.length"> · </template>
            <template v-if="contractParkingLot.length">课后待探索 {{ contractParkingLot.length }} 个问题</template>
          </p>
        </div>
        <!-- 结课卡点名待自测的要点（仅强考核/备考模式展示） -->
        <p v-if="!isDialoguePhase && lessonPhase?.gapKcs?.length" class="finish__gaps">
          待自测：{{ lessonPhase.gapKcs.join('、') }}
        </p>
        <div class="finish__actions">
          <span v-if="evaluationUrl" class="btn-primary finish__primary" role="button" tabindex="0" @click="emit('go-evaluation')" @keydown.enter="emit('go-evaluation')" @keydown.space.prevent="emit('go-evaluation')">查看学习反馈</span>
          <span :class="evaluationUrl ? 'btn-ghost' : 'btn-primary'" role="button" tabindex="0" @click="emit('back')" @keydown.enter="emit('back')" @keydown.space.prevent="emit('back')">回到路径详情</span>
          <span v-if="!isReviewMode && !extensionMode" class="finish__link" role="button" tabindex="0" @click="emit('start-extension')" @keydown.enter="emit('start-extension')" @keydown.space.prevent="emit('start-extension')">延伸学习</span>
        </div>
        <!-- 手动结算成功后自动进入反馈；保留倒计时与「留在此页」，延伸学习等出口不被自动跳转吃掉。 -->
        <p v-if="evaluationRedirectLeft > 0" class="finish__auto" role="status">
          {{ evaluationRedirectLeft }} 秒后自动进入学习反馈
          <span class="finish__auto-sep" aria-hidden="true">·</span>
          <button type="button" class="finish__stay" @click="emit('cancel-redirect')">留在此页</button>
        </p>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type {
  EvidenceTruthTableEvidenceCard,
  EvidenceTruthTableKc,
  EvidenceTruthTableView,
  LessonContract,
  LessonPhaseSummary,
  LessonReport,
} from '@/api/aiTeaching';

const props = defineProps<{
  completed: boolean;
  finishHeading: string;
  finishAction: 'complete_task' | 'end_only' | 'complete_review' | null;
  wrapupText: string;
  finishStats: Array<{ label: string; value: string | number }>;
  lessonContract: LessonContract | null;
  contractCoreKcs: Array<{ id?: string; kcId?: string; name?: string }>;
  contractCoveredCount: number;
  lessonReport: LessonReport | null;
  /** C3：证据派生真值表（只读投影）。缺省/null 时回退原契约口径；不影响 met/收束。 */
  truthTable?: EvidenceTruthTableView | null;
  independentProgressLabel: string;
  contractParkingLot: Array<{ at?: string; topic?: string }>;
  isDialoguePhase: boolean;
  lessonPhase: LessonPhaseSummary | null;
  evaluationUrl: string;
  isReviewMode: boolean;
  extensionMode: boolean;
  evaluationRedirectLeft: number;
}>();

const emit = defineEmits<{
  (e: 'go-evaluation'): void;
  (e: 'start-extension'): void;
  (e: 'back'): void;
  (e: 'cancel-redirect'): void;
  (e: 'refresh-evidence'): void;
}>();

/* 上游 wrapup 降级时 topicSummary 会是一句故障说明（「本次学习记录生成遇到问题…」）；
   浮层不把它当正文展示，改用一句轻量兜底，详情留给学习反馈。 */
const summaryText = computed(() => {
  const raw = String(props.wrapupText || '').trim();
  if (!raw || /^本次学习记录生成遇到问题/.test(raw)) return '这次学习已经记录，详细总结可在学习反馈中查看。';
  return raw;
});
/* 浮层只保留「用时」这一个数字；掌握数/对话数等放学习反馈，避免一行三组数字互相抢。 */
const durationStat = computed(() => props.finishStats.find((s) => s.label === '分钟') || null);

/* ---------- C3：证据派生四标签 + 证据卡 ----------
   只展示后端只读投影的 learner_evidence(transfer:evidence) 结果（覆盖/独立/已学会/已掌握 + blocked reason）；
   不从这里反推 met、不把覆盖当独立、不把待审校/待复测显示成「没学会」。 */
const hasTruthTable = computed(() => Array.isArray(props.truthTable?.kcs) && props.truthTable!.kcs.length > 0);
const truthKcs = computed<EvidenceTruthTableKc[]>(() => (hasTruthTable.value ? props.truthTable!.kcs : []));
const truthTotals = computed(() => {
  const kcs = truthKcs.value;
  const totals = props.truthTable?.totals || {};
  const count = (key: 'covered' | 'independent' | 'learned' | 'mastered'): number => {
    const raw = totals[key];
    return typeof raw === 'number' ? raw : kcs.filter((kc) => kc[key] === true).length;
  };
  return {
    total: typeof totals.totalKcs === 'number' ? totals.totalKcs : kcs.length,
    covered: count('covered'),
    independent: count('independent'),
    learned: count('learned'),
    mastered: count('mastered'),
  };
});
const truthBlockedSummary = computed(() => {
  const top = Array.isArray(props.truthTable?.blockedReasons) ? props.truthTable!.blockedReasons! : [];
  if (top.length > 0) {
    return top
      .map((r) => `${r.message}${typeof r.count === 'number' && r.count > 1 ? ` ×${r.count}` : ''}`)
      .join('；');
  }
  const seen = new Map<string, { message: string; count: number }>();
  for (const kc of truthKcs.value) {
    for (const r of kc.blockedReasons || []) {
      const current = seen.get(r.code);
      if (current) current.count += 1;
      else seen.set(r.code, { message: r.message, count: 1 });
    }
  }
  return Array.from(seen.values())
    .map((r) => `${r.message}${r.count > 1 ? ` ×${r.count}` : ''}`)
    .join('；');
});
const truthNotice = computed(() => {
  const bits: string[] = [];
  const pending = Number(props.truthTable?.totals?.needsReviewRows || 0);
  const ignored = Number(props.truthTable?.totals?.ignoredRetentionProbeRows || 0);
  if (pending > 0) bits.push(`另有 ${pending} 条证据待审校/复核，未计入四标签`);
  if (ignored > 0) bits.push(`24–72h 保持探针 ${ignored} 条不计入掌握`);
  return bits.join('；');
});
const LEVEL_LABELS: Record<string, string> = { far: '未见情境 far', near: '同情境 near', restate: '复述 restate', none: '无 none' };
const INDEPENDENCE_LABELS: Record<string, string> = {
  spontaneous: '自发 spontaneous', open_invite: '邀答 open_invite', cued: '提示后 cued', none: '无 none', scaffolded: 'scaffolded', told: 'told',
};
const NOT_COUNTED_LABELS: Record<string, string> = {
  'evidence-needs-review': '待审校/复核',
  'truthcard-not-verified': 'truthCard 未验证',
  'truthcard-disputed': 'truthCard 有争议',
  'evidence-not-counted': '未计入',
  'wrong-concept-open': '含错误概念',
};
function cardMeta(ev: EvidenceTruthTableEvidenceCard): string {
  const bits: string[] = [];
  bits.push(ev.level ? (LEVEL_LABELS[ev.level] || ev.level) : 'level 未记录');
  bits.push(ev.independence ? (INDEPENDENCE_LABELS[ev.independence] || ev.independence) : 'independence 未记录');
  if (typeof ev.confidence === 'number') bits.push(`置信 ${ev.confidence}`);
  if (ev.counted) bits.push(ev.countedForIndependent ? '计入独立' : '计入覆盖');
  else {
    const reasons = (ev.notCountedReasons || []).map((r) => NOT_COUNTED_LABELS[r] || r);
    bits.push(reasons.length > 0 ? `未计入（${reasons.join('、')}）` : '未计入');
  }
  return bits.join(' · ');
}
const hasFacts = computed(() => !!durationStat.value || hasTruthTable.value || !!(props.lessonContract && props.contractCoreKcs.length));
</script>

<style scoped>
.finish__truth { margin-top: 10px; text-align: left; }
.finish__truth-labels { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; margin: 0; font-size: 13px; }
.finish__truth-refresh { margin-left: 4px; padding: 0 6px; border: 1px solid currentColor; border-radius: 999px; background: transparent; color: inherit; font-size: 12px; cursor: pointer; opacity: .75; }
.finish__truth-blocked { margin: 6px 0 0; font-size: 12px; line-height: 1.5; opacity: .85; }
.finish__evidence { margin-top: 8px; font-size: 12px; }
.finish__evidence summary { cursor: pointer; opacity: .85; }
.finish__evidence-list { margin: 6px 0 0; padding: 0; list-style: none; display: grid; gap: 8px; }
.finish__evidence-kc { padding: 8px 10px; border: 1px solid rgba(127, 127, 127, .22); border-radius: 8px; }
.finish__evidence-head { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 0; }
.finish__evidence-tags { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.finish__tag { padding: 0 6px; border-radius: 999px; border: 1px solid rgba(127, 127, 127, .3); opacity: .55; }
.finish__tag.is-on { opacity: 1; font-weight: 600; }
.finish__evidence-blocked { margin: 4px 0 0; opacity: .8; }
.finish__evidence-rows { margin: 6px 0 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.finish__evidence-row { display: grid; gap: 2px; padding-left: 8px; border-left: 2px solid rgba(127, 127, 127, .3); }
.finish__evidence-row.is-uncounted { opacity: .65; border-left-style: dashed; }
.finish__evidence-quote { display: block; font-style: normal; opacity: .9; word-break: break-word; }
.finish__evidence-meta { opacity: .72; font-size: 11px; }
.finish__evidence-empty { margin: 4px 0 0; opacity: .65; }
.finish__truth-note { margin: 6px 0 0; font-size: 11px; opacity: .7; }
</style>
