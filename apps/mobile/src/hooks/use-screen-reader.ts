import { useSyncExternalStore } from "react"
import { AccessibilityInfo } from "react-native"

let enabled = false

const subscribe = (notify: () => void) => {
  const update = (next: boolean) => {
    enabled = next
    notify()
  }
  const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", update)
  void AccessibilityInfo.isScreenReaderEnabled().then(update)
  return () => subscription.remove()
}

export const useScreenReader = () => useSyncExternalStore(subscribe, () => enabled)
