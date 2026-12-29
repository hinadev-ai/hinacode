import { describe, expect, it } from "vitest"
import { createPressGate } from "./answer-press"

const button = { x: 200, y: 400 }

const press = (gate: ReturnType<typeof createPressGate>, at: number, to: { x: number; y: number } | null = button) => {
  gate.begin(button)
  return gate.accepts(to, at)
}

describe("createPressGate", () => {
  it("accepts a tap, even when the finger wobbles", () => {
    expect(press(createPressGate(), 0)).toBe(true)
    expect(press(createPressGate(), 0, { x: 205, y: 404 })).toBe(true)
  })

  it("refuses a swipe or a scroll that ends on the same button", () => {
    const gate = createPressGate()
    expect(press(gate, 0, { x: 220, y: 400 })).toBe(false)
    expect(press(gate, 0, { x: 200, y: 386 })).toBe(false)
    expect(press(gate, 0)).toBe(true)
  })

  it("refuses the second tap of a double tap, which can land on the next request", () => {
    const gate = createPressGate()
    expect(press(gate, 5_000)).toBe(true)
    expect(press(gate, 5_600)).toBe(false)
    expect(press(gate, 6_100)).toBe(true)
  })

  it("accepts a VoiceOver activation, which has no finger", () => {
    const gate = createPressGate()
    gate.begin(button)
    expect(gate.accepts(null, 0)).toBe(true)
  })
})
