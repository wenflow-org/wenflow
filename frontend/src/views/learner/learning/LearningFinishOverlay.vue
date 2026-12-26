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
          <!-- 掌握数（2026-12-22 R19）：与课内要点条、学习反馈页同源（displayMasteredCount / knowledgePoints.length）。
               不再读证据真值表的 mastered：那是「≥24h 后再次独立答对」的长期确认口径，truthCard 默认 draft 时恒为 0，
               正是完成弹窗 0/2 与课内/反馈页 2/2 打架的来源。 -->
          <!-- 2026-12-24 真人走查：本节知识看板会出现「本课重点以外」的补充要点（老师课上现场展开的
               子概念，契约冻结时并不在里面）。此时 2/3 与下一行「本课重点 2/2 已覆盖」同时出现，
               读起来像「完成了却还差一个」。标明这 1 个是补充要点，两个数字就都说得通。 -->
          <p v-if="masteryTotal > 0" class="finish__mastery" data-testid="finish-mastery">
            <span>已掌握要点 <b>{{ masteryMastered }}/{{ masteryTotal }}</b><template v-if="supplementCount">（含 {{ supplementCount }} 个课堂补充要点）</template></span>
          </p>
          <!-- 作答记录（可选）：只有真值表里确实有可计入的作答时才展示；内部审校态/字段名一律不下发到学员文案。
               无真值表、或没有可计入作答（如 truthCard 仍为 draft）时回退课堂契约口径（已覆盖 + 独立证据）。 -->
          <div v-if="showEvidenceSummary" class="finish__truth" data-testid="finish-truth-table">
            <p class="finish__truth-labels">
              <span>已练到 {{ truthTotals.covered }}/{{ truthTotals.total }}</span>
              <span>· 独立答对 {{ truthTotals.independent }}/{{ truthTotals.total }}</span>
              <span v-if="truthTotals.mastered > 0">· 已巩固 {{ truthTotals.mastered }}/{{ truthTotals.total }}</span>
              <button type="button" class="finish__truth-refresh" @click="emit('refresh-evidence')">刷新记录</button>
            </p>
            <p v-if="truthHint" class="finish__truth-hint" role="note">{{ truthHint }}</p>
            <details class="finish__evidence">
              <summary>作答记录（{{ truthKcs.length }} 个要点）</summary>
              <ul class="finish__evidence-list">
                <li v-for="kc in truthKcs" :key="kc.kcId" class="finish__evidence-kc">
                  <p class="finish__evidence-head">
                    <b>{{ kc.kcName || kc.kcId }}</b>
                    <span class="finish__evidence-tags">
                      <span :class="['finish__tag', kc.covered ? 'is-on' : '']">已练到</span>
                      <span :class="['finish__tag', kc.independent ? 'is-on' : '']">独立答对</span>
                      <span :class="['finish__tag', kc.mastered ? 'is-on' : '']">已巩固</span>
                    </span>
                  </p>
                  <p v-if="kcHint(kc)" class="finish__evidence-blocked">{{ kcHint(kc) }}</p>
                  <ul v-if="kc.evidence?.length" class="finish__evidence-rows">
                    <li v-for="ev in kc.evidence" :key="ev.evidenceId" :class="['finish__evidence-row', { 'is-uncounted': !ev.counted }]">
                      <q v-if="ev.quoteText" class="finish__evidence-quote">{{ ev.quoteText }}</q>
                      <span class="finish__evidence-meta">{{ cardMeta(ev) }}</span>
                    </li>
                  </ul>
                  <p v-else class="finish__evidence-empty">暂无该要点的作答记录</p>
                </li>
              </ul>
            </details>
            <p v-if="truthNotice" class="finish__truth-note">{{ truthNotice }}</p>
          </div>
          <!-- 没有可计入作答时保留原契约口径（覆盖只叫已覆盖；独立证据另列）。 -->
          <p v-if="!showEvidenceSummary && lessonContract && contractCoreKcs.length" class="finish__contract">
            本课重点：已覆盖 {{ contractCoveredCount }}/{{ contractCoreKcs.length }}
            <template v-if="lessonReport"> · 独立证据：{{ independentProgressLabel }}</template>
            <template v-if="lessonReport?.overloadDowngraded"> · 已按负荷保护放宽完成要求</template>
            <template v-if="contractParkingLot.length"> · 课后待探索 {{ contractParkingLot.length }} 个问题</template>
          </p>
          <p v-if="showEvidenceSummary && lessonContract && contractCoreKcs.length && (lessonReport?.overloadDowngraded || contractParkingLot.length)" class="finish__contract">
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
  /** C3：证据派生真值表（只读投影，仅用于「作答记录」参考）。缺省/null 时回退原契约口径；不影响 met/收束。 */
  truthTable?: EvidenceTruthTableView | null;
  /** 与课内要点条 / 学习反馈页同源的掌握数（displayMasteredCount 与 knowledgePoints.length）。 */
  masteredCount?: number;
  totalCount?: number;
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
/* 浮层只保留「用时」这一个数字；掌握数另起一行与课内/反馈页对齐，对话数等放学习反馈，避免一行多组数字互相抢。 */
const durationStat = computed(() => props.finishStats.find((s) => s.label === '分钟') || null);

