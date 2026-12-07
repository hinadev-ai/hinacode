import { useState } from "react"
import { Image, StyleSheet, Text, View } from "react-native"
import { useTheme } from "@/hooks/use-theme"

const avatarUrl = (login: string, size: number) =>
  `https://github.com/${encodeURIComponent(login)}.png?size=${Math.round(size * 3)}`

export function GitHubAvatar({ login, size = 20 }: { login: string; size?: number }) {
  const theme = useTheme()
  const [failed, setFailed] = useState(false)
  const shape = { width: size, height: size, borderRadius: size / 2 }
  if (failed)
    return (
      <View style={[styles.fallback, shape, { backgroundColor: theme.surface }]}>
        <Text style={{ color: theme.textMuted, fontSize: size * 0.5, fontWeight: "600" }}>
          {login.slice(0, 1).toUpperCase()}
        </Text>
      </View>
    )
  return (
    <Image
      source={{ uri: avatarUrl(login, size) }}
      accessibilityIgnoresInvertColors
      onError={() => setFailed(true)}
      style={[shape, { backgroundColor: theme.surface }]}
    />
  )
}

const styles = StyleSheet.create({
  fallback: { alignItems: "center", justifyContent: "center" },
})
