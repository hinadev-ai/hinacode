import { AccessibilityInfo, Platform } from "react-native"

const reportsScreenReader = Platform.OS !== "web"

let on = reportsScreenReader
let changed = false

if (reportsScreenReader) {
  AccessibilityInfo.addEventListener("screenReaderChanged", (enabled) => {
    changed = true
    on = enabled
  })
  void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
    if (!changed) on = enabled
  })
}

export const screenReaderOn = () => on
