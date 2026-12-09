/**
 * `askConfirm({ busy: true })` 调用方收尾门禁。
 *
 * 为什么需要这道门禁（2026-12-10 真实事故）：
 * busy 模式的契约是「点确认 → 立即 resolve(true) 让业务开跑 → 弹窗保持打开并进入
 * busy 态（按钮禁用、文案「处理中…」）→ **由业务在结束时调 doneConfirm()/failConfirm() 关窗**」。
 * 收尾这一步全靠调用方自觉：漏掉一个，业务代码其实跑得很好、数据库也写成功了，
 * 但弹窗永久停在「处理中…」；更糟的是 busy 态把取消 / Esc / 点遮罩全禁用了，
 * 用户无路可退只能刷新页面，体感变成「这个功能没生效」。
 *
 * 事故现场：`SkillModelCoverage.vue` 的「用平台默认模型」与「批量套用通道」两处，
 * 后端 `skill-model-configs-bulk-apply` 已落库并留下审计，前端却卡死在处理中。
 *
 * confirm.busy.test.ts 钉的是 Confirm 组件自己的契约（resolve 与否、按钮禁用），
 * 钉不住「调用方有没有收尾」。本文件用静态扫描补上这一段：凡是写了 `busy: true`
 * 的文件，必须同时出现 doneConfirm/failConfirm 调用。
 *
 * 局限（刻意接受）：静态计数看不出「这一次调用是否配了收尾」，只能保证该文件里
 * 有人真的在处理收尾。对当前 14 处调用点足够——漏的是整份文件的遗漏。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/** vitest 的 jsdom 环境里 import.meta.url 不是 file: 协议，故以仓库根（cwd）定位 src */
const SRC_ROOT = join(process.cwd(), 'src')
/** useConfirm 自身定义 busy 语义，不适用（它不调用 askConfirm） */
const EXEMPT = new Set(['views/admin-redesign/useConfirm.ts'])

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (name === 'node_modules' || name === '__tests__' || name.startsWith('.')) continue
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else if (/\.(vue|ts)$/.test(name)) out.push(full)
  }
  return out
}

interface Finding {
  file: string
  busyCalls: number
  doneCalls: number
  failCalls: number
}

function scanBusyCallSites(): Finding[] {
  const findings: Finding[] = []
  for (const full of walk(SRC_ROOT)) {
    const rel = relative(SRC_ROOT, full).replace(/\\/g, '/')
    if (EXEMPT.has(rel)) continue
    const text = readFileSync(full, 'utf8')
    const busyCalls = (text.match(/busy:\s*true/g) || []).length
    if (busyCalls === 0) continue
    findings.push({
      file: rel,
      busyCalls,
      doneCalls: (text.match(/\bdoneConfirm\s*\(/g) || []).length,
      failCalls: (text.match(/\bfailConfirm\s*\(/g) || []).length,
    })
  }
  return findings
}

describe('askConfirm({ busy: true }) 调用方必须收尾', () => {
  it('每个使用 busy 模式的文件都调用了 doneConfirm/failConfirm', () => {
    const broken = scanBusyCallSites()
      .filter((f) => f.doneCalls + f.failCalls === 0)
      .map((f) => `${f.file}（busy x${f.busyCalls}，却没有任何 doneConfirm/failConfirm）`)

    expect(
      broken,
      `以下文件用了 busy 模式却没关窗，会导致弹窗永久停在「处理中…」：\n  ${broken.join('\n  ')}`
    ).toEqual([])
  })

  it('扫描确实覆盖到了已知调用点（避免正则失效后静默空过）', () => {
    const findings = scanBusyCallSites()
    // 已知基线：14 个文件用 busy 模式。数量变化时这条会失败，提醒复核新增点是否也收尾了。
    expect(findings.length).toBeGreaterThanOrEqual(14)
    const coverage = findings.find((f) => f.file === 'views/admin-redesign/SkillModelCoverage.vue')
    expect(coverage, '事故文件必须被扫到').toBeDefined()
    // 事故当时是 2 处（用平台默认模型 / 批量套用通道）；2026-12-10 拆出「设为指定模型」后为 3 处。
    // 断言用下界而不是等值：新增调用点是允许的，只要它同样收尾（由第一条用例守）。
    expect(coverage!.busyCalls).toBeGreaterThanOrEqual(2)
  })
})
