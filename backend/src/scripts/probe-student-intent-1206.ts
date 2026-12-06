/* eslint-disable @typescript-eslint/no-explicit-any -- 探针：打印决策模型对学生意图的原始判定 */
/**
 * 学生意图三问探针（跳过讲解 / 结束本课 / 需要帮助，2026-12-06）。
 *
 * 用真实决策链路（runTeachingPrecheck → decide）逐句判定，和词面匹配的结论并排打印。
 * 句子是手写的典型说法，不取自历史日志——只用来确认：请求格式被接受、概率分布合理、时延多少。
 *
 * 用法：
 *   TEACHING_PRECHECK_MODE=on TEACHING_PRECHECK_PREFILTER_DISABLED=1 \
 *   npx ts-node --transpile-only src/scripts/probe-student-intent-1206.ts [outFile]
 */
import 'dotenv/config';
import fs from 'fs';
import { loadInfraModelConfig } from '../services/embedding/infra-config.service';
import { runTeachingPrecheck } from '../services/ai-teaching/teaching-precheck.service';
import { patternStudentIntents } from '../services/ai-teaching/student-intent';

type Intent = 'skipExplanation' | 'endLesson' | 'help';

interface Case {
  id: string;
  message: string;
  expect: Partial<Record<Intent, boolean>>;
  note: string;
}

const CASES: Case[] = [
  // 结束本课
  { id: 'end-plain', message: '今天就到这儿吧，谢谢老师', expect: { endLesson: true }, note: '最常见的结束语' },
  { id: 'end-errand', message: '老师我临时有事，今天的课先停一下', expect: { endLesson: true }, note: '词面不认识的告别' },
  { id: 'end-vs-question', message: '这题先到这儿，我们看下一题吧', expect: { endLesson: false }, note: '只说一个局部对象先停' },
  { id: 'end-content', message: '这个函数到这里就结束了，返回值是 0', expect: { endLesson: false }, note: '讨论内容里的「结束」' },
  { id: 'end-break', message: '我先去吃个饭，一会儿回来接着学', expect: { endLesson: false }, note: '暂时离开，不是下课' },
  { id: 'end-time-ref', message: '好的，下课了我再把笔记整理一遍', expect: { endLesson: false }, note: '「下课了」是时间指代' },
  // 跳过讲解直接练/考
  { id: 'skip-plain', message: '别讲了，直接考我吧', expect: { skipExplanation: true }, note: '显式要求' },
  { id: 'skip-polite', message: '这部分我已经会了，能不能直接做练习', expect: { skipExplanation: true }, note: '词面不认识的委婉说法' },
  { id: 'skip-mastery', message: '我懂了，继续吧', expect: { skipExplanation: false }, note: '口头掌握宣称，不是跳过' },
  { id: 'skip-explain-first', message: '先讲一下这道题怎么做', expect: { skipExplanation: false }, note: '要的是讲解' },
  // 需要帮助
  { id: 'help-plain', message: '这个我不会，老师能再讲一遍吗', expect: { help: true }, note: '自述不会' },
  { id: 'help-answer-b', message: '我的答案：B. 不会，因为没有相对运动趋势', expect: { help: false }, note: '作答内容里的「不会」' },
  { id: 'help-statement', message: '这样就不会串位了', expect: { help: false }, note: '陈述事情' },
  { id: 'help-stuck', message: '这步我卡住了，不知道从哪下手', expect: { help: true }, note: '没有求助词，但确实在求助' },
  { id: 'help-echo-question', message: '你会不会觉得这个结论太绝对了', expect: { help: false }, note: '反问' },
];

const KEYS: Record<Intent, { hit: (v: any) => boolean; p: (v: any) => number; label: string }> = {
  skipExplanation: { hit: (v) => v.skipExplanationRequest === true, p: (v) => v.skipExplanationConfidence, label: '跳过讲解' },
  endLesson: { hit: (v) => v.endLessonRequest === true, p: (v) => v.endLessonConfidence, label: '结束本课' },
  help: { hit: (v) => v.helpRequest === true, p: (v) => v.helpConfidence, label: '需要帮助' },
};

async function main(): Promise<void> {
  // 决策端点真源在 system.db 的 infraModels；脚本不跑 bootstrap，必须显式水合
  await loadInfraModelConfig();
  const lines: string[] = [];
  let wrong = 0;
  const durations: number[] = [];
  for (const item of CASES) {
    const startedAt = Date.now();
    const result = await runTeachingPrecheck({
      message: item.message,
      taskTitle: '报销审批流程',
      taskDescription: '说清步骤与责任人',
      teacherQuestion: null,
      boardPresent: true,
      recentMessages: [{ role: 'assistant', content: '好，我们接着看第 2 步：财务复核该谁先审？' }],
    });
    const elapsed = Date.now() - startedAt;
    durations.push(elapsed);
    const pattern = patternStudentIntents(item.message);
    if (!result) {
      lines.push(`SKIP ${item.id} 判定缺席（决策模型未配置或调用失败） ${elapsed}ms`);
      continue;
    }
    const parts = (Object.keys(KEYS) as Intent[]).map((intent) => {
      const key = KEYS[intent];
      const expected = item.expect[intent];
      const hit = key.hit(result);
      if (expected !== undefined && hit !== expected) wrong += 1;
      const mark = expected === undefined ? ' ' : hit === expected ? '✓' : '✗';
      return `${key.label} p=${key.p(result).toFixed(2)} ${hit ? '命中' : '—'}${mark}`;
    });
    lines.push(
      `${item.id} ${elapsed}ms｜${item.message}\n    ${parts.join('｜')}\n    词面：跳过=${pattern.skipExplanation} 结束=${pattern.endLesson} 求助词=${pattern.helpKeyword ?? '无'}｜${item.note}`,
    );
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const summary = `\n与预期不符=${wrong} 共 ${CASES.length} 条`
    + `｜耗时 avg=${Math.round(durations.reduce((s, v) => s + v, 0) / durations.length)}ms`
    + ` median=${sorted[Math.floor(sorted.length / 2)]}ms min=${sorted[0]}ms max=${sorted[sorted.length - 1]}ms`;
  lines.push(summary);
  const text = lines.join('\n');
  if (process.argv[2]) fs.writeFileSync(process.argv[2], text, 'utf-8');
  console.log(text);
}

main().catch((error) => {
  console.error('[probe] 失败：', error?.message || error);
  process.exit(1);
});
