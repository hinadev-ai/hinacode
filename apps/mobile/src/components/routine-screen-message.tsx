import { StyleSheet, View } from "react-native"
import type { IconName } from "@/components/icon"
import { EmptyState } from "@/components/ui"
import { useTheme } from "@/hooks/use-theme"

export function RoutineScreenMessage({ icon, title }: { icon: IconName; title: string }) {
  const theme = useTheme()
  return (
    <View style={[styles.screen, { backgroundColor: theme.background }]}>
      <EmptyState icon={icon} title={title} />
    </View>
  )
}

const styles = StyleSheet.create({
  screen: { flex: 1, justifyContent: "center" },
})
