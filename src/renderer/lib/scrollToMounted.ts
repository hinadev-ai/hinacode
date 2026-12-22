import type { LegendListRef } from "@legendapp/list/react"

const MOUNT_WAIT_FRAMES = 10

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

export async function scrollToMounted(
  list: LegendListRef,
  index: number,
  find: (viewport: HTMLElement) => HTMLElement | null | undefined,
  block: ScrollLogicalPosition,
) {
  await list.scrollToIndex({ index, viewPosition: 0.5, animated: false })
  for (let frame = 0; frame < MOUNT_WAIT_FRAMES; frame++) {
    const viewport: HTMLElement | null = list.getScrollableNode()
    const element = viewport === null ? null : find(viewport)
    if (element) {
      element.scrollIntoView({ block, behavior: "instant" })
      return element
    }
    await nextFrame()
  }
  return null
}
