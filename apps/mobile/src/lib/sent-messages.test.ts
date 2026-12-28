import { describe, expect, it } from "vitest"
import { sentMessages } from "./sent-messages"

describe("sentMessages", () => {
  it("reports a message sent from here once, when it appears", () => {
    const sent = sentMessages()
    sent.add("mine")
    expect(sent.appearedIn(["old"])).toBe(false)
    expect(sent.appearedIn(["reply", "mine", "old"])).toBe(true)
    expect(sent.appearedIn(["reply", "mine", "old"])).toBe(false)
  })

  it("ignores messages that came from anywhere else", () => {
    const sent = sentMessages()
    expect(sent.appearedIn(["from-desktop", "old"])).toBe(false)
    sent.add("mine")
    expect(sent.appearedIn(["from-desktop", "old"])).toBe(false)
  })

  it("leaves a reader alone who scrolled after sending", () => {
    const sent = sentMessages()
    sent.add("queued")
    sent.clear()
    expect(sent.appearedIn(["queued", "old"])).toBe(false)
  })

  it("follows any of several waiting messages", () => {
    const sent = sentMessages()
    sent.add("first")
    sent.add("second")
    expect(sent.appearedIn(["first", "old"])).toBe(true)
    expect(sent.appearedIn(["second", "first", "old"])).toBe(true)
  })
})
