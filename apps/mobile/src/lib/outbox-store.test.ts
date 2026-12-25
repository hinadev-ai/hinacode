import { expect, it, vi } from "vitest"
import type { OutboxMessage } from "@shared/outbox.ts"
import { cameBack, makeOutboxStore } from "./outbox-store"

const fakeDisk = () => {
  const files = new Map<string, string>()
  const disk = {
    full: false,
    files,
    list: () => [...files.keys()].filter((name) => !name.endsWith(".damaged")),
    read: (name: string) => files.get(name) ?? "",
    setAside: (name: string) => {
      files.set(`${name}.damaged`, files.get(name) ?? "")
      files.delete(name)
    },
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
  access: "full",
  stop: null,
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

it("keeps loading and saving messages when one file is damaged", async () => {
  const disk = fakeDisk()
  await makeOutboxStore(disk).add(message("first"))
  disk.files.set("empty", "")
  disk.files.set("cut", '{"id":"cut","seq":')
  const logged = vi.spyOn(console, "error").mockImplementation(() => {})

  const store = makeOutboxStore(disk)
  await store.add(message("second"))

  expect((await store.list()).map(({ id }) => id)).toEqual(["first", "second"])
  expect([...disk.files.keys()].sort()).toEqual(["cut.damaged", "empty.damaged", "first", "second"])
  expect(JSON.stringify(logged.mock.calls)).not.toContain("seq")
  logged.mockRestore()
})

it("leaves a file it cannot read in place", async () => {
  const disk = fakeDisk()
  const logged = vi.spyOn(console, "error").mockImplementation(() => {})
  disk.files.set("locked", "{}")
  const read = vi.spyOn(disk, "read").mockImplementation(() => {
    throw new Error("The file is locked")
  })
  expect(await makeOutboxStore(disk).list()).toEqual([])
  expect([...disk.files.keys()]).toEqual(["locked"])
  read.mockRestore()
  logged.mockRestore()
})

it("wakes a machine when it connects and when it says which machine it is", () => {
  const away = { id: "s", environmentId: null, status: "connecting" as const }
  const connected = { ...away, status: "connected" as const }
  const known = { ...connected, environmentId: "laptop" }
  expect(cameBack([connected], [away])).toEqual([connected])
  expect(cameBack([known], [connected])).toEqual([known])
  expect(cameBack([known], [known])).toEqual([])
  expect(cameBack([away], [connected])).toEqual([])
})
