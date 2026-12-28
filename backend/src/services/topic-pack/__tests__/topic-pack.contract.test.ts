/**
 * 专题包契约纯函数单测：slug / scope 归一化 / 状态机 / 入口可用判定 / 归属键。
 * 全部不触 DB、不读盘，纯函数层。
 */
import {
  TOPIC_PACK_MATERIAL_LIMIT,
  TOPIC_SCOPE_ITEM_MAX_CHARS,
  TOPIC_SCOPE_MAX_ITEMS,
  checkStatusTransition,
  isEntryOpen,
  normalizeScopeList,
  normalizeSlug,
  scopeListFromColumn,
  scopeListToColumn,
  topicOwnerKey,
} from '../topic-pack.contract';

describe('topic-pack 契约', () => {
  describe('normalizeSlug', () => {
    it('接受小写字母/数字/连字符', () => {
      expect(normalizeSlug('linear-algebra')).toBe('linear-algebra');
      expect(normalizeSlug('pbl-2026')).toBe('pbl-2026');
      expect(normalizeSlug('abc')).toBe('abc');
    });

    it('大写自动转小写、去首尾空白', () => {
      expect(normalizeSlug('  Linear-Algebra  ')).toBe('linear-algebra');
    });

    it('拒绝非法形态', () => {
      expect(normalizeSlug('')).toBeNull();
      expect(normalizeSlug('ab')).toBeNull(); // 少于 3 位
      expect(normalizeSlug('-abc')).toBeNull();
      expect(normalizeSlug('abc-')).toBeNull();
      expect(normalizeSlug('a b c')).toBeNull();
      expect(normalizeSlug('中文')).toBeNull();
      expect(normalizeSlug('a_b')).toBeNull();
      expect(normalizeSlug('x'.repeat(65))).toBeNull();
    });
  });

  describe('normalizeScopeList', () => {
    it('去空白、去重保序、截断单条长度', () => {
      const long = 'a'.repeat(TOPIC_SCOPE_ITEM_MAX_CHARS + 50);
      const list = normalizeScopeList([' 二次函数 ', '三角', '三角', '', null, long]);
      expect(list[0]).toBe('二次函数');
      expect(list[1]).toBe('三角');
      expect(list.length).toBe(3);
      expect(list[2].length).toBe(TOPIC_SCOPE_ITEM_MAX_CHARS);
    });

    it('条目数上限', () => {
      const many = Array.from({ length: TOPIC_SCOPE_MAX_ITEMS + 5 }, (_, i) => `项${i}`);
      expect(normalizeScopeList(many).length).toBe(TOPIC_SCOPE_MAX_ITEMS);
    });

    it('非数组返回空列表（不等于声明为空）', () => {
      expect(normalizeScopeList(undefined)).toEqual([]);
      expect(normalizeScopeList('二次函数')).toEqual([]);
      expect(normalizeScopeList({ a: 1 })).toEqual([]);
    });
  });

  describe('scope 列读写', () => {
    it('空列表存 null，非空存 JSON', () => {
      expect(scopeListToColumn([])).toBeNull();
      expect(scopeListToColumn(['a'])).toBe('["a"]');
    });

    it('损坏的列值回落空列表而不抛', () => {
      expect(scopeListFromColumn(null)).toEqual([]);
      expect(scopeListFromColumn('not-json')).toEqual([]);
      expect(scopeListFromColumn('{"a":1}')).toEqual([]);
      expect(scopeListFromColumn('["a","b","a"]')).toEqual(['a', 'b']);
    });
  });

  describe('状态机', () => {
    it('允许的跃迁', () => {
      expect(checkStatusTransition('draft', 'active')).toBeNull();
      expect(checkStatusTransition('active', 'archived')).toBeNull();
      expect(checkStatusTransition('archived', 'draft')).toBeNull();
      expect(checkStatusTransition('active', 'active')).toBeNull();
    });

    it('禁止的跃迁返回原因', () => {
      expect(checkStatusTransition('archived', 'active')).toBeTruthy();
    });
  });

  describe('isEntryOpen', () => {
    it('必须 active 且开了入口', () => {
      expect(isEntryOpen({ status: 'active', entryEnabled: true })).toBe(true);
      expect(isEntryOpen({ status: 'active', entryEnabled: false })).toBe(false);
      expect(isEntryOpen({ status: 'draft', entryEnabled: true })).toBe(false);
      expect(isEntryOpen({ status: 'archived', entryEnabled: true })).toBe(false);
    });
  });

  describe('topicOwnerKey', () => {
    it('加前缀并清洗非法字符', () => {
      const key = topicOwnerKey('5f0c2b1e-1111-2222-3333-444455556666');
      expect(key).toBe('topic-5f0c2b1e-1111-2222-3333-444455556666');
      expect(topicOwnerKey('a/b\\c')).toBe('topic-a_b_c');
    });

    it('不会与账号/卡归属键混淆', () => {
      expect(topicOwnerKey('x').startsWith('topic-')).toBe(true);
      expect(topicOwnerKey('x').startsWith('card-')).toBe(false);
    });
  });

  it('单包资料池上限支持大型专题知识库（100 份，与在线 12 份投影窗口解耦）', () => {
    expect(TOPIC_PACK_MATERIAL_LIMIT).toBe(100);
  });
});
