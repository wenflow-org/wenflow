/**
 * 严格校验激活基线门禁的纯函数单测。
 *
 * 判据本身（`resolveStrictSchemaActivation`）测在 skill-output-validator 侧；
 * 这里只测「基线对账与影响面播报」——它决定了漂移能不能被说人话地看见。
 */
import {
  diffStrictActivation,
  formatStrictActivationDrift,
  type StrictActivationInventory,
} from '../strict-activation';

const BASE: StrictActivationInventory = {
  'a-skill': { active: true, blocking: [] },
  'b-skill': { active: false, blocking: ['no-structured-declaration'] },
  'c-skill': { active: false, blocking: ['object-properties-unavailable:x'] },
};

describe('diffStrictActivation', () => {
  it('完全一致时零漂移', () => {
    expect(diffStrictActivation(BASE, JSON.parse(JSON.stringify(BASE)))).toEqual([]);
  });

  it('blocking 顺序不同不算漂移（集合语义）', () => {
    const current: StrictActivationInventory = {
      ...BASE,
      'c-skill': { active: false, blocking: ['object-properties-unavailable:x'] },
    };
    expect(diffStrictActivation(BASE, current)).toEqual([]);
  });

  it('宽容 → 严格 报 activated（风险方向）', () => {
    const current: StrictActivationInventory = {
      ...BASE,
      'b-skill': { active: true, blocking: [] },
    };
    const drift = diffStrictActivation(BASE, current);
    expect(drift).toHaveLength(1);
    expect(drift[0]).toMatchObject({ skillId: 'b-skill', kind: 'activated' });
    const lines = formatStrictActivationDrift(drift).join('\n');
    expect(lines).toContain('[激活]');
    expect(lines).toContain('开始触发整轮重试');
  });

  it('严格 → 宽容 报 deactivated，并带上阻塞项', () => {
    const current: StrictActivationInventory = {
      ...BASE,
      'a-skill': { active: false, blocking: ['no-structured-declaration'] },
    };
    const drift = diffStrictActivation(BASE, current);
    expect(drift[0]).toMatchObject({ skillId: 'a-skill', kind: 'deactivated' });
    expect(formatStrictActivationDrift(drift).join('\n')).toContain('no-structured-declaration');
  });

  it('同为宽容但阻塞项变化 → blocking-changed（也要看得见）', () => {
    const current: StrictActivationInventory = {
      ...BASE,
      'c-skill': { active: false, blocking: ['no-structured-declaration'] },
    };
    expect(diffStrictActivation(BASE, current)[0]).toMatchObject({ kind: 'blocking-changed' });
  });

  it('新增 / 移除 skill 都被报出', () => {
    const current: StrictActivationInventory = {
      'a-skill': BASE['a-skill'],
      'b-skill': BASE['b-skill'],
      'new-skill': { active: true, blocking: [] },
    };
    const drift = diffStrictActivation(BASE, current);
    expect(drift.map((item) => `${item.kind}:${item.skillId}`).sort()).toEqual([
      'added:new-skill',
      'removed:c-skill',
    ]);
  });
});
