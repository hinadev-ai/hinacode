import { useEffect } from "react"
import { useUnseen } from "../stores/unseen.ts"

export function useMarkSeen(threadId: string) {
  useEffect(() => {
    const markSeen = () => useUnseen.getState().clear(threadId)
    markSeen()
    window.addEventListener("focus", markSeen)
    return () => window.removeEventListener("focus", markSeen)
  }, [threadId])
}
