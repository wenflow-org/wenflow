import { parsePlatformAliasOverrides } from '../platform-alias-overrides';

describe('parsePlatformAliasOverrides（平台别名覆盖唯一解析入口）', () => {
  it('解析三列并保留声明顺序', () => {
    expect(parsePlatformAliasOverrides({
      chatModels: JSON.stringify(['deepseek-chat', 'deepseek-reasoner']),
      reasoningModels: JSON.stringify(['deepseek-reasoner']),
      lightModels: JSON.stringify(['deepseek-chat']),
    })).toEqual({
      chat: ['deepseek-chat', 'deepseek-reasoner'],
      reasoning: ['deepseek-reasoner'],
      light: ['deepseek-chat'],
    });
  });

  it('非字符串成员被过滤（避免把数字/对象强转成模型 id）', () => {
    expect(parsePlatformAliasOverrides({
      chatModels: JSON.stringify(['deepseek-chat', 1, null, { id: 'x' }, 'deepseek-reasoner']),
    })).toEqual({ chat: ['deepseek-chat', 'deepseek-reasoner'], reasoning: [], light: [] });
  });

  it('坏 JSON / 非数组 / 空值均视为未覆盖，坏 JSON 可经回调告警', () => {
    const invalid: Array<{ column: string; raw: string }> = [];
    const parsed = parsePlatformAliasOverrides({
      chatModels: '{oops',
      reasoningModels: JSON.stringify({ not: 'array' }),
      lightModels: '   ',
    }, (column, raw) => invalid.push({ column, raw }));
    expect(parsed).toEqual({ chat: [], reasoning: [], light: [] });
    expect(invalid).toEqual([{ column: 'chatModels', raw: '{oops' }]);
  });

  it('空记录 / null 返回全空别名', () => {
    expect(parsePlatformAliasOverrides(null)).toEqual({ chat: [], reasoning: [], light: [] });
    expect(parsePlatformAliasOverrides(undefined)).toEqual({ chat: [], reasoning: [], light: [] });
  });
});
