/** 2026-12-21：旧成就 iconUrl 存 emoji 时，前端 <img src> 会请求破图；读取路径必须清洗成 null。 */
import { renderableAchievementIconUrl } from '../achievement-compat'

describe('renderableAchievementIconUrl', () => {
  it('接受 http(s)、站内绝对路径与 data:image', () => {
    expect(renderableAchievementIconUrl('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png')
    expect(renderableAchievementIconUrl('http://example.com/a.png')).toBe('http://example.com/a.png')
    expect(renderableAchievementIconUrl('/legacy/a.png')).toBe('/legacy/a.png')
    expect(renderableAchievementIconUrl('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
  })
  it('拒绝 emoji 与其它非 URL 字符串（旧 icon 直接落库的现场）', () => {
    for (const legacy of ['🏆', '🎯', '🔥', '⭐️', 'achievement-icon']) {
      expect(renderableAchievementIconUrl(legacy)).toBeNull()
    }
  })
  it('空值 / 非字符串安全返回 null', () => {
    expect(renderableAchievementIconUrl(null)).toBeNull()
    expect(renderableAchievementIconUrl(undefined)).toBeNull()
    expect(renderableAchievementIconUrl('   ')).toBeNull()
    expect(renderableAchievementIconUrl(123)).toBeNull()
  })
})
