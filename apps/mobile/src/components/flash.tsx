import { useEffect, useState } from "react"
import { type StyleProp, StyleSheet, type ViewStyle } from "react-native"
import Animated, { useReducedMotion } from "react-native-reanimated"
import { cssEase } from "@/constants/motion"
import { useTheme } from "@/hooks/use-theme"

const fadeOut = { from: { opacity: 1 }, to: { opacity: 0 } }

export function Flash({ style }: { style?: StyleProp<ViewStyle> }) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    if (!reduced) return
    const timer = setTimeout(() => setVisible(false), 2000)
    return () => clearTimeout(timer)
  }, [reduced])
  if (!visible) return null
  return (
    <Animated.View
      style={[
        styles.flash,
        { backgroundColor: theme.attentionBg },
        style,
        !reduced && {
          animationName: fadeOut,
          animationDuration: 1500,
          animationDelay: 500,
          animationFillMode: "forwards",
          animationTimingFunction: cssEase.out,
        },
      ]}
    />
  )
}

const styles = StyleSheet.create({
  flash: { ...StyleSheet.absoluteFill, pointerEvents: "none" },
})
