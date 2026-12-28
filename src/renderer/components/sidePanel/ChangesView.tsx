import { Virtualizer } from "@pierre/diffs/react"
import { type RefObject, useEffect, useRef, useState } from "react"
import type { Thread } from "../../../shared/domain.ts"
import { rootFontSize } from "../../lib/panelLayout.ts"
import { ThreadDiff } from "../ThreadDiff.tsx"

const SPLIT_MIN_WIDTH_REM = 40

function useFitsSplit(ref: RefObject<HTMLElement | null>) {
  const [fits, setFits] = useState<boolean | null>(null)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver(() => setFits(element.offsetWidth >= SPLIT_MIN_WIDTH_REM * rootFontSize()))
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref])
  return fits
}

export function ChangesView({ thread }: { thread: Thread }) {
  const panelRef = useRef<HTMLDivElement>(null)
  const fitsSplit = useFitsSplit(panelRef)

  return (
    <div ref={panelRef} className="flex min-h-0 flex-1 flex-col">
      <Virtualizer className="min-h-0 flex-1 scrollbar-gutter-stable overflow-y-auto">
        {fitsSplit !== null && <ThreadDiff thread={thread} fitsSplit={fitsSplit} />}
      </Virtualizer>
    </div>
  )
}
