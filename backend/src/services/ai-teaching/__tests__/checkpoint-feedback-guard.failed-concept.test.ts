/**
 * #84 失败检查点概念的**后续回合**肯定语护栏（2026-10-19）：
 * 实证（zhongkao-streaming 批，cp_1791507198243_nprpr 两次 code failed「缺少要点：对边相等」）——
 * 提交轮硬门之后，老师在自由回合仍称「你答对了/这一关你走通了」。本文件钉死决策函数口径：
 * 仅当本回合知识点命中会话内 code 失败概念（精确或 ≥4 字包含）时剥离，防误剥与重复处理。
 */
import fs from 'fs';
import path from 'path';
import { shouldGuardReplyForFailedConcept, stripAffirmationsOnFailedVerdict } from '../checkpoint-feedback-guard';

describe('shouldGuardReplyForFailedConcept', () => {
  it('精确命中（归一后同串）→ true', () => {
    expect(shouldGuardReplyForFailedConcept({
      currentPoint: '辨认单个条件隐含的几何性质',
      failedConceptNames: ['辨认单个条件隐含的几何性质'],
    })).toBe(true);
    expect(shouldGuardReplyForFailedConcept({
      currentPoint: ' 辨认单个条件隐含的几何性质 ',
      failedConceptNames: ['辨认单个条件隐含的几何性质'],
    })).toBe(true);
  });

  it('≥4 字包含匹配（带括号/后缀变体）→ true；不足 4 字的短名不做包含→ false（精度优先）', () => {
    expect(shouldGuardReplyForFailedConcept({
      currentPoint: '辨认单个条件隐含的几何性质（单/多条件）',
      failedConceptNames: ['辨认单个条件隐含的几何性质'],
    })).toBe(true);
    expect(shouldGuardReplyForFailedConcept({
      currentPoint: '识别',
      failedConceptNames: ['识别条件'],
    })).toBe(false);
  });

  it('未命中失败概念 → false（不误剥其它已掌握概念的正常肯定）', () => {
    expect(shouldGuardReplyForFailedConcept({
      currentPoint: '核对批号有效期归属',
      failedConceptNames: ['辨认单个条件隐含的几何性质'],
    })).toBe(false);
  });

  it('本回合由提交硬门处理（judgingThisTurn）→ false（防重复剥离与重复遥测）', () => {
    expect(shouldGuardReplyForFailedConcept({
      currentPoint: '辨认单个条件隐含的几何性质',
      failedConceptNames: ['辨认单个条件隐含的几何性质'],
      judgingThisTurn: true,
    })).toBe(false);
  });

  it('退化输入：空知识点 / 空失败清单 / 非字符串 → false', () => {
    expect(shouldGuardReplyForFailedConcept({ currentPoint: '', failedConceptNames: ['x'] })).toBe(false);
    expect(shouldGuardReplyForFailedConcept({ currentPoint: undefined, failedConceptNames: ['x'] })).toBe(false);
    expect(shouldGuardReplyForFailedConcept({ currentPoint: '概念甲', failedConceptNames: [] })).toBe(false);
    expect(shouldGuardReplyForFailedConcept({ currentPoint: '概念甲', failedConceptNames: null })).toBe(false);
    expect(shouldGuardReplyForFailedConcept({ currentPoint: 123 as unknown as string, failedConceptNames: ['123'] })).toBe(false);
  });

  it('命中后剥离确实压住「你答对了/这一关你走通了」这类肯定句（与提交轮同一剥离函数）', () => {
    const reply = '你答对了，AB = AC 确实意味着 ∠B = ∠C。好的，这一关你走通了。那我们现在只聚焦这一步：哪条边是 ∠B 的对边？';
    const screened = stripAffirmationsOnFailedVerdict(reply);
    expect(screened.stripped.length).toBeGreaterThanOrEqual(1);
    if (screened.applied) {
      expect(screened.reply).not.toContain('你答对了');
      expect(screened.reply).not.toContain('这一关你走通了');
    }
  });

  /**
   * 2026-12-05：子句级剥离。
   *
   * 真课实录（MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT 45 次命中之一）：
   * 「对，这题答对了——你把两步连成一条链说清了：先点明「小计」那个数本来就是它上面明细行攒出来的…」
   * 这轮学生**过程对、结论错**。整句剥离会把「对在哪一步」这段唯一有教学价值的内容一起删掉，
   * 学生只收到一句空的「不对」。改为只剥肯定语那个子句，解释保留。
   */
  it('只剥肯定语子句，同句的解释与下一步保留（子句级，不整句删）', () => {
    const reply = '对，这题答对了——你把两步连成一条链说清了：先点明「小计」本来就是上面明细行攒出来的，再往下推一步就得数偏大。不过最后那句结论把方向说反了，再想一遍：加总的方向是哪边？';
    const screened = stripAffirmationsOnFailedVerdict(reply);
    expect(screened.applied).toBe(true);
    expect(screened.reply).not.toContain('答对了');
    // 解释部分必须留下：这是学生已经做对的那一步
    expect(screened.reply).toContain('小计');
    expect(screened.reply).toContain('明细行');
    // 下一步动作也要留下
    expect(screened.reply).toContain('加总的方向');
  });

  it('整句就是肯定语时仍整句丢弃（无可保留内容，与旧行为一致）', () => {
    const screened = stripAffirmationsOnFailedVerdict('对，这题答对了。');
    expect(screened.stripped.length).toBe(1);
    // 剥完剩不下东西 → 保底放行原文（宁可话术不完美，也不能把一轮回复清空）
    expect(screened.applied).toBe(false);
  });
});

describe('#84 护栏接线（源码守卫）', () => {
  // 回复护栏已拆到 teaching-turn-reply-guards.ts（2026-11-27）；接线与实现分别落在两个文件，
  // 源码守卫合并读取，仍钉死「引擎调用了它 + 实现里保留了单列遥测」。
  const engineSource = [
    fs.readFileSync(path.join(__dirname, '..', 'teaching-turn-engine.ts'), 'utf-8'),
    fs.readFileSync(path.join(__dirname, '..', 'teaching-turn-reply-guards.ts'), 'utf-8'),
  ].join('\n');

  it('引擎在提交轮硬门之后接线后续回合护栏，并使用单列遥测类别', () => {
    expect(engineSource).toContain('shouldGuardReplyForFailedConcept');
    expect(engineSource).toContain("faultCategory: 'MODEL_AFFIRMATION_AFTER_FAILED_CHECKPOINT'");
    expect(engineSource).toContain('buildCheckpointCodeArbitration(');
    expect(engineSource).toContain('previousTeachingState.checkpointHistory');
  });

  it('2026-12-06 起默认关闭：只有显式传 true 才启用，且不碰带本回合裁决的回合', () => {
    expect(engineSource).toContain('failedConceptFollowupGuard === true');
    expect(engineSource).toContain('!judgedThisTurn');
  });
});
