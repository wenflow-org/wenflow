import { describe, expect, it } from 'vitest'
import { appClockLabel } from '../appClock'

describe('appClockLabel', () => {
  it('同一 ISO 时刻按后端时区显示，而不是浏览器时区', () => {
    // 2026-12-19 16:30 UTC = Asia/Shanghai 次日 00:30 = UTC 当日 16:30
    expect(appClockLabel({ generatedAt: '2026-12-19T16:30:00.000Z', timeZone: 'Asia/Shanghai' })).toBe('00:30')
    expect(appClockLabel({ generatedAt: '2026-12-19T16:30:00.000Z', timeZone: 'UTC' })).toBe('16:30')
  })

  it('元数据缺失时退回当前时刻 HH:mm', () => {
    expect(appClockLabel(null, new Date('2026-12-20T03:05:00Z'))).toMatch(/^\d{2}:\d{2}$/)
  })
})
