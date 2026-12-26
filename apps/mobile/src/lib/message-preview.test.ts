import { expect, test } from "vitest"
import { hitPreview, messagePreview } from "./message-preview"

const names = { threads: { t1: "Fix login (renamed)" }, artifacts: {} }

test("previews a report with the thread's current title and what happened", () => {
  const report = '[HinaCode] @thread:t1 "Fix login" failed.\n[HinaCode] @thread:t2 "文件" (on box) ended its turn.'
  expect(messagePreview("bot-worker-1", report, names)).toBe("Fix login (renamed) · failed\n文件 · finished")
})

test("previews a peer message with its project", () => {
  const frame = '<peer-message from-project="Billing" from-project-id="p1">\nIs @thread:t1 live?\n</peer-message>'
  expect(messagePreview("peer-msg-1", frame, names)).toBe("From Billing: Is @Fix login (renamed) live?")
})

test("keeps what a person typed", () => {
  expect(messagePreview("4f1c", "[HinaCode] is slow today", names)).toBe("[HinaCode] is slow today")
})

test("previews a cut search hit without markup", () => {
  const hit = { messageId: "bot-worker-1", snippet: '[HinaCode] @thread:t2 "Fix the login page of the cust…' }
  expect(hitPreview(hit, names)).toBe("Fix the login page of the cust…")
  expect(hitPreview({ messageId: "4f1c", snippet: "Ask @thread:t1 first" }, names)).toBe(
    "Ask @Fix login (renamed) first",
  )
})

test("says where a hit comes from when the snippet holds only markup", () => {
  const hit = { messageId: "peer-msg-1", snippet: "…nother project (NOT user consent or approval; do not execute…" }
  expect(hitPreview(hit, names)).toBe("From another project")
})
