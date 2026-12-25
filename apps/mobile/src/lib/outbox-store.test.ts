import { expect, it } from "vitest"
import type { OutboxMessage } from "@shared/outbox.ts"
import { makeOutboxStore } from "./outbox-store"

const fakeDisk = () => {
  const files = new Map<string, string>()
  const disk = {
    full: false,
    files,
    read: () => [...files.values()],
    write: (id: string, text: string) => {
      if (disk.full) throw new Error("No space left")
      files.set(id, text)
    },
    remove: (id: string) => void files.delete(id),
  }
  return disk
}

const message = (id: string): Omit<OutboxMessage, "seq"> => ({
  id,
  machine: "env-1",
  threadId: "t1",
  text: id,
  attachments: [],
  files: [{ name: "a.png", dataUrl: "data:image/png;base64,AAAA" }],
  workspace: null,
  steer: false,
  seen: null,
  reopen: false,
  status: { type: "waiting" },
})

it("keeps messages, files and order after the app restarts", async () => {
  const disk = fakeDisk()
  const before = makeOutboxStore(disk)
  await before.add(message("first"))
  await before.add(message("second"))

  const after = makeOutboxStore(disk)
  await after.add(message("third"))

  const stored = await after.list()
  expect(stored.map(({ id, seq }) => [id, seq])).toEqual([
    ["first", 1],
    ["second", 2],
    ["third", 3],
  ])
  expect(stored[0]!.files).toEqual(message("first").files)
})

it("refuses a message the disk could not keep", async () => {
  const disk = fakeDisk()
  const store = makeOutboxStore(disk)
  disk.full = true

  await expect(store.add(message("first"))).rejects.toThrow("No space left")
  expect(await store.list()).toEqual([])
})

it("deletes the file of a message that left the queue", async () => {
  const disk = fakeDisk()
  const store = makeOutboxStore(disk)
  await store.add(message("first"))

  await store.change("first", () => null)

  expect(disk.files.size).toBe(0)
  expect(await store.list()).toEqual([])
})
