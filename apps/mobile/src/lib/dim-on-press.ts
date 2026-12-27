import type { PressableStateCallbackType, StyleProp, ViewStyle } from "react-native"
import { PRESSED_OPACITY } from "@/constants/motion"

export const dimOnPress =
  (style: StyleProp<ViewStyle>) =>
  ({ pressed }: PressableStateCallbackType): StyleProp<ViewStyle> => [style, pressed && { opacity: PRESSED_OPACITY }]
