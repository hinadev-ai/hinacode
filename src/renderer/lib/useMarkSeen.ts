import { useEffect } from "react"
import { isCovered, useProjectPanels } from "../stores/projectPanels.ts"
import { useUnseen } from "../stores/unseen.ts"

export function useMarkSeen(threadId: string) {
  const covered = useProjectPanels((state) => isCovered(threadId, state))
  useEffect(() => {
    if (covered) return undefined
    const markSeen = () => useUnseen.getState().clear(threadId)
    markSeen()
    window.addEventListener("focus", markSeen)
    return () => window.removeEventListener("focus", markSeen)
  }, [threadId, covered])
}
