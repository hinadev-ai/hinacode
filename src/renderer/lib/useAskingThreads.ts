import { useAtomValue } from "@effect/atom-react"
import { useShallow } from "zustand/react/shallow"
import { selectAskingThreads, useThreads } from "../stores/threads.ts"
import { askingItemsAtom } from "./rpc.ts"

export function useAskingThreads(): ReadonlySet<string> {
  const ids = useThreads(useShallow(selectAskingThreads(useAtomValue(askingItemsAtom))))
  return new Set(ids)
}
