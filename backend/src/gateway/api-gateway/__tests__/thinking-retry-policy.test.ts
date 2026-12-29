import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canDisableThinking,
  disableThinkingForRetry,
  planThinkingRetryRequest,
  shouldDisableThinkingOnRetry,
  shouldRaiseThinkingBudgetOnRetry,
} from '../thinking-retry-policy';
import type { ChatRequest } from '../types';
import { reloadLlmProvidersIfChanged } from '../../../config/models.config';

/** 思考重试测试用的显式能力夹具：不依赖公开默认目录里恰好有哪些模型。 */
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-retry-'));
const tmpConfig = path.join(tmpDir, 'llm-providers.json');
const previousConfig = process.env.LLM_PROVIDERS_CONFIG;

beforeAll(() => {
  fs.writeFileSync(tmpConfig, JSON.stringify({
    providers: {
      platform: {
        name: '平台',
        models: {
          'flex-think': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: true,
            reasoningReserveTokens: 8192,
          },
          'fixed-think': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: false,
            reasoningReserveTokens: 8192,
          },
          'muse-ember-1.1': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: false,
            reasoningReserveTokens: 8192,
            maxOutputTokens: 131072,
          },
          'meta/muse-ember-1.1:free': {
            tier: 'reasoning',
            supportsThinking: true,
            canDisableThinking: false,
            reasoningReserveTokens: 16384,
            maxOutputTokens: 131072,
          },
        },
      },
    },
  }));
  process.env.LLM_PROVIDERS_CONFIG = tmpConfig;
  reloadLlmProvidersIfChanged(true);
});

