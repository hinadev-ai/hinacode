import { expect, it } from "vitest"
import { accessToSend, trackAccessChange } from "./accessChanges.ts"

it("sends with the narrower mode while a change is on its way, and with the shown one after it", async () => {
  const thread = { id: "a", accessMode: "full" as const }
  let finish = () => {}
  const lost = trackAccessChange("a", "supervised", () => new Promise((resolve) => (finish = resolve)))
  expect(accessToSend(thread)).toBe("supervised")
  expect(accessToSend({ ...thread, id: "b" })).toBe("full")
  finish()
  await lost
  expect(accessToSend(thread)).toBe("full")

  const wider = trackAccessChange("a", "full", async () => {})
  expect(accessToSend({ ...thread, accessMode: "supervised" })).toBe("supervised")
  await wider
})
