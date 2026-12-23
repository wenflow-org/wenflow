/**
 * 执行日志时间列宽/溢出回归（2026-12-22 R16 走查）。
 * 旧实现 `.ex-c-time` 144px：1280 档实得约 155px，扣掉两侧内衬后内容区约 135px，
 * 放不下 19 字符 `YYYY-MM-DD HH:mm:ss`（12.5px 等宽实测 144.7px）→ 秒数末位被裁。
 * R10 已调到 184px（≤1365 档 td 内衬收到 10px）；R16 真实浏览器复测 1440/1366/1280/1024/
 * 768/390/1920/2560 均无溢出（文本右侧余量最小 19.3px）。这里锁住列宽预算与 nowrap/等宽契约，
 * 防止再被压回 144px。
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ExecLogsVueSource from '../ExecLogs.vue?raw';

const here = dirname(fileURLToPath(import.meta.url));
const ExecLogsSource = `${ExecLogsVueSource}\n${readFileSync(resolve(here, '../ExecLogs.css'), 'utf8')}`;

/** 12.5px 等宽下 19 字符时刻实测 144.7px（Chrome 1440 档，四舍五入 145）。 */
const TIME_TEXT_PX = 145;
const NARROW_PADDING_PX = 10;

describe('ExecLogs 时间列宽与溢出回归（R16）', () => {
  it('首列固定宽度 ≥184px：19 字符完整时刻 + 窄屏两侧 10px 内衬后仍留余量', () => {
    const m = /\.ex-c-time \{ width: (\d+)px; \}/.exec(ExecLogsSource);
    expect(m, '.ex-c-time 固定列宽缺失').not.toBeNull();
    const width = Number(m![1]);
    expect(width).toBeGreaterThanOrEqual(184);
    expect(width - NARROW_PADDING_PX * 2).toBeGreaterThanOrEqual(TIME_TEXT_PX + 8);
  });

  it('≤1365 档只把内衬收到 10px，不再收窄时间列（否则 19 字符会被裁）', () => {
    const start = ExecLogsSource.indexOf('@media (max-width: 1365px)');
    expect(start).toBeGreaterThan(-1);
    const media = ExecLogsSource.slice(start, ExecLogsSource.indexOf('\n}', start));
    expect(media).toContain('.exec-table td { padding-inline: 10px; }');
    expect(media).not.toContain('.ex-c-time');
  });

  it('时间文本单行不折行、等宽数字；完整时刻由列宽承载，不靠 overflow 裁切兜底', () => {
    const start = ExecLogsSource.indexOf('.exec-time {');
    expect(start).toBeGreaterThan(-1);
    const rule = ExecLogsSource.slice(start, ExecLogsSource.indexOf('}', start) + 1);
    expect(rule).toContain('white-space: nowrap;');
    expect(rule).toContain('font-variant-numeric: tabular-nums;');
    expect(rule).not.toContain('overflow: hidden');
    expect(rule).not.toContain('text-overflow: ellipsis');
    // 单元格渲染完整时刻（YYYY-MM-DD HH:mm:ss）并留完整值 tooltip；不截短、不折行
    expect(ExecLogsSource).toContain('{{ fmtTime(log.ts) }}');
    expect(ExecLogsSource).toContain(':title="fmtFull(log.ts)"');
  });
});
