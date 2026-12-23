/**
 * 用户侧 agent 日志 CSV 的 Excel 公式注入回归（与 admin/export.ts 的 csvCell 同口径）。
 * 导出的 model / error 等列来自调用日志；上游错误原文或模型名可能以 = + - @ 开头。
 */
import { buildAgentLogCsv } from '../agent-log-csv'

function rowValues(csv: string): { headers: string[]; first: string[] } {
  const [header, row] = csv.split('\r\n')
  return { headers: header.split(','), first: row.split(',') }
}

describe('buildAgentLogCsv — 公式注入中和', () => {
  it('以 = / @ 开头的文本单元格加单引号前缀，纯数字（含负数）保持原样', () => {
    const csv = buildAgentLogCsv([{
      id: 'acl_1',
      agentId: 'skill:teaching-turn',
      logSource: 'platform',
      groupCount: 1,
      success: true,
      durationMs: -5,
      tokensUsed: 10,
      model: '=1+1',
      error: '@SUM(A1:A2)',
      calledAt: '2026-11-05T02:03:04.000Z',
    }])
    const { headers, first } = rowValues(csv)
    const at = (name: string) => first[headers.indexOf(name)]
    expect(at('model')).toBe("'=1+1")
    expect(at('error')).toBe("'@SUM(A1:A2)")
    expect(at('durationMs')).toBe('-5')
    expect(at('id')).toBe('acl_1')
  })

  it('含逗号/引号的公式字段先加前缀再做 RFC 4180 引号转义（前缀在引号内会失效）', () => {
    const csv = buildAgentLogCsv([{
      id: 'acl_2',
      agentId: 'skill:teaching-turn',
      logSource: 'platform',
      groupCount: 1,
      success: false,
      durationMs: 1,
      tokensUsed: 0,
      model: '=HYPERLINK("http://evil","x")',
      error: '+cmd|" /C calc"!A0',
      calledAt: '2026-11-05T02:03:04.000Z',
    }])
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"",""x"")"')
    expect(csv).toContain(`"'+cmd|"" /C calc""!A0"`)
  })
})
