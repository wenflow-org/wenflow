/**
 * 首页锚点平滑滚动（2026-11-28 起显式 scrollIntoView，不依赖全局 html smooth）。
 * 2026-12-20 P2：页脚「产品演示」改为本页 Hero 交互演示锚点 #demo（原 https://wenflow.org/ 是
 * 本站根地址，点它等同重载回首页；仓库无独立 Demo 路由/域名）。抽到 helper 守 HomeNext 行数基线。
 */
export function scrollToHow() {
  document.getElementById('how')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** 页脚「产品演示」→ 本页 Hero 交互演示（#demo）。真实锚点；不再外链回本站根。 */
export function scrollToDemo() {
  document.getElementById('demo')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}
