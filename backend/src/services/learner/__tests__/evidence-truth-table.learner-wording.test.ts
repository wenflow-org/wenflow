import { BLOCKED_REASON_MESSAGES, deriveEvidenceTruthTable } from '../evidence-truth-table';

const FORBIDDEN = /truthCard|待审校|待证据|待复核|试教|延迟探针|保持探针|迁移证据/i;

describe('R19 证据真值表：学员可见文案不泄露内部字段/审校态', () => {
  it('全部 blocked reason 文案都是学员能理解的话，不含 truthCard/待审校/待证据 等内部词', () => {
    for (const [code, message] of Object.entries(BLOCKED_REASON_MESSAGES)) {
      expect({ code, ok: !FORBIDDEN.test(message) }).toEqual({ code, ok: true });
      expect(message.length).toBeGreaterThan(4);
    }
    expect(BLOCKED_REASON_MESSAGES['evidence-unavailable']).toContain('未记为没学会');
  });

  it('R19 实测场景（draft truthCard、无 transfer 行）：判定仍为 0/2（评分语义不变），但文案无内部词', () => {
    const table = deriveEvidenceTruthTable({
      rows: [],
      kcs: [
        { kcId: 'kc-1a', kcName: '四类知识按内容对象与习得方式区分', truthCardSourceStatus: 'draft' },
        { kcId: 'kc-1b', kcName: '认知层级按目标动词与对象复杂度判定', truthCardSourceStatus: 'draft' },
      ],
      scope: { userId: 'u1', pathId: 'p1', sessionId: 's1' },
    });
    // 判定语义不变：draft truthCard 下 covered/independent/learned/mastered 仍全 0
    expect(table.totals).toMatchObject({ totalKcs: 2, covered: 0, independent: 0, learned: 0, mastered: 0 });
    expect(table.blockedReasons.map((r) => r.code)).toEqual(['no-transfer-evidence', 'truthcard-not-verified']);
    // 但学员可见文案（message/note）不再出现 truthCard/待审校/待证据（code 仅机器内部用，不下发到界面）
    const learnerText = table.blockedReasons.map((r) => r.message).join('\n') + '\n' + table.note;
    expect(learnerText).not.toMatch(FORBIDDEN);
    expect(table.note).toContain('练习作答');
  });
});