/* ---------- 掌握数 + 作答记录（2026-12-22 R19 口径修复） ----------
   掌握数不再读证据真值表的 mastered：它统计的是「≥24h 后再次独立答对」的长期确认，
   且 truthCard 默认 draft 时恒为 0（本地第 2 课实测：课内看板 2/2、真值表全 0）——
   直接展示就会与课内要点条 / 学习反馈页打架。这里改用父级传入的 displayMasteredCount /
   knowledgePoints.length（与课内、反馈页同一平台掌握口径）。
   真值表只作「作答记录」参考：内部审校态/字段名（truthCard、待审校、待证据…）一律翻译成
   学员能理解的话；没有可计入作答时整块不展示，回退课堂契约口径（已覆盖 + 独立证据）。 */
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
const masteryTotal = computed(() => {
  const fromProps = Number(props.totalCount);
  if (Number.isFinite(fromProps) && fromProps > 0) return fromProps;
  return hasTruthTable.value ? truthTotals.value.total : 0;
});
/** 知识看板里超出「本课重点」（契约 coreKcs）的补充要点数：>0 时要在读数旁说明，避免 2/3 读成没学完。 */
const supplementCount = computed(() => {
  const core = props.contractCoreKcs?.length || 0;
  if (!core || !props.lessonContract) return 0;
  return Math.max(0, masteryTotal.value - core);
});
const masteryMastered = computed(() => {
  const raw = props.masteredCount;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.min(masteryTotal.value || raw, raw));
  return hasTruthTable.value ? truthTotals.value.learned : 0;
});
/** 只有真值表里确实有可计入作答时才展示「作答记录」；否则回退课堂契约口径。 */
const showEvidenceSummary = computed(() => hasTruthTable.value && truthTotals.value.covered > 0);

