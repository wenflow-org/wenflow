import { findUnfurnishedChoiceQuestion } from '../teaching-checkpoint';

/**
 * 出题附料确定性检测（修复批 11-②，交流体验评审 §20.4#2「盲答判对」）：
 * 正文抛选择题形态而无 control.checkpoint、无内联选项列表 → 判「裸选择题」，
 * 引擎带修复指令重调一次。病历单：u19 b211a517 轮 8「下面哪个开头算先给落点？」
 * 无选项，学员盲答还被先采认「方向对」——评估作废。
 *
 * 2026-12-06 收窄：留存语料回放（10-09～12-05，27,357 条教学回合产出）旧实现 147 次命中只有 1 次真盲答。
 * 现在只认「下面/以下/下列/如下 + 哪个/哪一项」紧邻这一种问法；豁免条件不变。下面的样本取自这份语料。
 */
describe('findUnfurnishedChoiceQuestion（裸选择题判定）', () => {
  it('病历单形态命中：正文问「下面哪个/以下哪一项/下列哪一种」且无选项', () => {
    expect(findUnfurnishedChoiceQuestion(
      '小陈要给对接方提个要求，下面哪个开头算先给落点？',
      false,
    )?.snippet).toContain('下面哪个');
    expect(findUnfurnishedChoiceQuestion(
      '以下哪一项最接近源站？想一想再答。',
      false,
    )).not.toBeNull();
    // 批 K u01 实证：词表缺口（「下列哪一种」）漏拦，学员盲答还脑补了「另外两条」
    expect(findUnfurnishedChoiceQuestion(
      '下面三种表述，下列哪一种表述最能把坑写死？',
      false,
    )).not.toBeNull();
    // 留存语料里唯一一次真盲答（11-19 17:15:44）：问完直接给口径，选项始终没出现
    expect(findUnfurnishedChoiceQuestion(
      '你自己判：某社区电商 BP 写「我们次日达，用户留存 90%」。要在评审表上判这句站不站得住，下面哪一项是必须问清的？',
      false,
    )?.snippet).toContain('下面哪一项');
  });

  it('「下面/以下」与问法之间隔着别的成分 → 不判（方位/指代用法）', () => {
    for (const reply of [
      // 10-23 13:38:11：在表格下面加一行注明
      '写完之后在表下面加一行注明：每行的两个单数分别取自哪个周末的整点记录。',
      // 10-11 05:38:53：「____ 以下」是数值界限
      '你按这个顺序在心里过一遍，确认下：如果让你现在填空，“LDL-C 控制在 ____ 以下”，你脑子里最先蹦出来的数是哪个？',
      // 11-7 14:35:49：句子在下面的引用块里，问的是动词
      '只做一步，不用解释：下面这句里的动词是哪个，它属于哪一类？\n\n> 「每个孩子**需要**几年基础读写算，之后教师更像教练。」',
    ]) {
      expect(findUnfurnishedChoiceQuestion(reply, false)).toBeNull();
    }
  });

  it('「选一个」不再触发：承接上一句已给的选项，或只是普通动词短语', () => {
    for (const reply of [
      // 10-11 02:27:35
      '咱们换个更松的问法：当时你手里拿着乐高，心里最强烈的感受是‘忘了时间在流逝’，还是‘只想再拼一块’？选一个你更有感觉的。',
      // 10-21 00:24:04
      'A. 留着，先戒酒观察一到两个月再复查\nB. 不留，尽快安排复查\n\n选一个，并说一句你凭什么这么定。',
      // 11-26 09:36:51
      '先猜一个：CO₂ 是这三行里哪一行放出来的？\n- 第二阶段 丙酮酸分解\n- 第三阶段 氧化磷酸化\n猜错没关系，凭直觉先选一个。',
      // 从自己手头的方案里挑一个，不是盲答
      '这几个方案里，从中选一个你认为最稳的。',
      // 11-13 02:06:23
      '那就把第5条的逾期赔偿落成一句话：按日计赔、总额封顶，比例你选一个稳的。',
      // 10-20 00:30:44：界面操作说明
      '> 3. 现在看见【时间段列表】界面，下一步看【日期/时间栏】选一个',
    ]) {
      expect(findUnfurnishedChoiceQuestion(reply, false)).toBeNull();
    }
  });

  it('豁免一：本轮已出带 options 的 control.checkpoint → 不判', () => {
    expect(findUnfurnishedChoiceQuestion(
      '下面哪个开头算先给落点？题目在下面的选择题里。',
      true,
    )).toBeNull();
  });

  it('豁免二：正文自带内联选项列表（A. … B. …）→ 不判', () => {
    expect(findUnfurnishedChoiceQuestion(
      '下面哪个开头算先给落点？A. 上季度我们对接了四家供应商 B. 需要采购部把预算再压一压，请回确认。',
      false,
    )).toBeNull();
  });

  it('豁免二：正文自带圈号选项（①②③④⑤ 多于两个）→ 不判', () => {
    expect(findUnfurnishedChoiceQuestion(
      '下列哪个句子是主张句？①先讲结论 ②背景铺垫 ③数据佐证 ④风险提示。',
      false,
    )).toBeNull();
  });

  it('非选择题内容 → 不判（普通开放问/陈述句不触发）', () => {
    expect(findUnfurnishedChoiceQuestion(
      '你先说说这句里哪个词让你觉得它是背景？用自己的话讲。',
      false,
    )).toBeNull();
    expect(findUnfurnishedChoiceQuestion('', false)).toBeNull();
    expect(findUnfurnishedChoiceQuestion(null, false)).toBeNull();
  });
});
