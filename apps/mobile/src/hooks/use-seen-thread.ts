import { useFocusEffect } from "expo-router"
import { AppState } from "react-native"
import { useUnseen } from "@/stores/unseen"

export function useSeenThread(threadId: string) {
  useFocusEffect(() => {
    useUnseen.getState().clear(threadId)
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") useUnseen.getState().clear(threadId)
    })
    return () => subscription.remove()
  })
}
