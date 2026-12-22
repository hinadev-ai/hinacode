export const onSharedClock = (node: Element | null) => {
  for (const animation of node?.getAnimations({ subtree: true }) ?? []) animation.startTime = 0
}
