import { useEffect, useState } from "react"
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Icon, type IconName } from "@/components/icon"
import { Button, IconButton } from "@/components/ui"
import { duration } from "@/constants/motion"
import { HIT, type Palette, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { motion } from "@/lib/motion"
import type { AlertKind } from "@/lib/thread-alerts"
import { useBanner } from "@/stores/banner"

type BannerKind = AlertKind | "reset"

export interface BannerNotice {
  readonly id: number
  readonly kind: BannerKind
  readonly title: string
  readonly body: string
  readonly onPress?: () => void
  readonly action?: { readonly label: string; readonly run: () => void }
}

const visibleMs: Record<BannerKind, number> = { completed: 4_000, needsInput: 10_000, failed: 10_000, reset: 8_000 }

const icons: Record<BannerKind, { name: IconName; color: keyof Palette }> = {
  completed: { name: "CheckCircle", color: "running" },
  needsInput: { name: "Warning", color: "attention" },
  failed: { name: "Warning", color: "danger" },
  reset: { name: "Refresh", color: "textMuted" },
}

const RISE = 16

export function Banner() {
  const insets = useSafeAreaInsets()
  const notice = useBanner((state) => state.notice)
  const dismiss = useBanner((state) => state.dismiss)
  return (
    <View
      style={[
        styles.layer,
        { paddingTop: insets.top + 8, paddingLeft: insets.left + 12, paddingRight: insets.right + 12 },
      ]}
    >
      {notice !== null && <Card key={notice.id} notice={notice} onDismiss={dismiss} />}
    </View>
  )
}

function Card({ notice, onDismiss }: { notice: BannerNotice; onDismiss: () => void }) {
  const theme = useTheme()
  const [pressed, setPressed] = useState(false)
  const [focused, setFocused] = useState(false)
  const held = pressed || focused
  const holdWhileFocused = { onFocus: () => setFocused(true), onBlur: () => setFocused(false) }
  const { kind, title, body, onPress, action } = notice
  const icon = icons[kind]

  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${title}. ${body}`)
  }, [title, body])

  useEffect(() => {
    if (held) return
    const timer = setTimeout(onDismiss, visibleMs[kind])
    return () => clearTimeout(timer)
  }, [held, kind, onDismiss])

  const after = (run: () => void) => () => {
    run()
    onDismiss()
  }

  return (
    <motion.View
      initial={{ opacity: 0, y: -RISE }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -RISE / 2, transition: { duration: duration.fast } }}
      style={[styles.card, { backgroundColor: theme.background, borderColor: theme.border }]}
    >
      <Pressable
        accessibilityRole={onPress === undefined ? undefined : "button"}
        accessibilityLabel={`${title}. ${body}`}
        onPress={onPress === undefined ? undefined : after(onPress)}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        {...holdWhileFocused}
        style={styles.content}
      >
        <Icon name={icon.name} size={20} color={theme[icon.color]} />
        <View style={styles.text}>
          <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>
            {title}
          </Text>
          <Text numberOfLines={2} style={[styles.body, { color: theme.textMuted }]}>
            {body}
          </Text>
        </View>
      </Pressable>
      {action !== undefined && (
        <Button
          label={action.label}
          onPress={after(action.run)}
          hitSlop={4}
          style={styles.action}
          {...holdWhileFocused}
        />
      )}
      <IconButton
        icon="Close"
        accessibilityLabel={copy("mobile_notify_dismiss")}
        onPress={onDismiss}
        {...holdWhileFocused}
      />
    </motion.View>
  )
}

const styles = StyleSheet.create({
  layer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 1000,
    alignItems: "center",
    pointerEvents: "box-none",
  },
  card: {
    width: "100%",
    maxWidth: 560,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingVertical: 6,
    paddingLeft: 12,
    paddingRight: 4,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.12)",
  },
  content: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, minHeight: HIT, paddingVertical: 4 },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 15, fontWeight: "600" },
  body: { fontSize: 14, lineHeight: 19 },
  action: { minHeight: 36, paddingHorizontal: 12 },
})
