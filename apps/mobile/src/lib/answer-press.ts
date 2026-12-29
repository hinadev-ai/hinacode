import type { GestureResponderEvent } from "react-native"

interface Point {
  readonly x: number
  readonly y: number
}

const TAP_SLOP = 10
const NEXT_ANSWER_MS = 1000

export function createPressGate() {
  let from: Point | null = null
  let answeredAt = Number.NEGATIVE_INFINITY
  return {
    begin: (point: Point) => {
      from = point
    },
    accepts: (to: Point | null, now: number) => {
      const moved = from === null || to === null ? 0 : Math.hypot(to.x - from.x, to.y - from.y)
      from = null
      if (moved > TAP_SLOP || now - answeredAt < NEXT_ANSWER_MS) return false
      answeredAt = now
      return true
    },
  }
}

const gate = createPressGate()

const touchedAt = ({ nativeEvent: { pageX, pageY } }: GestureResponderEvent): Point | null =>
  Number.isFinite(pageX) && Number.isFinite(pageY) ? { x: pageX, y: pageY } : null

export const answerPress = (send: () => void) => ({
  onPressIn: (event: GestureResponderEvent) => {
    const point = touchedAt(event)
    if (point !== null) gate.begin(point)
  },
  onPress: (event: GestureResponderEvent) => {
    if (gate.accepts(touchedAt(event), Date.now())) send()
  },
})
