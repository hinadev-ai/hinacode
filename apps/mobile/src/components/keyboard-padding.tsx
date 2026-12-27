import { type ReactNode, useState } from "react"
import { Platform, StyleSheet } from "react-native"
import Animated, { useReducedMotion } from "react-native-reanimated"
import { cssEase } from "@/constants/motion"
import { useKeyboard } from "@/hooks/use-keyboard"

const KEYBOARD_MS = Platform.OS === "ios" ? 420 : 220

// FIXME: KeyboardAvoidingView moves its content with a LayoutAnimation, and Fabric drops that animation for every view a commit touches meanwhile, which left the composer's focus ring behind.
export function KeyboardPadding({ top, children }: { top: number; children: ReactNode }) {
  const reduced = useReducedMotion()
  const keyboard = useKeyboard()
  const [bottom, setBottom] = useState(0)
  return (
    <Animated.View
      onLayout={({ nativeEvent: { layout } }) => setBottom(layout.y + layout.height)}
      style={[
        styles.fill,
        {
          paddingBottom: keyboard === undefined ? 0 : Math.max(0, top + bottom - keyboard.screenY),
          transitionProperty: "paddingBottom",
          transitionDuration: reduced ? 0 : KEYBOARD_MS,
          transitionTimingFunction: cssEase.drawer,
        },
      ]}
    >
      {children}
    </Animated.View>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })
