import { describe, expect, it } from 'vitest'
import { appClockLabel, appTimeZoneLabel, appTimeZoneNote, formatAppDateTime } from '../appClock'
import { getServerTimeZone, resetServerTimeZoneForTest, setServerTimeZone } from '@/utils/serverClock'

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

describe('管理端统一绝对时间与可见时区标注（2026-12-21）', () => {
  it('formatAppDateTime 按应用时区显示 YYYY-MM-DD HH:mm(:ss)，不随浏览器时区变', () => {
    // 2026-12-20 18:15:05 UTC = 上海次日 02:15:05 / 洛杉矶 12-20 10:15:05
    expect(formatAppDateTime('2026-12-20T18:15:05.000Z', { timeZone: 'Asia/Shanghai', seconds: true })).toBe('2026-12-21 02:15:05')
    expect(formatAppDateTime('2026-12-20T18:15:05.000Z', { timeZone: 'America/Los_Angeles', seconds: true })).toBe('2026-12-20 10:15:05')
    expect(formatAppDateTime('2026-12-20T18:15:05.000Z', { timeZone: 'Asia/Shanghai' })).toBe('2026-12-21 02:15')
  })
  it('appTimeZoneLabel / Note 给出可读时区名与 UTC 偏移', () => {
    expect(appTimeZoneLabel('Asia/Shanghai', new Date('2026-12-21T12:00:00Z'))).toBe('北京时间（UTC+8）')
    expect(appTimeZoneLabel('UTC', new Date('2026-12-21T12:00:00Z'))).toBe('UTC（UTC+0）')
    expect(appTimeZoneNote('Asia/Shanghai', new Date('2026-12-21T12:00:00Z'))).toBe('时间口径：北京时间（UTC+8）')
  })
  it('setServerTimeZone 接受合法 IANA 时区、忽略非法值；formatAppDateTime 默认使用它', () => {
    resetServerTimeZoneForTest()
    expect(getServerTimeZone()).toBe('Asia/Shanghai')
    setServerTimeZone('America/Los_Angeles')
    expect(getServerTimeZone()).toBe('America/Los_Angeles')
    expect(formatAppDateTime('2026-12-20T18:15:05.000Z', { seconds: true })).toBe('2026-12-20 10:15:05')
    setServerTimeZone('not/a-zone')
    expect(getServerTimeZone()).toBe('America/Los_Angeles')
    resetServerTimeZoneForTest()
  })
})
