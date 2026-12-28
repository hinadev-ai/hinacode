import { useNavigate } from "@tanstack/react-router"
import { useEffect, useRef } from "react"

export interface FollowDraft {
  readonly isShown: (threadId?: string) => boolean
  readonly navigate: ReturnType<typeof useNavigate>
}

export const useFollowDraft = (threadId: string): FollowDraft => {
  const navigate = useNavigate()
  const shown = useRef<string | null>(null)
  useEffect(() => {
    shown.current = threadId
    return () => {
      shown.current = null
    }
  }, [threadId])
  return { isShown: (id = threadId) => shown.current === id, navigate }
}
