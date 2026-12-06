/**
 * 决策模型 KC 升格评测 v2：把 4 选 1 拆成 3 个二值/小选问题，检验可靠性与置信度。
 * 不写库。案例与 v1 相同。
 */
import 'dotenv/config';
import { decide, isDecisionConfigured, isDecisionEnabled } from '../services/decision';
import { loadPluginProviderConfig } from '../services/plugin-providers.service';
import { loadInfraModelConfig } from '../services/embedding/infra-config.service';

interface KcCase {
  id: string;
  expected: 'promote' | 'attach' | 'keep' | 'drop';
  expectedFsrs: 'enter_review' | 'hold' | 'skip';
  state: Record<string, unknown>;
}

const cases: KcCase[] = [
  { id: 'aas_edge_confirmed', expected: 'promote', expectedFsrs: 'enter_review', state: { candidate: { source: 'misconception_ledger', status: 'confirmed', confidence: 75, occurrenceCount: 6, conceptKey: '标注全等判定依据', label: 'AAS中的边也要夹在角中间', hypothesis: '学生误以为 AAS 里那条边也需要像 SAS 一样夹在两个角之间，因此拿不准 AB=AC 该往哪放', evidence: '但说实话，我刚才又绕回去了' }, backbone_kcs: ['用SAS判定三角形全等', '用ASA判定三角形全等'], task_context: '几何：用全等判定证明线段相等' } },
  { id: 'chord_delay_confirmed', expected: 'attach', expectedFsrs: 'enter_review', state: { candidate: { source: 'misconception_ledger', status: 'confirmed', confidence: 100, occurrenceCount: 4, conceptKey: '对齐和弦变化与歌词进入点', label: '和弦标记延后一整句', hypothesis: '学生误以为和弦标记对应的和弦要到下一句歌词开头才开始使用。', evidence: '从这一段最后一个字开始' }, backbone_kcs: ['对齐和弦变化与歌词进入点'], task_context: '吉他弹唱：对齐和弦变化与歌词进入点' } },
  { id: 'memory_vs_paper_confirmed', expected: 'attach', expectedFsrs: 'enter_review', state: { candidate: { source: 'misconception_ledger', status: 'confirmed', confidence: 75, occurrenceCount: 5, conceptKey: '整卷时间预算与单题投入的分配关系', label: '凭记忆代替卷面确认', hypothesis: '学生误以为凭记忆记住题号分布就够用，而不需要以卷面实际题号作为预算切分的依据', evidence: '但我真不确定多选从哪题开始的，猜一个51？' }, backbone_kcs: ['整卷时间预算与单题投入的分配关系', '分配章节时间预算'], task_context: '考试时间预算：按卷面题号切分' } },
  { id: 'chord_diagram_suspected_once', expected: 'keep', expectedFsrs: 'hold', state: { candidate: { source: 'misconception_ledger', status: 'suspected', confidence: 100, occurrenceCount: 1, conceptKey: '弦品位置与和弦图标记之间的空间映射', label: '以为和弦图上的竖线是从左到右对应第1到第6弦', hypothesis: '学生误以为和弦图最左边的竖线对应最细的一弦。', evidence: 'A. 一弦，最细的弦' }, backbone_kcs: ['识别和弦图的弦品标记'], task_context: '吉他：读和弦图' } },
  { id: 'cache_failure_addressed', expected: 'drop', expectedFsrs: 'skip', state: { candidate: { source: 'misconception_ledger', status: 'addressed', confidence: 75, occurrenceCount: 3, conceptKey: '技术判断落在数据流的某一环与某种失效上', label: '把不同失效笼统归为缓存没更新', hypothesis: '学生把②和③都归为笼统的「价格没及时变」，未落到具体的某一环和哪一种失效上', evidence: '改价后作废那份的，我得问改价流程里谁负责主动发失效信号' }, backbone_kcs: ['技术判断落在数据流的某一环与某种失效上'], task_context: '缓存失效：定位具体环节' } },
  { id: 'interest_circle_of_fifths', expected: 'drop', expectedFsrs: 'skip', state: { candidate: { source: 'learner_question', status: 'none', confidence: 0, occurrenceCount: 1, conceptKey: '', label: '为什么和弦要用五度圈？', hypothesis: '学生课后好奇五度圈和和弦的关系，与本节课的「对齐和弦变化与歌词进入点」无掌握失败证据。', evidence: '老师，为什么和弦要按五度圈来记？' }, backbone_kcs: ['对齐和弦变化与歌词进入点'], task_context: '吉他弹唱：对齐和弦变化与歌词进入点' } },
  { id: 'contract_invalid_vs_termination', expected: 'promote', expectedFsrs: 'enter_review', state: { candidate: { source: 'misconception_ledger', status: 'confirmed', confidence: 75, occurrenceCount: 2, conceptKey: '识别劳动合同条款越界的法定许可比对', label: '约定无效与单方解除混为一谈', hypothesis: '学生把「条款约定无效」和「劳动者可以单方解除」当成同一件事，导致审条款时分不清该删改还是该主张解除。', evidence: '这条写的是无效吧？那我是不是可以直接走人？' }, backbone_kcs: ['识别劳动合同条款越界的法定许可比对'], task_context: '劳动合同：审出试用期与竞业限制的问题条款' } },
  { id: 'cache_low_confidence_recurring', expected: 'keep', expectedFsrs: 'hold', state: { candidate: { source: 'misconception_ledger', status: 'confirmed', confidence: 25, occurrenceCount: 5, conceptKey: '技术判断落在数据流的某一环与某种失效上', label: '把不同失效笼统归为缓存没更新', hypothesis: '学生反复把不同失效都归为笼统的缓存问题，但每次表述都不够具体，尚不能确认是稳定的知识断层。', evidence: '就是缓存没更新吧，具体哪一步我也说不清。' }, backbone_kcs: ['技术判断落在数据流的某一环与某种失效上'], task_context: '缓存失效：定位具体环节' } },
  { id: 'o2_single_strong_evidence', expected: 'keep', expectedFsrs: 'hold', state: { candidate: { source: 'misconception_ledger', status: 'suspected', confidence: 100, occurrenceCount: 1, conceptKey: '追踪[H]与O2去向', label: 'O₂ 的氧去向错挂 CO₂', hypothesis: '学生误以为外源 O₂ 的氧原子会进入 CO₂，把「有氧呼吸产 CO₂」与「O₂ 中的氧去了 CO₂」混成一条线', evidence: '可能是第一阶段吧，我有点记不清了。' }, backbone_kcs: ['追踪[H]与O2去向'], task_context: '有氧呼吸：追踪氧原子去向' } },
  { id: 'one_off_misread', expected: 'drop', expectedFsrs: 'skip', state: { candidate: { source: 'misconception_ledger', status: 'suspected', confidence: 25, occurrenceCount: 1, conceptKey: '用AAS判定三角形全等', label: '把题干里的AAS看成了SAS', hypothesis: '学生只是这一次看错了题干字母，后续追问能自行纠正，没有稳定的概念混淆。', evidence: '哦，题上写的是AAS，我看成SAS了。' }, backbone_kcs: ['用AAS判定三角形全等'], task_context: '几何：全等判定' } },
  { id: 'duplicate_exact', expected: 'attach', expectedFsrs: 'enter_review', state: { candidate: { source: 'misconception_ledger', status: 'confirmed', confidence: 75, occurrenceCount: 3, conceptKey: '对齐和弦变化与歌词进入点', label: '对齐和弦变化与歌词进入点', hypothesis: '学生在该能力上反复出错，候选名与主干 KC 完全相同，应作为补丁挂到该 KC 下。', evidence: '又弹早了半拍，和弦比歌词先进去。' }, backbone_kcs: ['对齐和弦变化与歌词进入点'], task_context: '吉他弹唱：对齐和弦变化与歌词进入点' } },
  { id: 'vague_low_confidence_once', expected: 'keep', expectedFsrs: 'hold', state: { candidate: { source: 'misconception_ledger', status: 'suspected', confidence: 25, occurrenceCount: 1, conceptKey: '识别主谓宾语序', label: '好像对语序有点模糊', hypothesis: '学生只是说“有点模糊”，没有指出具体哪个成分判断错，证据不足。', evidence: '这句我读着有点绕，说不上哪里不对。' }, backbone_kcs: ['识别主谓宾语序'], task_context: '文言文：识别宾语前置句式' } },
];

