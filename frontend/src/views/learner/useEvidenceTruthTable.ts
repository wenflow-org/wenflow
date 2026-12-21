import { onScopeDispose, ref, watch } from 'vue';
import * as aiTeachingModule from '@/api/aiTeaching';
import type { EvidenceTruthTableView } from '@/api/aiTeaching';

/** 结课浮层的证据派生真值表（C3，只读投影）数据源。
 *  只读 learner_evidence(transfer:evidence)，不是 lessonReport 口径，也不是新 gate（met 仍 advisory）。
 *  失败/旧后端/接口缺失 → null：浮层回退到原契约文案，不阻塞收束、不伪造标签。
 *  writer 在 /end 后异步落账，所以完成后延迟取两次；不做无限轮询。 */
export function useEvidenceTruthTable(src: {
  pathId: { value: string };
  sessionId: () => string | null | undefined;
  completed: { value: boolean };
}) {
  const evidenceTruthTable = ref<EvidenceTruthTableView | null>(null);
  const EVIDENCE_TRUTH_REFRESH_DELAYS_MS = [1500, 12000] as const;
  let evidenceTruthTableTimers: Array<ReturnType<typeof setTimeout>> = [];
  let evidenceTruthTableSeq = 0;
  function clearEvidenceTruthTableTimers(): void {
    for (const timer of evidenceTruthTableTimers) clearTimeout(timer);
    evidenceTruthTableTimers = [];
  }
  async function refreshEvidenceTruthTable(): Promise<void> {
    const pathId = String(src.pathId.value || '').trim();
    const sid = src.sessionId() || null;
    if (!pathId) { evidenceTruthTable.value = null; return; }
    // 模块命名空间取 aiTeachingAPI：部分历史单测 vi.mock('@/api/aiTeaching') 只提供部分成员，
    // 直接具名 import 会让那些用例在模块链接期就失败；缺失时按 fail-open（浮层回退契约口径）。
    const api = (aiTeachingModule as unknown as {
      aiTeachingAPI?: { getEvidenceTruthTable?: (pathId: string, sessionId?: string | null) => Promise<EvidenceTruthTableView | null> };
    }).aiTeachingAPI;
    const getter = api && api.getEvidenceTruthTable;
    if (typeof getter !== 'function') { evidenceTruthTable.value = null; return; }
    const seq = ++evidenceTruthTableSeq;
    let table: EvidenceTruthTableView | null = null;
    try { table = await getter.call(api, pathId, sid); } catch { table = null; }
    if (seq !== evidenceTruthTableSeq) return;
    evidenceTruthTable.value = table && Array.isArray(table.kcs) && table.kcs.length > 0 ? table : null;
  }
  function scheduleEvidenceTruthTable(): void {
    clearEvidenceTruthTableTimers();
    evidenceTruthTableSeq += 1; // 作废上一轮在途结果
    for (const delay of EVIDENCE_TRUTH_REFRESH_DELAYS_MS) {
      const timer = setTimeout(() => {
        evidenceTruthTableTimers = evidenceTruthTableTimers.filter((item) => item !== timer);
        void refreshEvidenceTruthTable();
      }, delay);
      evidenceTruthTableTimers.push(timer);
    }
  }
  watch(
    [() => src.completed.value, () => src.pathId.value, src.sessionId],
    ([isCompleted]) => {
      if (!isCompleted) {
        clearEvidenceTruthTableTimers();
        evidenceTruthTableSeq += 1;
        evidenceTruthTable.value = null;
        return;
      }
      scheduleEvidenceTruthTable();
    },
    { immediate: true }
  );
  onScopeDispose(() => { clearEvidenceTruthTableTimers(); evidenceTruthTableSeq += 1; });
  return { evidenceTruthTable, refreshEvidenceTruthTable };
}
