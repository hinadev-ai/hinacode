import { threadTabOf } from "./thread-tabs"

interface Route {
  readonly name: string
  readonly params?: object
}

const showsThread = ({ name, params }: Route, id: string) =>
  name === "thread/[id]/index" && params !== undefined && "id" in params && params.id === id

export function screensAbove(routes: readonly Route[], threadId: string): number | null {
  const index = routes.findLastIndex((route) => showsThread(route, threadId))
  return index === -1 ? null : routes.length - 1 - index
}

export function chatOpenBelow(routes: readonly Route[], threadId: string, inProject: boolean): boolean {
  const params = routes.findLast((route) => showsThread(route, threadId))?.params
  if (params === undefined) return false
  const tab = "tab" in params && typeof params.tab === "string" ? params.tab : undefined
  return threadTabOf(tab, inProject) === "chat"
}
