/**
 * R15 学习历史摘要清洗：topicSummary 与消息 fallback 同一套清洗。
 * 锁住行首列表/编号/引用前缀去除、正常连字符/书名/英文名不被误伤、60 字截断不变。
 */
import { describe, expect, it } from 'vitest';
import { cleanSummaryText, sessionSummaryOf, snippetText } from '../historySummary';

describe('cleanSummaryText：行首 Markdown 列表/编号/引用前缀', () => {
  it('去无序列表符：- / * / +', () => {
    expect(cleanSummaryText('- A. 泰勒斯')).toBe('泰勒斯');
    expect(cleanSummaryText('* 泰勒斯')).toBe('泰勒斯');
    expect(cleanSummaryText('+ 泰勒斯')).toBe('泰勒斯');
  });

  it('去有序编号：数字. / 数字) / 数字、', () => {
    expect(cleanSummaryText('1. 先看现象')).toBe('先看现象');
    expect(cleanSummaryText('2) 再下判断')).toBe('再下判断');
    expect(cleanSummaryText('3、最后说依据')).toBe('最后说依据');
    expect(cleanSummaryText('1.5 小时')).toBe('1.5 小时');
    expect(cleanSummaryText('2024. 年的结论')).toBe('2024. 年的结论');
  });

  it('去字母编号与加粗组合：- **A.** 泰勒斯', () => {
    expect(cleanSummaryText('- **A.** 泰勒斯')).toBe('泰勒斯');
    expect(cleanSummaryText('A. 泰勒斯')).toBe('泰勒斯');
    expect(cleanSummaryText('B) 赫拉克利特')).toBe('赫拉克利特');
    expect(cleanSummaryText('- **A.** 泰勒斯\n- **B.** 赫拉克利特')).toBe('泰勒斯 赫拉克利特');
  });

  it('去引用与标题前缀，合并多行空白', () => {
    expect(cleanSummaryText('> 引用内容')).toBe('引用内容');
    expect(cleanSummaryText('> - **A.** 泰勒斯\n> - B. 赫拉克利特')).toBe('泰勒斯 赫拉克利特');
    expect(cleanSummaryText('## 标题\n\n- 内容  一\n- 内容二')).toBe('标题 内容 一 内容二');
  });

  it('不破坏正常连字符、书名、英文名、C# 与大于号比较', () => {
    expect(cleanSummaryText('e-mail 与 well-known 的 -5°C 低温')).toBe('e-mail 与 well-known 的 -5°C 低温');
    expect(cleanSummaryText('《A. 泰勒斯》与《理想国》')).toBe('《A. 泰勒斯》与《理想国》');
    expect(cleanSummaryText('A. Smith 认为 e-mail 有效')).toBe('A. Smith 认为 e-mail 有效');
    expect(cleanSummaryText('C# 里 a > b 的判断')).toBe('C# 里 a > b 的判断');
    expect(cleanSummaryText('I. 泰勒斯')).toBe('泰勒斯');
  });

  it('行内链接与强调标记去掉，但不留裸列表符', () => {
    expect(cleanSummaryText('- **重点**：[看这里](https://example.com) 与 `代码`')).toBe('重点：看这里 与 代码');
    expect(cleanSummaryText('> ① 现象一\n> ② 现象二')).toBe('① 现象一 ② 现象二');
  });
});

describe('sessionSummaryOf：topicSummary 与消息 fallback 统一清洗 + 60 字截断', () => {
  it('teachingState.topicSummary 走清洗，不再漏 - A. 泰勒斯', () => {
    const s = { teachingState: JSON.stringify({ topicSummary: '- A. 泰勒斯\n- B. 赫拉克利特' }) };
    expect(sessionSummaryOf(s)).toBe('泰勒斯 赫拉克利特');
  });

  it('真实数据的 wrapup.summary.topicSummary 也可用且走清洗', () => {
    const s = { wrapup: JSON.stringify({ status: 'complete', summary: { topicSummary: '- **A.** 泰勒斯\n- B. 赫拉克利特' } }) };
    expect(sessionSummaryOf(s)).toBe('泰勒斯 赫拉克利特');
  });

  it('无 topicSummary 时消息最后一条 fallback 同样清洗（1. / * / 引用）', () => {
    const mk = (content: string) => ({ messages: JSON.stringify([{ role: 'assistant', content }]) });
    expect(sessionSummaryOf(mk('1. 先看现象\n2. 再下判断'))).toBe('先看现象 再下判断');
    expect(sessionSummaryOf(mk('* 先看现象'))).toBe('先看现象');
    expect(sessionSummaryOf(mk('> 先看现象'))).toBe('先看现象');
  });

  it('60 字截断不变，且列表符不占截断名额', () => {
    const body = '泰'.repeat(70);
    const expected = '泰'.repeat(60) + '…';
    expect(snippetText(body)).toBe(expected);
    expect(sessionSummaryOf({ teachingState: JSON.stringify({ topicSummary: `- A. ${body}` }) })).toBe(expected);
    expect(sessionSummaryOf({ messages: JSON.stringify([{ role: 'assistant', content: `- ${body}` }]) })).toBe(expected);
    expect(snippetText('短句')).toBe('短句');
  });

  it('解析失败/空内容返回空串，不抛错', () => {
    expect(sessionSummaryOf({ teachingState: '{bad', messages: 'null' })).toBe('');
    expect(sessionSummaryOf({ teachingState: JSON.stringify({ topicSummary: '- ' }), messages: '[]' })).toBe('');
  });

  it('GL-09：超时/降级的固定占位摘要不再上屏，有消息则退回消息摘要，否则留空', () => {
    const placeholder = '本次会话未正常结束，为你保留了基础学习记录。';
    expect(sessionSummaryOf({ teachingState: JSON.stringify({ topicSummary: placeholder }) })).toBe('');
    expect(sessionSummaryOf({ wrapup: JSON.stringify({ summary: { topicSummary: '本次学习记录生成遇到问题，为你保留了基础总结。' } }) })).toBe('');
    expect(sessionSummaryOf({
      teachingState: JSON.stringify({ topicSummary: placeholder }),
      messages: JSON.stringify([{ role: 'assistant', content: '先看这份销售数据表，逐列判断要清洗的动作。' }])
    })).toBe('先看这份销售数据表，逐列判断要清洗的动作。');
  });
});
