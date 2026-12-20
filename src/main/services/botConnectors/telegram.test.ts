import { describe, expect, it } from "vitest"
import { parseUpdate } from "./telegram.ts"

const update = (text: string, type = "group") => ({
  update_id: 1,
  message: { message_id: 7, from: { id: 42, first_name: "Ada" }, chat: { id: -100, type }, text },
})

describe("parseUpdate", () => {
  it("takes a command addressed to the bot in a group, which privacy mode still delivers", () => {
    expect(parseUpdate(update("/ask@helper_bot check the deploy"), "helper_bot")?.text).toBe("check the deploy")
  })

  it("ignores a command addressed to another bot", () => {
    expect(parseUpdate(update("/ask@other_bot check the deploy"), "helper_bot")).toBeUndefined()
  })

  it("drops the command word in a private chat", () => {
    expect(parseUpdate(update("/ask fix the login test", "private"), "helper_bot")?.text).toBe("fix the login test")
    expect(parseUpdate(update("/start", "private"), "helper_bot")).toBeUndefined()
  })
})