afterAll(() => {
  if (previousConfig === undefined) delete process.env.LLM_PROVIDERS_CONFIG;
  else process.env.LLM_PROVIDERS_CONFIG = previousConfig;
  reloadLlmProvidersIfChanged(true);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function request(extra: Partial<ChatRequest> = {}): ChatRequest {
  return {
    messages: [{ role: 'user', content: 'hello' }],
    ...extra,
  };
}

describe('canDisableThinking（LP-5 能力声明）', () => {
  it('未声明 canDisableThinking 的模型 / 未登记模型 = 可以关思考（历史行为）', () => {
    expect(canDisableThinking('flex-think')).toBe(true);
    expect(canDisableThinking('unknown-model')).toBe(true);
    expect(canDisableThinking(undefined)).toBe(true);
    expect(canDisableThinking('')).toBe(true);
  });

  it('声明 canDisableThinking:false 的模型禁不掉思考', () => {
    for (const id of ['fixed-think', 'muse-ember-1.1', 'meta/muse-ember-1.1:free']) {
      expect(canDisableThinking(id)).toBe(false);
    }
  });
});

describe('思考重试的决策（LP-5）', () => {
  it('能关思考的模型：截断 / 只吐推理 / 超时错误重试仍关思考，不加预算', () => {
    for (const code of ['TRUNCATED_EMPTY_OUTPUT', 'TRUNCATED_OUTPUT', 'REASONING_ONLY_EMPTY_OUTPUT', 'ATTEMPT_TIMEOUT']) {
      expect(shouldDisableThinkingOnRetry(code, 'flex-think')).toBe(true);
      // 不传 modelId 的历史调用方仍按错误码判定（未知模型默认能关）
      expect(shouldDisableThinkingOnRetry(code)).toBe(true);
      expect(shouldRaiseThinkingBudgetOnRetry(code, 'flex-think')).toBe(false);
    }
    expect(shouldDisableThinkingOnRetry('RATE_LIMIT', 'flex-think')).toBe(false);
  });

  it('关不掉思考的模型：不再关思考；截断/只吐推理类改为加预算，超时类不调整', () => {
    for (const id of ['fixed-think', 'muse-ember-1.1', 'meta/muse-ember-1.1:free']) {
      for (const code of ['TRUNCATED_EMPTY_OUTPUT', 'TRUNCATED_OUTPUT', 'REASONING_ONLY_EMPTY_OUTPUT']) {
        expect(shouldDisableThinkingOnRetry(code, id)).toBe(false);
        expect(shouldRaiseThinkingBudgetOnRetry(code, id)).toBe(true);
      }
      expect(shouldDisableThinkingOnRetry('ATTEMPT_TIMEOUT', id)).toBe(false);
      expect(shouldRaiseThinkingBudgetOnRetry('ATTEMPT_TIMEOUT', id)).toBe(false);
      expect(shouldRaiseThinkingBudgetOnRetry('RATE_LIMIT', id)).toBe(false);
    }
  });

  it('disableThinkingForRetry 保持原语义：显式 disabled + 清 reasoning_effort', () => {
    const original = request({ reasoning_effort: 'high', max_tokens: 64 });
    const next = disableThinkingForRetry(original);
    expect(next.thinking).toEqual({ type: 'disabled' });
    expect(next.reasoning_effort).toBeUndefined();
    expect(next.max_tokens).toBe(64);
    expect(original.thinking).toBeUndefined();
  });
});

describe('planThinkingRetryRequest', () => {
  it('能关思考的模型：截断重试 = 关思考（不发预算调整）', () => {
    const original = request({ model: 'flex-think', max_tokens: 32, reasoning_effort: 'high' });
    const next = planThinkingRetryRequest('TRUNCATED_EMPTY_OUTPUT', original);
    expect(next.thinking).toEqual({ type: 'disabled' });
    expect(next.reasoning_effort).toBeUndefined();
    expect(next.max_tokens).toBe(32);
  });

  it('关不掉思考的模型：截断重试不关思考，max_tokens 追加一个 reasoningReserveTokens', () => {
    for (const id of ['muse-ember-1.1', 'fixed-think']) {
      const original = request({ max_tokens: 32 });
      const next = planThinkingRetryRequest('TRUNCATED_EMPTY_OUTPUT', original, { modelId: id });
      expect(next.thinking).toBeUndefined();
      expect(next.max_tokens).toBe(32 + 8192);
      // 不改动入参
      expect(original.max_tokens).toBe(32);
      expect(original.thinking).toBeUndefined();
    }
  });

  it('reserve=16384 的模型：32 + 16384', () => {
    const next = planThinkingRetryRequest('TRUNCATED_OUTPUT', request({ max_tokens: 32 }), {
      modelId: 'meta/muse-ember-1.1:free',
    });
    expect(next.thinking).toBeUndefined();
    expect(next.max_tokens).toBe(32 + 16384);
  });

  it('请求未带 max_tokens 时用路由 fallback 预算作为基线', () => {
    const next = planThinkingRetryRequest('TRUNCATED_EMPTY_OUTPUT', request(), {
      modelId: 'muse-ember-1.1',
      fallbackMaxTokens: 1000,
    });
    expect(next.max_tokens).toBe(1000 + 8192);
  });

  it('预算接近/达到硬上限时封顶到 maxOutputTokens - reserve 或保持不变', () => {
    // 120000 + 8192 = 128192 > 131072 - 8192 = 122880 → 封顶 122880（wire 由 policy 封到 131072）
    const nearCap = planThinkingRetryRequest('TRUNCATED_EMPTY_OUTPUT', request({ max_tokens: 120000 }), {
      modelId: 'muse-ember-1.1',
    });
    expect(nearCap.max_tokens).toBe(122880);
    // 已高于硬上限 - reserve：不可能再加出更多 wire 预算 → 保持原样
    const atCap = planThinkingRetryRequest('TRUNCATED_EMPTY_OUTPUT', request({ max_tokens: 130000 }), {
      modelId: 'muse-ember-1.1',
    });
    expect(atCap.max_tokens).toBe(130000);
  });

  it('ATTEMPT_TIMEOUT：关不掉思考的模型原样重试（不加预算、不发 disabled）', () => {
    const original = request({ max_tokens: 32 });
    const next = planThinkingRetryRequest('ATTEMPT_TIMEOUT', original, {
      modelId: 'muse-ember-1.1',
      fallbackMaxTokens: 128,
    });
    expect(next).toEqual(original);
  });

  it('非语义重试错误码不调整请求', () => {
    const original = request({ max_tokens: 32 });
    expect(planThinkingRetryRequest('RATE_LIMIT', original, { modelId: 'flex-think' })).toEqual(original);
  });

  it('未登记模型保持历史行为（关思考）', () => {
    const original = request({ max_tokens: 32 });
    const next = planThinkingRetryRequest('TRUNCATED_EMPTY_OUTPUT', original, { modelId: 'unknown-model' });
    expect(next.thinking).toEqual({ type: 'disabled' });
    expect(next.max_tokens).toBe(32);
  });
});
