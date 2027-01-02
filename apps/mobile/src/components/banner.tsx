import { useEffect, useState } from "react"
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native"
import { GestureDetector, usePanGesture } from "react-native-gesture-handler"
import Animated, {
  cancelAnimation,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Icon, type IconName } from "@/components/icon"
import { Button, IconButton } from "@/components/ui"
import { duration, project, rubberband } from "@/constants/motion"
import { HIT, type Palette, radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { impactLight } from "@/lib/haptics"
import { motion } from "@/lib/motion"
import type { AlertKind } from "@/lib/thread-alerts"
import { useBanner } from "@/stores/banner"

type BannerKind = AlertKind | "reset" | "worktree"

export interface BannerNotice {
  readonly id: number
  readonly kind: BannerKind
  readonly title: string
  readonly body: string
  readonly onPress?: () => void
  readonly action?: { readonly label: string; readonly run: () => void }
}

const visibleMs: Record<BannerKind, number> = { completed: 4_000, needsInput: 10_000, failed: 10_000, reset: 8_000, worktree: 4_000 }

const icons: Record<BannerKind, { name: IconName; color: keyof Palette }> = {
  completed: { name: "CheckCircle", color: "running" },
  needsInput: { name: "Warning", color: "attention" },
  failed: { name: "Warning", color: "danger" },
  reset: { name: "Refresh", color: "textMuted" },
  worktree: { name: "Branch", color: "textMuted" },
}

const RISE = 16
const DISMISS_SHARE = 0.4
const DOWN_RESISTANCE = 24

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
      {notice !== null && (
        <Card key={notice.id} notice={notice} topInset={insets.top + 8} onDismiss={dismiss} />
      )}
    </View>
  )
}

function Card({
  notice,
  topInset,
  onDismiss,
}: {
  notice: BannerNotice
  topInset: number
  onDismiss: () => void
}) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const [pressed, setPressed] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dragging, setDragging] = useState(false)
  const held = pressed || focused || dragging
  const holdWhileFocused = { onFocus: () => setFocused(true), onBlur: () => setFocused(false) }
  const { kind, title, body, onPress, action } = notice
  const icon = icons[kind]
  const dragY = useSharedValue(0)
  const startY = useSharedValue(0)
  const cardHeight = useSharedValue(64)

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

  const drag = usePanGesture({
    activeOffsetY: [-10, 10],
    onActivate: () => {
      "worklet"
      cancelAnimation(dragY)
      startY.set(dragY.get())
      scheduleOnRN(setDragging, true)
    },
    onUpdate: (event) => {
      "worklet"
      const next = startY.get() + event.translationY
      dragY.set(next > 0 ? rubberband(next, DOWN_RESISTANCE) : next)
    },
    onDeactivate: (event) => {
      "worklet"
      const projected = dragY.get() + project(event.velocityY)
      if (!event.canceled && projected < -cardHeight.get() * DISMISS_SHARE) {
        if (reduced) {
          scheduleOnRN(onDismiss)
          return
        }
        const dismissY = -(cardHeight.get() + topInset + RISE)
        dragY.set(
          withSpring(
            dismissY,
            { duration: duration.base, dampingRatio: 1, velocity: event.velocityY, overshootClamping: true },
            (finished) => {
              if (finished) scheduleOnRN(onDismiss)
            },
          ),
        )
      } else {
        if (dragY.get() < 0) scheduleOnRN(impactLight)
        dragY.set(reduced ? 0 : withSpring(0, { duration: duration.sheet, dampingRatio: 0.8, velocity: event.velocityY }))
      }
    },
    onFinalize: () => {
      "worklet"
      scheduleOnRN(setDragging, false)
    },
  })

  const dragStyle = useAnimatedStyle(() => {
    const dismissY = -(cardHeight.get() + topInset + RISE)
    return {
      transform: [{ translateY: dragY.get() }],
      opacity: interpolate(dragY.get(), [dismissY, 0], [0, 1], Extrapolation.CLAMP),
    }
  })

  return (
    <motion.View
      initial={{ opacity: 0, y: -RISE }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -RISE / 2, transition: { duration: duration.fast } }}
      style={styles.slot}
    >
      <GestureDetector gesture={drag}>
        <Animated.View
          onLayout={(event) => {
            cardHeight.set(event.nativeEvent.layout.height)
          }}
          style={[styles.card, { backgroundColor: theme.background, borderColor: theme.border }, dragStyle]}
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
        </Animated.View>
      </GestureDetector>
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
  slot: { width: "100%", maxWidth: 560 },
  card: {
    width: "100%",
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
