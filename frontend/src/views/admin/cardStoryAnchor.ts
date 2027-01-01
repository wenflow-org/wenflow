/**
 * 故事池「学校锚点」元信息解析（SIM-13）。
 *
 * 卡详情接口里 story.schoolAnchor 实际是对象（textbook / examScope / schoolPace），
 * 旧代码直接当字符串渲染成胶囊：对象被 String() 成「[object Object]」，
 * 若后端偶尔回传 JSON 字符串则原样暴露引号/字段名、右缘被裁。
 * 这里统一解析成结构化键值并允许换行；非 JSON 文本保留原文。
 */
import { plainMathText } from './plainText'

const ANCHOR_LABEL: Record<string, string> = {
  textbook: '教材',
  examScope: '考试范围',
  schoolPace: '学校进度',
  course: '课程',
  school: '学校',
  major: '专业'
}

export interface StoryAnchorField {
  label: string
  value: string
}

function fieldsOfObject(obj: unknown): StoryAnchorField[] {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return []
  return Object.entries(obj as Record<string, unknown>)
    .filter(([, v]) => v != null && String(v).trim() !== '')
    .map(([k, v]) => ({ label: ANCHOR_LABEL[k] || k, value: plainMathText(String(v)) }))
}

/** 接受对象 / JSON 字符串 / 普通文本；空值返回空数组。 */
export function storyAnchorFields(s: { schoolAnchor?: unknown }): StoryAnchorField[] {
  const raw = s.schoolAnchor
  if (raw == null) return []
  if (typeof raw === 'object') return fieldsOfObject(raw)
  const text = String(raw).trim()
  if (!text) return []
  if (text.startsWith('{')) {
    try {
      const fields = fieldsOfObject(JSON.parse(text))
      if (fields.length) return fields
    } catch { /* 非 JSON：按原文展示 */ }
  }
  return [{ label: '学校锚点', value: plainMathText(text) }]
}
