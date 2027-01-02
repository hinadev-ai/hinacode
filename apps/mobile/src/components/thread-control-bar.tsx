import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native"
import Animated, { useReducedMotion } from "react-native-reanimated"
import { GlassFill, liquidGlass } from "@/components/glass"
import { Icon } from "@/components/icon"
import { cssEase, duration } from "@/constants/motion"
import { radius } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { selectionTap } from "@/lib/haptics"
import { barTabOf, barTabs, type ThreadTab } from "@/lib/thread-tabs"

const WRAP_PADDING = 12
const BAR_PADDING = 4
const TAB_WIDTH = 64
const TAB_HEIGHT = 48
const ICON_SIZE = 24

export function ThreadControlBar({
  tab,
  inProject,
  onSelect,
}: {
  tab: ThreadTab
  inProject: boolean
  onSelect: (tab: ThreadTab) => void
}) {
  const theme = useTheme()
  const reduced = useReducedMotion()
  const tabs = barTabs(inProject)
  const current = barTabOf(tab, inProject)
  const index = tabs.findIndex((item) => item.value === current)
  const room = useWindowDimensions().width - 2 * (WRAP_PADDING + BAR_PADDING)
  const width = Math.min(TAB_WIDTH, Math.floor(room / tabs.length))
  return (
    <View style={styles.wrap}>
      <View
        style={[
          styles.bar,
          liquidGlass ? styles.glass : [styles.solid, { backgroundColor: theme.card, borderColor: theme.border }],
        ]}
      >
        <GlassFill />
        <View accessibilityRole="tablist" accessibilityLabel={copy("mobile_thread_tabs")} style={styles.tabs}>
          <Animated.View
            pointerEvents="none"
            style={[
              styles.thumb,
              {
                width,
                backgroundColor: theme.card,
                borderColor: theme.border,
                opacity: index === -1 ? 0 : 1,
                transform: [{ translateX: Math.max(index, 0) * width }],
                transitionProperty: "transform",
                transitionDuration: reduced ? 0 : duration.base,
                transitionTimingFunction: cssEase.inOut,
              },
            ]}
          />
          {tabs.map((item) => {
            const selected = item.value === current
            return (
              <Pressable
                key={item.value}
                testID={`tab-${item.value}`}
                accessibilityRole="tab"
                accessibilityLabel={item.label}
                accessibilityState={{ selected }}
                aria-selected={selected}
                onPress={() => {
                  if (item.value !== tab) selectionTap()
                  onSelect(item.value)
                }}
                style={[styles.tab, { width }]}
              >
                <Icon name={item.icon} size={ICON_SIZE} color={selected ? theme.text : theme.textMuted} />
              </Pressable>
            )
          })}
        </View>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: WRAP_PADDING, paddingTop: 4, paddingBottom: 4, gap: 8, alignItems: "center" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    padding: BAR_PADDING,
    borderRadius: radius.full,
  },
  glass: { overflow: "hidden" },
  solid: { borderWidth: StyleSheet.hairlineWidth, boxShadow: "0 4px 16px rgba(0, 0, 0, 0.06)" },
  tabs: { flexDirection: "row" },
  tab: { height: TAB_HEIGHT, alignItems: "center", justifyContent: "center" },
  thumb: {
    position: "absolute",
    height: TAB_HEIGHT,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: "0 2px 6px rgba(0, 0, 0, 0.12)",
  },
})