/** 内部阻断码 → 学员能看懂的一句话（绝不透出 truthCard/待审校/待证据等内部词）。 */
const LEARNER_REASON_TEXT: Record<string, string> = {
  'no-transfer-evidence': '还没留下可计入的作答记录',
  'evidence-needs-review': '部分作答还在确认中，暂未计入本次统计',
  'truthcard-not-verified': '部分要点的表述还在核对，暂未计入本次统计',
  'truthcard-disputed': '部分要点的表述还在核对，暂未计入本次统计',
  'evidence-unavailable': '本次作答评估暂不可用，这不代表你没学会',
  'covered-not-independent': '目前只有带提示的作答，再独立答对一次就能记为已学会',
  'far-evidence-missing': '再在新情境里独立答对一次，就能记为已学会',
  'wrong-concept-open': '还有一个错误概念需要先修正',
  'delayed-confirmation-pending': '已学会的要点隔天再独立答对一次，就会记为已巩固',
  'delayed-confirmation-due': '已到复习确认时间，再做对一次就能记为已巩固',
  'evidence-not-counted': '部分作答未计入本次统计',
};
const learnerReasonText = (code: string | undefined | null): string => {
  const key = String(code || '');
  return LEARNER_REASON_TEXT[key] || '部分作答未计入本次统计';
};
const uniqueCodes = (lists: Array<Array<{ code?: string }> | undefined>): string[] => {
  const out: string[] = [];
  for (const list of lists) {
    for (const item of list || []) {
      const code = String(item?.code || '');
      if (code && !out.includes(code)) out.push(code);
    }
  }
  return out;
};
const truthHint = computed(() => {
  if (!showEvidenceSummary.value) return '';
  const top = Array.isArray(props.truthTable?.blockedReasons) ? props.truthTable!.blockedReasons! : [];
  const codes = top.length
    ? uniqueCodes([top])
    : uniqueCodes(truthKcs.value.map((kc) => kc.blockedReasons || []));
  return Array.from(new Set(codes.map(learnerReasonText))).join('；');
});
function kcHint(kc: EvidenceTruthTableKc): string {
  const codes = uniqueCodes([kc.blockedReasons || []]);
  return Array.from(new Set(codes.map(learnerReasonText))).join('；');
}
const truthNotice = computed(() => {
  const bits: string[] = [];
  const pending = Number(props.truthTable?.totals?.needsReviewRows || 0);
  const ignored = Number(props.truthTable?.totals?.ignoredRetentionProbeRows || 0);
  if (pending > 0) bits.push(`另有 ${pending} 条作答还在确认中，暂未计入本次统计`);
  if (ignored > 0) bits.push(`课后复习作答 ${ignored} 条不计入本节统计`);
  return bits.join('；');
});
const LEVEL_LABELS: Record<string, string> = { far: '新情境', near: '同情境', restate: '复述', none: '未作答' };
const INDEPENDENCE_LABELS: Record<string, string> = {
  spontaneous: '自发作答', open_invite: '邀请后独立作答', cued: '提示后作答', none: '未独立作答', scaffolded: '扶助作答', told: '被告知答案',
};
const NOT_COUNTED_LABELS: Record<string, string> = {
  'evidence-needs-review': '还在确认中',
  'truthcard-not-verified': '要点核对中',
  'truthcard-disputed': '要点核对中',
  'evidence-not-counted': '未计入',
  'wrong-concept-open': '含错误概念',
  'no-transfer-evidence': '尚无记录',
  'covered-not-independent': '仅有提示后作答',
  'far-evidence-missing': '还缺新情境作答',
  'delayed-confirmation-pending': '等待隔天确认',
  'delayed-confirmation-due': '等待复习确认',
  'evidence-unavailable': '评估暂不可用',
};
function cardMeta(ev: EvidenceTruthTableEvidenceCard): string {
  const bits: string[] = [];
  if (ev.level) bits.push(LEVEL_LABELS[ev.level] || '已作答');
  if (ev.independence) bits.push(INDEPENDENCE_LABELS[ev.independence] || '作答方式未记录');
  if (ev.counted) bits.push(ev.countedForIndependent ? '计入独立答对' : '计入已练到');
  else {
    const reasons = Array.from(new Set((ev.notCountedReasons || []).map((r) => NOT_COUNTED_LABELS[r] || '未计入')));
    bits.push(reasons.length > 0 ? `未计入本次统计（${reasons.join('、')}）` : '未计入本次统计');
  }
  return bits.join(' · ');
}
const hasFacts = computed(() => !!durationStat.value || masteryTotal.value > 0 || showEvidenceSummary.value || !!(props.lessonContract && props.contractCoreKcs.length));
</script>

<style scoped>
.finish__mastery { margin: 8px 0 0; font-size: 13px; }
.finish__mastery b { font-weight: 600; }
.finish__truth { margin-top: 10px; text-align: left; }
.finish__truth-labels { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 6px; margin: 0; font-size: 13px; }
.finish__truth-refresh { margin-left: 4px; padding: 0 6px; border: 1px solid currentColor; border-radius: 999px; background: transparent; color: inherit; font-size: 12px; cursor: pointer; opacity: .75; }
.finish__truth-hint { margin: 6px 0 0; font-size: 12px; line-height: 1.5; opacity: .85; }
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
