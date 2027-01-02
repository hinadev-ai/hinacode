import { router, useNavigation } from "expo-router"
import { CommonActions } from "expo-router/react-navigation"
import { screensAbove } from "@/lib/thread-stack"
import type { ThreadTab } from "@/lib/thread-tabs"

export function useReturnToThread() {
  const navigation = useNavigation()
  return (threadId: string, tab?: ThreadTab) => {
    const routes = navigation.getState()?.routes ?? []
    const above = screensAbove(routes, threadId)
    if (above === null) return false
    if (tab !== undefined) {
      navigation.dispatch({ ...CommonActions.setParams({ tab }), source: routes.at(-1 - above)?.key })
    }
    if (above > 0) router.dismiss(above)
    return true
  }
}
