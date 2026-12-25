const easeOut = "cubic-bezier(0.23, 1, 0.32, 1)"
const DURATION_MS = 300

export function animateHeight(node: HTMLElement, change: () => void) {
  const from = node.getBoundingClientRect().height
  change()
  for (const animation of node.getAnimations()) animation.cancel()
  const to = node.getBoundingClientRect().height
  if (from === to || matchMedia("(prefers-reduced-motion: reduce)").matches) return
  node.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: DURATION_MS, easing: easeOut })
}
