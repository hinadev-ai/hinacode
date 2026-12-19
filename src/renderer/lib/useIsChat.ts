import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { botProjectsAtom, projectsAtom } from "./rpc.ts"

export function useIsChat(projectId: string) {
  return AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []).some(
    (project) => project.id === projectId && project.kind !== "folder",
  )
}

export function useBotName(projectId: string | undefined) {
  return useAtomValue(botProjectsAtom).find((bot) => bot.id === projectId)?.name ?? null
}
