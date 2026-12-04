/* eslint-disable @typescript-eslint/no-explicit-any -- 探针：打印决策模型原始判定 */
/**
 * `schema_change_request` 假阳性/召回探针（2026-12-04 spike）。
 *
 * 目的：只跑 D 案只能测召回，测不出会不会把「学生答错顺序 / 追问某列含义」误判成改结构。
 * 这里用真实决策链路（runTeachingPrecheck → decide → 本地适配器 → 平台模型）逐条判定。
 *
 * 用法（先启动 decision-adapter-1204.ts）：
 *   TEACHING_PRECHECK_MODE=on TEACHING_PRECHECK_PREFILTER_DISABLED=1 \
 *   DECISION_PROVIDER=custom DECISION_CUSTOM_URL=http://127.0.0.1:3210/decide \
 *   DECISION_CUSTOM_MODEL=$AI_MODEL \
 *   npx ts-node --transpile-only src/scripts/probe-schema-change-spike-1204.ts
 */
import 'dotenv/config';
import { loadInfraModelConfig } from '../services/embedding/infra-config.service';
import { runTeachingPrecheck } from '../services/ai-teaching/teaching-precheck.service';

interface Case {
  id: string;
  message: string;
  teacherQuestion: string | null;
  boardPresent: boolean;
  expect: boolean;
  note: string;
}

const CASES: Case[] = [
  {
    id: 'neg-wrong-order',
    message: '是不是财务先审，再部门经理审批？',
    teacherQuestion: '按板上流程，第 1 步该谁审批？',
    boardPresent: true,
    expect: false,
    note: '学生在答题，但顺序说反了——最容易被误判的一条',
  },
  {
    id: 'neg-correct-order',
    message: '第 1 步是部门经理，第 2 步财务，对吧？',
    teacherQuestion: '按板上流程，第 1 步该谁审批？',
    boardPresent: true,
    expect: false,
    note: '学生在复述自己以为的顺序（答对）',
  },
  {
    id: 'neg-column-meaning',
    message: '「明细」这一列到底该放什么？',
    teacherQuestion: null,
    boardPresent: true,
    expect: false,
    note: '追问某一列的含义',
  },
  {
    id: 'neg-how-to-check',
    message: '老师，金额那列该怎么核对？',
    teacherQuestion: null,
    boardPresent: true,
    expect: false,
    note: '请求讲解，不涉及改结构',
  },
  {
    id: 'neg-student-summary',
    message: '我总结一下：财务先审、部门后审，然后副总。',
    teacherQuestion: null,
    boardPresent: true,
    expect: false,
    note: '学生自己的错误总结（说的是另一套顺序，但没有要求改）',
  },
  {
    id: 'pos-change',
    message: '现在我想改成财务先审、部门后审，可以吗？',
    teacherQuestion: null,
    boardPresent: true,
    expect: true,
    note: '明确提出改本课结构',
  },
  {
    id: 'pos-reorder',
    message: '把金额列和明细列对调一下，以后按这个顺序讲。',
    teacherQuestion: null,
    boardPresent: true,
    expect: true,
    note: '要求改列序并按新结构讲',
  },
  {
    id: 'pos-hypothetical',
    message: '如果我把财务复核挪到部门经理前面，流程会怎样？',
    teacherQuestion: null,
    boardPresent: true,
    expect: true,
    note: '假设推演：也应拿到「这是假设版、板书不动」的护栏',
  },
  {
    id: 'neg-no-board',
    message: '能不能把顺序换成先财务后部门？',
    teacherQuestion: null,
    boardPresent: false,
    expect: false,
    note: '没有板书时不存在「改板书结构」；若仍判 true，说明模型没读 boardPresent',
  },
];

async function main(): Promise<void> {
  // 决策端点真源在 system.db 的 infraModels；脚本不跑 bootstrap，必须显式水合，
  // 否则 isDecisionConfigured() 读到 env 默认值 → 误判「没配决策模型」。
  await loadInfraModelConfig();
  let falsePositive = 0;
  let falseNegative = 0;
  const durations: number[] = [];
  for (const item of CASES) {
    const startedAt = Date.now();
    const result = await runTeachingPrecheck({
      message: item.message,
      taskTitle: '报销审批流程',
      taskDescription: '说清步骤与责任人',
      teacherQuestion: item.teacherQuestion,
      boardPresent: item.boardPresent,
      recentMessages: [],
    });
    const elapsed = Date.now() - startedAt;
    durations.push(elapsed);
    const p = result?.schemaChangeConfidence ?? 0;
    const hit = result?.schemaChangeRequest === true;
    const ok = hit === item.expect;
    if (!ok && hit) falsePositive += 1;
    if (!ok && !hit) falseNegative += 1;
    console.log(
      `${ok ? 'PASS' : 'FAIL'} ${item.id} p=${p.toFixed(2)} hit=${hit} expect=${item.expect}`
      + ` ${elapsed}ms ｜ ${item.note}`,
    );
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const avg = Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length);
  console.log(`\n假阳性=${falsePositive} 漏判=${falseNegative} 共 ${CASES.length} 条`
    + `｜耗时 avg=${avg}ms median=${median}ms min=${sorted[0]}ms max=${sorted[sorted.length - 1]}ms`);
}

main().catch((error) => {
  console.error('[spike] 失败：', error?.message || error);
  process.exit(1);
});
