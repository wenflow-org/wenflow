/**
 * 用户名规则回归（R14 /user/account 行内改名）：
 * 个人资料更新与注册统一为 trim 后 2–64 位、Unicode 字母/数字/_/-。
 * 修复前 PUT /users/me 只判非空（min(1)），单字符 a 会被接受。
 */
import { validateUsername, USERNAME_MAX_LENGTH } from '../username-policy';
import { userProfileBodySchema } from '../user-profile.schema';

function firstIssueMessage(input: unknown): string | undefined {
  const parsed = userProfileBodySchema.safeParse(input);
  return parsed.success ? undefined : parsed.error.issues[0]?.message;
}

describe('validateUsername：单点用户名规则', () => {
  it('空与纯空格 → 用户名不能为空（trim 后为空）', () => {
    expect(validateUsername('')).toBe('用户名不能为空');
    expect(validateUsername('   ')).toBe('用户名不能为空');
    expect(validateUsername('\t \n')).toBe('用户名不能为空');
  });

  it('单字符 a（含首尾空格）→ 至少 2 位；与注册 min(2) 对齐', () => {
    expect(validateUsername('a')).toBe('用户名至少 2 位');
    expect(validateUsername(' a ')).toBe('用户名至少 2 位');
    expect(validateUsername('张')).toBe('用户名至少 2 位');
  });

  it('合法：2 位、中文、字母数字下划线连字符、首尾空格 trim 后合法、恰好 64 位', () => {
    expect(validateUsername('ab')).toBeNull();
    expect(validateUsername('张三')).toBeNull();
    expect(validateUsername('alice_01-x')).toBeNull();
    expect(validateUsername('  alice_01-x  ')).toBeNull();
    expect(validateUsername('a'.repeat(USERNAME_MAX_LENGTH))).toBeNull();
  });

  it('超长：65 位被拒绝', () => {
    expect(validateUsername('a'.repeat(USERNAME_MAX_LENGTH + 1))).toBe('用户名最长 64 位');
  });

  it('非法字符：空格、标点、HTML、emoji 被拒绝', () => {
    expect(validateUsername('bad name')).toBe('用户名仅支持字母、数字、下划线和连字符');
    expect(validateUsername('<script>')).toBe('用户名仅支持字母、数字、下划线和连字符');
    expect(validateUsername('a@b')).toBe('用户名仅支持字母、数字、下划线和连字符');
    expect(validateUsername('ab😀')).toBe('用户名仅支持字母、数字、下划线和连字符');
  });
});

describe('PUT /users/me 请求体 schema：与 handler 同一份规则', () => {
  it('空、纯空格、a、超长、非法字符均校验失败，错误文案明确', () => {
    expect(firstIssueMessage({ name: '' })).toBe('用户名不能为空');
    expect(firstIssueMessage({ name: '   ' })).toBe('用户名不能为空');
    expect(firstIssueMessage({ name: 'a' })).toBe('用户名至少 2 位');
    expect(firstIssueMessage({ name: 'a'.repeat(65) })).toBe('用户名最长 64 位');
    expect(firstIssueMessage({ name: 'bad name' })).toBe('用户名仅支持字母、数字、下划线和连字符');
  });

  it('合法名字 trim 后通过，64 位通过', () => {
    const parsed = userProfileBodySchema.parse({ name: '  alice_01-x  ' });
    expect(parsed.name).toBe('alice_01-x');
    expect(userProfileBodySchema.parse({ name: 'a'.repeat(64) }).name).toHaveLength(64);
  });

  it('name 缺省仍允许（空体 PUT 不改名）；非字符串被拒绝', () => {
    expect(userProfileBodySchema.parse({}).name).toBeUndefined();
    expect(userProfileBodySchema.parse(undefined).name).toBeUndefined();
    expect(userProfileBodySchema.parse({ other: 1 }).name).toBeUndefined();
    expect(userProfileBodySchema.safeParse({ name: 123 }).success).toBe(false);
  });
});
