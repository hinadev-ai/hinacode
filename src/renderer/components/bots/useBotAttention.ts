import { useAtomValue } from "@effect/atom-react"
import { useShallow } from "zustand/react/shallow"
import { needsAttention, rowState } from "../../../shared/threadStatus.ts"
import { askingBotsAtom, botProjectsAtom } from "../../lib/rpc.ts"
import { useNow } from "../../lib/useNow.ts"
import { useBackgroundTasks } from "../../stores/backgroundTasks.ts"
import { selectAwakeThreads, useThreads } from "../../stores/threads.ts"
import { useUnseen } from "../../stores/unseen.ts"

export function useBotAttention() {
  const bots = new Set(useAtomValue(botProjectsAtom).map((bot) => bot.id))
  const asking = useAtomValue(askingBotsAtom)
  const unseen = useUnseen((state) => state.byThreadId)
  const background = useBackgroundTasks((state) => state.byThreadId)
  const now = useNow()
  return useThreads(
    useShallow((state) => {
      if (bots.size === 0) return asking
      const attention = new Set(asking)
      for (const thread of selectAwakeThreads(now)(state)) {
        if (!bots.has(thread.projectId) || thread.settledAt !== null) continue
        if (needsAttention(rowState(thread.status, !!background[thread.id]?.length, unseen[thread.id], undefined)))
          attention.add(thread.projectId)
      }
      return attention
    }),
  )
}
