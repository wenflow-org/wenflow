/**
 * profile-* 提示词面守卫（2026-12-09 字段收敛）。
 *
 * 三件事各自钉住一端：
 *  1. `emptyStateCopy` 退出模型输出（空态在调模型前短路，非空态按规则只能是 ""）；
 *  2. `stallRisk` 不再作为教学层的放缓阈值——判据归 predictedTone / toneDetail 语义；
 *  3. `profile-lesson-enrich` 的台账字段仍完整（reusableFoundations 只从课堂投影摘除，
 *     不从产出端删）。
 */
import { loadCoreFile } from '../core-file-loader';
import { compileCoreFile } from '../core-compiler';

function promptBody(skillId: string): string {
  const loaded = loadCoreFile(skillId);
  expect(loaded?.core).toBeDefined();
  const core = loaded!.core!;
  return compileCoreFile(core, { coreVersion: core.coreVersion }).body;
}

describe('profile-adaptive-copy：emptyStateCopy 退出模型输出', () => {
  const body = promptBody('profile-adaptive-copy');

  it('输出字段里不再声明 emptyStateCopy', () => {
    expect(body).not.toMatch(/- emptyStateCopy · string/);
  });

  it('也不再要求"字段必须出现、输出空字符串"', () => {
    expect(body).not.toMatch(/emptyStateCopy 字段必须出现/);
  });

  it('其余 7 个字段仍在（删的是死字段，不是整块）', () => {
    for (const field of ['headline', 'subtitle', 'todayActions', 'pathHint', 'nextStep', 'paceHint', 'warningCopy']) {
      expect(body).toContain(field);
    }
  });
});

describe('stallRisk：教学层判据归 predictedTone / toneDetail', () => {
  it('teaching-turn 不再用 stallRisk 数字做阈值', () => {
    const body = promptBody('teaching-turn');
    expect(body).not.toMatch(/stallRisk\s*≥\s*0\.\d/);
    expect(body).not.toMatch(/stallRisk\s*<\s*0\.\d/);
    // 但仍要能读 predictedTone / toneDetail
    expect(body).toMatch(/predictedTone/);
    expect(body).toMatch(/toneDetail/);
  });

  it('teaching-opening 同样不再用数字阈值', () => {
    const body = promptBody('teaching-opening');
    expect(body).not.toMatch(/stallRisk\s*≥\s*0\.\d/);
    expect(body).toMatch(/predictedTone/);
  });

  it('profile-learning-predict 仍输出 stallRisk，但声明它只做排序与统计', () => {
    const body = promptBody('profile-learning-predict');
    expect(body).toContain('stallRisk');
    expect(body).toMatch(/只做排序与统计|以 predictedTone/);
  });
});

describe('profile-lesson-enrich：台账字段不动（只从课堂投影摘除）', () => {
  const body = promptBody('profile-lesson-enrich');

  it('reusableFoundations 仍在产出端', () => {
    expect(body).toContain('reusableFoundations');
  });

  it('六个字段都在', () => {
    for (const field of [
      'conceptLedger', 'reusableFoundations', 'blockedFoundations',
      'transferSignals', 'recurringConfusions', 'knowledgeStateSummary',
    ]) {
      expect(body).toContain(field);
    }
  });
});
