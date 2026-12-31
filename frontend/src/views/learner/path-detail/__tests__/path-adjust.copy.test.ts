/**
 * 路径调整前「放弃未完成课堂」的文案契约（M-16）。
 * 服务端动作是 learner-abandoned 放弃课堂并复位任务，不是普通「结束课堂」；
 * 学习者需要知道不计完成、任务回到未开始、对话记录保留。
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8').replace(/\r\n/g, '\n');
const dialog = read('../PathAdjustDialog.vue');
const support = read('../pathAdjustSupport.ts');
const composable = read('../usePathAdjust.ts');

describe('调整路径前放弃未完成课堂（M-16）', () => {
  it('按钮与说明按真实动作写「放弃」，不再写「结束」', () => {
    expect(dialog).toContain('放弃并继续调整');
    expect(dialog).toContain('全部放弃（');
    expect(dialog).toContain('放弃后不计入完成，对应任务回到「未开始」；对话记录保留在学习历史。');
    expect(dialog).toContain('返回选择调整方式');
    expect(dialog).not.toContain('结束并继续调整');
    expect(dialog).not.toContain('全部结束（');
    expect(dialog).not.toContain('结束的未完成课堂');
    expect(dialog).not.toContain('返回修改');
  });

  it('失败与中间态提示同步使用「放弃」，不留下「结束课堂」旧口径', () => {
    expect(support).toContain("LESSON_END_FAIL_MSG = '放弃课堂失败，请稍后再试'");
    expect(support).toContain("LESSON_CLEANED_MSG = '已放弃未完成课堂，正在继续调整…'");
    expect(composable).toContain('还有 ${sessions.length} 个未完成课堂，放弃后可继续调整');
    expect(composable).toContain("res?.message || '已放弃该课堂'");
    expect(composable).toContain("res?.message || '已放弃未完成课堂'");
    expect(composable).toContain('还有 ${leftover.length} 个课堂未能放弃，请稍后重试');
    expect(composable).not.toContain('结束并继续调整');
    expect(composable).not.toContain('结束它们即可继续调整');
    expect(composable).not.toContain('未能结束');
  });
});
