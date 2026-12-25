import { useAtomMount } from "@effect/atom-react"
import { useFocusEffect } from "expo-router"
import { use } from "react"
import { HeldHistoriesContext } from "@/hooks/use-held-while-touched"
import { loadHistoryAtom, useMessages } from "@/stores/messages"

export function useWatchedHistory(threadId: string) {
  // FIXME: NativeTabs keeps a hidden tab mounted, so the transcript is watched only while the Threads tab shows.
  useFocusEffect(() => useMessages.getState().watch(threadId))
  useAtomMount(loadHistoryAtom(threadId))
  const live = useMessages((state) => state.byThread[threadId])
  return use(HeldHistoriesContext)?.[threadId] ?? live
}
