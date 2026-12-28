import { useEffect, useState } from "react"
import { Keyboard, type KeyboardMetrics, Platform } from "react-native"

const showEvent = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow"
const hideEvent = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide"

export function useKeyboard(): KeyboardMetrics | undefined {
  const [keyboard, setKeyboard] = useState<KeyboardMetrics>()
  useEffect(() => {
    const subscriptions = [
      Keyboard.addListener(showEvent, (event) => setKeyboard(event.endCoordinates)),
      Keyboard.addListener(hideEvent, () => setKeyboard(undefined)),
    ]
    return () => subscriptions.forEach((subscription) => subscription.remove())
  }, [])
  return keyboard
}
