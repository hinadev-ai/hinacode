import * as Haptics from "expo-haptics"
import { Platform } from "react-native"

export function selectionTap() {
  if (Platform.OS === "web") return
  void Haptics.selectionAsync().catch(() => {})
}

export function impactLight() {
  if (Platform.OS === "web") return
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {})
}

export function notifySuccess() {
  if (Platform.OS === "web") return
  void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
}
