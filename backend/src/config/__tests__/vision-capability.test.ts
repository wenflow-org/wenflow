/**
 * 「会带图」技能清单 + 保存绑定时的视觉提示（#123 验收③的保存面）。
 */
import {
  VISION_CONTEXT_SKILLS,
  buildVisionBindingWarning,
  skillCarriesVisionContext,
} from '../vision-capability';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { reloadLlmProvidersIfChanged } from '../models.config';

/** 在临时注册表（含 vision 声明）下执行断言，结束后恢复真实目录。 */
function withVisionRegistry<T>(run: () => T): T {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-capability-'));
  const tmpConfig = path.join(tmpDir, 'llm-providers.json');
  fs.writeFileSync(tmpConfig, JSON.stringify({
    providers: {
      platform: {
        name: '平台',
        models: {
          'vision-model': { tier: 'chat', vision: true },
          'plain-model': { tier: 'chat' },
        },
      },
    },
  }));
  const previous = process.env.LLM_PROVIDERS_CONFIG;
  process.env.LLM_PROVIDERS_CONFIG = tmpConfig;
  try {
    reloadLlmProvidersIfChanged(true);
    return run();
  } finally {
    if (previous === undefined) delete process.env.LLM_PROVIDERS_CONFIG;
    else process.env.LLM_PROVIDERS_CONFIG = previous;
    reloadLlmProvidersIfChanged(true);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('skillCarriesVisionContext', () => {
  it('三个带图技能在册：教师侧 + 学习者侧（learn/goal 模拟器）', () => {
    expect([...VISION_CONTEXT_SKILLS].sort()).toEqual([
      'simulation-goal-dialogue',
      'simulation-learn-turn',
      'teaching-turn',
    ]);
    expect(skillCarriesVisionContext('teaching-turn')).toBe(true);
    expect(skillCarriesVisionContext(' teaching-turn ')).toBe(true);
    expect(skillCarriesVisionContext('teaching-wrapup')).toBe(false);
    expect(skillCarriesVisionContext('')).toBe(false);
    expect(skillCarriesVisionContext(null)).toBe(false);
  });
});

describe('buildVisionBindingWarning（保存时的可见提示，不阻断）', () => {
  it('带图技能 + 未声明 vision 的模型 → 提示含技能、模型与实测命令', () => {
    const warning = buildVisionBindingWarning('teaching-turn', 'plain-model');
    expect(warning).toContain('teaching-turn');
    expect(warning).toContain('plain-model');
    expect(warning).toContain('vision:probe');
    expect(warning).toContain('vision');
  });

  it('带图技能 + 已声明 vision 的模型 → 无提示', () => {
    withVisionRegistry(() => {
      expect(buildVisionBindingWarning('teaching-turn', 'vision-model')).toBeNull();
      expect(buildVisionBindingWarning('simulation-learn-turn', 'vision-model')).toBeNull();
    });
  });

  it('不带图的技能 → 无提示（不打扰无关配置）', () => {
    expect(buildVisionBindingWarning('path-planning', 'plain-model')).toBeNull();
    expect(buildVisionBindingWarning('teaching-wrapup', 'some-unknown-model')).toBeNull();
  });

  it('生效模型未知（null）→ 不猜，不提', () => {
    expect(buildVisionBindingWarning('teaching-turn', null)).toBeNull();
  });
});
