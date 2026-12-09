/**
 * teaching-* 提示词「输出字段面」守卫（2026-12-09 字段收敛）。
 *
 * 这 9 个 teaching skill 的字段声明都写在 desc 散文里（不在 `properties`/`enumValues`），
 * 没有 schema 能挡住"模型被要求多填一个同义字段"。这组断言直接锁编译后的提示词正文，
 * 让「删掉的字段被顺手加回来」变成红灯。
 */
import { loadCoreFile } from '../core-file-loader';
import { compileCoreFile } from '../core-compiler';

function promptBody(skillId: string): string {
  const loaded = loadCoreFile(skillId);
  expect(loaded?.core).toBeDefined();
  const core = loaded!.core!;
  return compileCoreFile(core, { coreVersion: core.coreVersion }).body;
}

describe('teaching-turn：loadBasis 退出模型输出', () => {
  const body = promptBody('teaching-turn');

  it('提示词里不再要求 loadBasis（改为平台由 loadBand 派生）', () => {
    expect(body).not.toMatch(/loadBasis/);
  });

  it('loadBand 仍保留且要求只看文本语义', () => {
    expect(body).toMatch(/loadBand/);
    expect(body).toMatch(/unknown/);
  });
});

describe('teaching-turn：helpSeekingType 为三档强枚举', () => {
  const body = promptBody('teaching-turn');

  it('三档枚举值都写进提示词', () => {
    for (const value of ['instrumental', 'executive', 'avoidant']) {
      expect(body).toContain(value);
    }
  });

  it('不再按自由描述形式声明（string 版措辞必须消失）', () => {
    expect(body).not.toMatch(/helpSeekingType（string/);
  });
});

describe('teaching-wrapup：平台合成字段与自评 confidence 退出', () => {
  const body = promptBody('teaching-wrapup');

  it('summary 的 desc 里不再声明三个合成字段', () => {
    expect(body).not.toMatch(/knowledgeSummary（string/);
    expect(body).not.toMatch(/practiceAdvice（string/);
    expect(body).not.toMatch(/learningEvaluation（string/);
  });

  it('evaluation 不再要求模型给 confidence（平台默认 0.75）', () => {
    expect(body).not.toMatch(/confidence（number）/);
  });

  it('规则里仍保留"由后端合成"的禁止说明（口径不变）', () => {
    expect(body).toMatch(/由后端合成|不要输出/);
  });
});

describe('teaching-opening：mode 不再由模型回声', () => {
  const body = promptBody('teaching-opening');

  it('输出字段里没有 mode', () => {
    expect(body).not.toMatch(/- mode · enum/);
  });
});

describe('teaching-retention-probe：补上 derivation 推导留痕', () => {
  const body = promptBody('teaching-retention-probe');

  it('声明 derivation，并要求先解一遍再填答案键', () => {
    expect(body).toMatch(/derivation/);
    expect(body).toMatch(/correctOptionIds/);
    expect(body).toMatch(/1–2 句|1-2 句/);
  });

  it('明确 derivation 只留痕、不下发', () => {
    expect(body).toMatch(/只供平台留痕|不下发/);
  });
});
