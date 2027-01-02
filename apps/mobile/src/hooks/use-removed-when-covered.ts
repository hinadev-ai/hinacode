import { useNavigation, useRoute } from "expo-router"
import { StackActions } from "expo-router/react-navigation"
import { useEffect } from "react"

// FIXME: iOS keeps a sheet or modal in front of every page opened above it, so it leaves the stack.
export function useRemovedWhenCovered() {
  const navigation = useNavigation()
  const { key } = useRoute()
  useEffect(
    () =>
      navigation.addListener("blur", () => {
        const state = navigation.getState()
        const covered = state?.routes.slice(0, state.index).some((route) => route.key === key)
        if (covered) navigation.dispatch({ ...StackActions.pop(1), source: key, target: state?.key })
      }),
    [navigation, key],
  )
}
