import { Stack } from "expo-router"
import { useReducedMotion } from "react-native-reanimated"
import { largeTitle } from "@/components/glass"

export function TabStack({ title }: { title: string }) {
  const reduced = useReducedMotion()
  return (
    <Stack screenOptions={{ headerShadowVisible: false, animation: reduced ? "fade" : "default" }}>
      <Stack.Screen name="index" options={{ title, ...largeTitle }} />
    </Stack>
  )
}
