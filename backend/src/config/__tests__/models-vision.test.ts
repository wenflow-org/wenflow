/**
 * 视觉能力声明的注册表测试（#123）。
 *
 * 能力是**声明式**的（网关端点没有能力字段），所以这里锁三件事：
 *  1. 真实配置里平台默认模型与 VL 侧模型声明了 vision（issue 实测结论的回归锚）；
 *  2. 未声明/未知模型一律 false（保守拒绝，不猜）；
 *  3. parseLlmProvidersConfig 对 vision 的解析是显式布尔（true/false 解析、其他值忽略）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODEL_MAP, parseLlmProvidersConfig, reloadLlmProvidersIfChanged, supportsVision } from '../models.config';

/** 在临时注册表（含 vision 声明）下执行断言，结束后恢复真实目录。 */
function withVisionRegistry<T>(run: () => T): T {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'models-vision-'));
  const tmpConfig = path.join(tmpDir, 'llm-providers.json');
  fs.writeFileSync(tmpConfig, JSON.stringify({
    providers: {
      platform: {
        name: '平台',
        models: {
          'vision-yes': { tier: 'chat', vision: true },
          'vision-no': { tier: 'chat', vision: false },
          'vision-none': { tier: 'chat' },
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

describe('supportsVision（注册表声明是唯一事实源）', () => {
  it('注册表声明 vision: true 的模型才可用视觉', () => {
    withVisionRegistry(() => {
      expect(supportsVision('vision-yes')).toBe(true);
      expect(supportsVision('vision-no')).toBe(false);
      expect(supportsVision('vision-none')).toBe(false);
    });
  });

  it('未声明 / 未知 / 空值一律 false（保守拒绝，不猜能力）', () => {
    expect(supportsVision('deepseek-v4-pro')).toBe(false);
    expect(supportsVision('deepseek-v4-flash')).toBe(false);
    expect(supportsVision('deepseek-chat')).toBe(false);
    expect(supportsVision('gpt-4o')).toBe(false);
    expect(supportsVision('')).toBe(false);
    expect(supportsVision('   ')).toBe(false);
  });

  it('模型 id 两侧空白容错（与其它 registry 查询同口径）', () => {
    withVisionRegistry(() => {
      expect(supportsVision(' vision-yes ')).toBe(true);
    });
  });
});

describe('parseLlmProvidersConfig × vision', () => {
  const raw = JSON.stringify({
    providers: {
      platform: {
        name: '平台通道（继承）',
        models: {
          'vision-yes': { tier: 'chat', vision: true },
          'vision-no': { tier: 'chat', vision: false },
          'vision-none': { tier: 'chat' },
        },
      },
    },
  });

  it('true/false 解析为布尔；未声明则为 undefined（不落默认值）', () => {
    const snapshot = parseLlmProvidersConfig(raw);
    const models = (snapshot as unknown as { models: Array<{ id: string; vision?: boolean }> }).models;
    const byId = new Map(models.map((model) => [model.id, model]));
    expect(byId.get('vision-yes')?.vision).toBe(true);
    expect(byId.get('vision-no')?.vision).toBe(false);
    expect(byId.get('vision-none')?.vision).toBeUndefined();
  });

  it('真实配置里 MODEL_MAP 与 supportsVision 同源（读的是同一份注册表）', () => {
    const declared = Array.from(MODEL_MAP.values()).filter((model) => model.vision === true).map((model) => model.id);
    for (const id of declared) expect(supportsVision(id)).toBe(true);
    // 公开默认目录的官方现行模型：deepseek-flash 声明视觉；deepseek-v4-pro 不声明视觉（保守 false）
    expect(declared).toContain('deepseek-flash');
    expect(supportsVision('deepseek-flash')).toBe(true);
    expect(declared).not.toContain('deepseek-v4-pro');
    expect(supportsVision('deepseek-v4-pro')).toBe(false);
  });
});
