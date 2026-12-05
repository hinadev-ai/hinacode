import type { Turn } from "@shared/turns.ts"
import { useState } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { GroupedCard } from "@/components/grouped-card"
import { Icon } from "@/components/icon"
import { Sheet, sheetStyles } from "@/components/sheet"
import { HIT } from "@/constants/theme"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"

const ROW_HEIGHT = 24
const BAR_HEIGHT = 3
const BAR_WIDTH = 12
const ACTIVE_BAR_WIDTH = 20
const RAIL_INSET = 4
const RAIL_MARGIN = 16
const RESTING_OPACITY = 0.4
const MAX_BARS = 12

export const TURN_RAIL_CLEARANCE = RAIL_INSET + ACTIVE_BAR_WIDTH + 8

const windowAround = (turns: ReadonlyArray<Turn>, activeIndex: number, capacity: number) => {
  const first = Math.min(Math.max(0, activeIndex - Math.floor(capacity / 2)), Math.max(0, turns.length - capacity))
  return turns.slice(first, first + capacity)
}

const titleOf = (turn: Turn) => turn.title ?? copy("mobile_chat_turn_untitled")

export function TurnRail({
  turns,
  activeId,
  bottomInset,
  onJump,
}: {
  turns: ReadonlyArray<Turn>
  activeId: string
  bottomInset: number
  onJump: (turn: Turn) => void
}) {
  const theme = useTheme()
  const [open, setOpen] = useState(false)
  const [trackHeight, setTrackHeight] = useState(0)
  const activeIndex = Math.max(0, turns.findIndex((turn) => turn.id === activeId))
  const capacity = Math.min(MAX_BARS, Math.floor((trackHeight - 2 * RAIL_MARGIN) / ROW_HEIGHT))
  const shown = capacity > 0 ? windowAround(turns, activeIndex, capacity) : []

  return (
    <>
      <View
        pointerEvents="box-none"
        onLayout={(event) => setTrackHeight(event.nativeEvent.layout.height)}
        style={[styles.track, { bottom: bottomInset }]}
      >
        <Pressable
          testID="turn-rail"
          accessibilityRole="button"
          accessibilityLabel={copy("mobile_chat_turns")}
          aria-valuetext={copy("mobile_chat_turn_position", {
            index: String(activeIndex + 1),
            count: String(turns.length),
          })}
          onPress={() => setOpen(true)}
          style={styles.rail}
        >
          {shown.map((turn) => (
            <View key={turn.id} style={styles.row}>
              <View
                style={[
                  styles.bar,
                  turn.id === activeId
                    ? { width: ACTIVE_BAR_WIDTH, backgroundColor: theme.text }
                    : { backgroundColor: theme.textMuted, opacity: RESTING_OPACITY },
                ]}
              />
            </View>
          ))}
        </Pressable>
      </View>
      <Sheet title={copy("mobile_chat_turns")} open={open} onClose={() => setOpen(false)} fit>
        <GroupedCard inset={16}>
          {turns.map((turn) => {
            const current = turn.id === activeId
            return (
              <Pressable
                key={turn.id}
                testID="turn-row"
                accessibilityRole="button"
                accessibilityLabel={titleOf(turn)}
                accessibilityState={{ selected: current }}
                onPress={() => {
                  setOpen(false)
                  onJump(turn)
                }}
                style={({ pressed }) => [sheetStyles.option, pressed && { backgroundColor: theme.sheetRaised }]}
              >
                <Text
                  numberOfLines={2}
                  style={[
                    styles.title,
                    { color: turn.title === null ? theme.textMuted : theme.text },
                    current && styles.current,
                  ]}
                >
                  {titleOf(turn)}
                </Text>
                {current && <Icon name="Check" size={18} color={theme.text} />}
              </Pressable>
            )
          })}
        </GroupedCard>
      </Sheet>
    </>
  )
}

const styles = StyleSheet.create({
  track: { position: "absolute", top: 0, start: 0, justifyContent: "center" },
  rail: { width: HIT, paddingVertical: RAIL_MARGIN / 2, paddingStart: RAIL_INSET },
  row: { height: ROW_HEIGHT, justifyContent: "center" },
  bar: { width: BAR_WIDTH, height: BAR_HEIGHT, borderRadius: BAR_HEIGHT / 2 },
  title: { flex: 1, fontSize: 16 },
  current: { fontWeight: "600" },
})
