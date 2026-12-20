/**
 * P0 连续学习天数打架（2026-12-20）：/achievements/all 是成就卡连续天数的唯一来源。
 * Dashboard / 成就页 / 账户页三处都必须带浏览器 tz，与同页 streak.ts 的 localDateKey 同源；
 * 漏掉任何一处就会再次出现「页面 1 天 / 成就卡 2 天」。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, rel), 'utf8');

const VIEWS: Array<[string, string]> = [
  ['学习台 V2Dashboard.vue', '../V2Dashboard.vue'],
  ['成就页 V2Achievements.vue', '../V2Achievements.vue'],
  ['账户页 Profile.vue', '../../Profile.vue'],
];

describe('成就请求必须透传浏览器 tz（三处成就卡同源）', () => {
  for (const [name, rel] of VIEWS) {
    it(`${name}：/achievements/all 带 clientTimeZoneParams()`, () => {
      const src = read(rel);
      expect(src).toContain("import { clientTimeZoneParams } from '@/utils/clientTimeZone'");
      expect(src).toMatch(/request\.get\('\/achievements\/all',\s*\{\s*params:\s*clientTimeZoneParams\(\)\s*\}\)/);
      // 不允许还存在漏传 tz 的裸 /achievements/all 请求
      const bare = src.match(/request\.get\('\/achievements\/all'\)/g) ?? [];
      expect(bare).toHaveLength(0);
    });
  }
});