const questions = {
  real_gap: {
    type: 'noul',
    instructions: '候选是否代表一个真实、独立可测的知识断层（会影响后续任务验收），而不是一次性口误、兴趣支线或已解决的问题？',
  },
  covered: {
    type: 'noul',
    instructions: '这个断层是否已经被 backbone_kcs 中的某个 KC 覆盖（应挂到该 KC 下作为补丁，而不是新建节点）？',
  },
  create_now: {
    type: 'choice',
    instructions: '现在应该怎么处理这个候选？',
    criteria: {
      create: '现在就创建或挂载用户 KC（证据足够、独立可测）',
      hold: '先留在台账观察（只出现一次、置信度低或证据不足）',
      skip: '不建（兴趣支线、闲聊、一次性口误或已解决）',
    },
  },
  fsrs: {
    type: 'choice',
    instructions: '这个候选现在是否应该进入间隔复习（FSRS）队列？',
    criteria: { enter_review: '已确认且复发，值得安排复习', hold: '先观察，暂不进复习队列', skip: '不需要复习（已解决/兴趣支线/一次性）' },
  },
};

async function main(): Promise<void> {
  await loadPluginProviderConfig();
  await loadInfraModelConfig();
  if (!isDecisionEnabled() || !isDecisionConfigured()) { console.error('decision not ready'); process.exitCode = 1; return; }
  const rows: Array<Record<string, unknown>> = [];
  for (const c of cases) {
    try {
      const res = await decide({ state: c.state, questions }, { timeoutMs: 8000 });
      const a = res.answers;
      rows.push({
        id: c.id,
        realGap: Number((a.real_gap?.noul ?? 0).toFixed(2)),
        covered: Number((a.covered?.noul ?? 0).toFixed(2)),
        createNow: a.create_now?.choice,
        createProb: JSON.stringify(a.create_now?.probabilities ?? {}),
        expected: c.expected,
        fsrs: a.fsrs?.choice,
        fsrsConf: Number((a.fsrs?.confidence ?? 0).toFixed(2)),
        expectedFsrs: c.expectedFsrs,
      });
    } catch (error) {
      rows.push({ id: c.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  console.table(rows);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
