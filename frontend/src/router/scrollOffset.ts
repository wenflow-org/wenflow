/**
 * PUB-10：公开页（首页/愿景）的吸顶导航会盖住直达 hash 锚点。
 * vue-router 对 { el } 只取元素原始位置（不认 CSS scroll-margin-top），
 * 这里按实际导航高度补 offset，落点在导航下缘 + 12px；与页内 scrollIntoView 落点一致。
 */
export function marketingNavOffset(): number {
  const nav = document.querySelector<HTMLElement>('.mknav');
  return (nav?.getBoundingClientRect().height || 0) + 12;
}
