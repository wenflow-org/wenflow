/**
 * 指标说明改为卡内文档流（2026-12-18 C-STATES-05）：
 * 旧版把 ⓘ 说明做成绝对定位浮层，1440/390 展开都会盖住相邻指标读数（本节学习压力被整块遮住）。
 * 现在：ⓘ 按钮仍钉在卡片右上角；说明正文改为卡片内文档流（不定位、不越出本卡），
 * 打开时卡片自己长高，不再遮挡邻居；390 的「本节表现」3 项另在评估页降为 2 列。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const raw = readFileSync(resolve(here, '../CompletionCard.vue'), 'utf8');
const source = raw.replace(/\s+/g, ' ');

describe('CompletionCard 指标说明：卡内展开、不遮挡相邻读数', () => {
  it('ⓘ 按钮仍钉在卡片右上角（不占行高）', () => {
    expect(source).toMatch(/\.metric-help__btn \{ position: absolute; top: 4px; right: 4px;/);
    expect(source).toContain('border-radius: 50%;');
  });

  it('说明正文走文档流，不再绝对定位成会盖住邻居的浮层', () => {
    const body = source.match(/\.metric-help__body \{[^}]*\}/)?.[0] ?? '';
    expect(body).toContain('margin: 8px 0 0;');
    expect(body).not.toContain('position: absolute');
    expect(body).not.toContain('z-index');
    expect(source).not.toContain('.metric-help { position: absolute');
    expect(source).not.toContain('55vw');
    expect(source).not.toContain('.metric-card:first-child .metric-help__body');
    expect(source).not.toContain('.metric-card:nth-child(odd) .metric-help__body');
  });

  it('模板把 metric-help 放在读数之后，展开内容在卡内下方撑高卡片', () => {
    for (const key of ['sessionMetricCards', 'longTermMetricCards']) {
      const start = raw.indexOf(`v-for="item in ${key}"`);
      const end = key === 'sessionMetricCards' ? raw.indexOf('v-for="item in longTermMetricCards"') : raw.length;
      const seg = raw.slice(start, end);
      expect(seg, key + ' 缺读数').toContain('class="metric-value"');
      expect(seg.indexOf('class="metric-help"'), key + ' 的说明应在读数之后').toBeGreaterThan(seg.indexOf('class="metric-value"'));
    }
  });
});
