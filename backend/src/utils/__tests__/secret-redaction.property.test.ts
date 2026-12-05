/**
 * secret-redaction 性质测试（fast-check）
 *
 * 这里守的是「凭据不泄露」的一般化性质，而不是某几个键名：
 *  - 名字像凭据的字段（*ApiKey / *Secret / *Token / *Password …，任意前后缀、分隔符、大小写），
 *    只要值非空就整体脱敏；
 *  - 文本脱敏幂等：脱敏一次的结果再脱敏不变；
 *  - 日志对象脱敏幂等、不抛错、结果可 JSON 序列化；
 *  - 响应脱敏后，密钥原文不出现在序列化结果的任何位置。
 */
import fc from 'fast-check';
import { preserveConfiguredSecret, redactLogValue, redactSecretText, toSecretSafeResponse } from '../secret-redaction';

// 命中 isSecretFieldName 的后缀规则：归一化（去非字母数字、转小写）后以这些词结尾
const secretFieldName = fc.tuple(
  fc.constantFrom('', 'user', 'profile', 'learner', 'mcp', 'healthCheck', 'platform'),
  fc.constantFrom('', '_', '-', '.', ' '),
  fc.constantFrom('ApiKey', 'apiSecret', 'SECRET', 'Password', 'token', 'Credential', 'signature', 'AccessKey'),
).map(([prefix, separator, suffix]) => `${prefix}${separator}${suffix}`);

// 从给定字符集里取字符拼成的字符串
const textOf = (chars: string, constraints: { minLength?: number; maxLength?: number }) =>
  fc.string({ unit: fc.constantFrom(...chars), ...constraints });

const anyJsonValue = fc.jsonValue();
const truthyValue = anyJsonValue.filter((value) => Boolean(value));

// 密钥用十六进制字符；其它字段的字符串用不含 0-9 a-f 的字母，保证密钥不会恰好是别的字段的子串
const secretText = textOf('0123456789abcdef', { minLength: 16, maxLength: 48 });
const harmlessText = textOf('pqwzyxPQWZYX汉语言文章', { maxLength: 24 });

describe('redactSecretText · 性质', () => {
  it('幂等：脱敏一次的结果再脱敏不变', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const once = redactSecretText(text);
        expect(redactSecretText(once)).toBe(once);
      }),
      { numRuns: 1000 },
    );
  });
});

describe('redactLogValue · 性质', () => {
  it('名字像凭据的字段：值原样参与判定，真值整体脱敏、假值原样保留', () => {
    fc.assert(
      fc.property(secretFieldName, truthyValue, (name, value) => {
        expect(redactLogValue({ [name]: value })).toEqual({ [name]: '[REDACTED]' });
      }),
      { numRuns: 300 },
    );
    // 注意：空白串是**真值**，会被脱敏（这与 preserveConfiguredSecret 的 trim 口径不同，
    // 是两处的既有差异，此处只记录脱敏侧的行为）
    fc.assert(
      fc.property(secretFieldName, fc.constantFrom('', null, undefined, 0, false), (name, value) => {
        expect(redactLogValue({ [name]: value })).toEqual({ [name]: value });
      }),
      { numRuns: 100 },
    );
    expect(redactLogValue({ ApiKey: '   ' })).toEqual({ ApiKey: '[REDACTED]' });
  });

  it('幂等：脱敏一次的结果再脱敏不变', () => {
    fc.assert(
      fc.property(anyJsonValue, (value) => {
        const once = redactLogValue(value);
        expect(redactLogValue(once)).toEqual(once);
      }),
      { numRuns: 500 },
    );
  });

  it('不抛错，且结果可 JSON 序列化并原样读回（按序列化口径比较）', () => {
    fc.assert(
      fc.property(anyJsonValue, (value) => {
        const once = redactLogValue(value) as unknown;
        // -0 经 JSON 往返会变 0，这是 JSON 本身的限制，与脱敏无关；比较时统一按序列化结果
        expect(JSON.stringify(JSON.parse(JSON.stringify(once)))).toBe(JSON.stringify(once));
      }),
      { numRuns: 500 },
    );
  });
});

describe('toSecretSafeResponse · 性质', () => {
  it('凭据字段清空并标记已配置，密钥原文不出现在序列化结果的任何位置', () => {
    fc.assert(
      fc.property(secretText, harmlessText, harmlessText, (apiKey, note, nestedName) => {
        const source = {
          apiKey,
          endpoint: `https://example.com/v1?key=${apiKey}`,
          note,
          config: { name: nestedName, apiKey },
        };
        const safe = toSecretSafeResponse(source);
        const serialized = JSON.stringify(safe);
        expect(safe.apiKey).toBe('');
        expect((safe as Record<string, unknown>).apiKeyConfigured).toBe(true);
        expect(serialized.includes(apiKey)).toBe(false);
      }),
      { numRuns: 300 },
    );
  });
});

describe('preserveConfiguredSecret · 性质', () => {
  const blankSecret = fc.constantFrom<string | undefined>(undefined, '', '   ');
  const filledSecret = fc.string({ minLength: 1, maxLength: 24 }).filter((text) => text.trim().length > 0);

  it('请求里密钥为空 → 沿用已有值；请求里带了密钥 → 用请求里的', () => {
    fc.assert(
      fc.property(blankSecret, filledSecret, harmlessText, (incomingKey, existingKey, name) => {
        const kept = preserveConfiguredSecret({ apiKey: incomingKey, name }, { apiKey: existingKey });
        expect(kept.apiKey).toBe(existingKey);
      }),
      { numRuns: 200 },
    );
    fc.assert(
      fc.property(filledSecret, filledSecret, harmlessText, (incomingKey, existingKey, name) => {
        const replaced = preserveConfiguredSecret({ apiKey: incomingKey, name }, { apiKey: existingKey });
        expect(replaced.apiKey).toBe(incomingKey);
      }),
      { numRuns: 200 },
    );
  });

  it('幂等：保留一次的结果再保留一次不变', () => {
    fc.assert(
      fc.property(fc.oneof(blankSecret, filledSecret), filledSecret, harmlessText, (incomingKey, existingKey, name) => {
        const once = preserveConfiguredSecret({ apiKey: incomingKey, name }, { apiKey: existingKey });
        expect(preserveConfiguredSecret(once, { apiKey: existingKey })).toEqual(once);
      }),
      { numRuns: 300 },
    );
  });
});
