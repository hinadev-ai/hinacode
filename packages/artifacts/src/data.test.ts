import { fork } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, onTestFinished, test } from "vitest"
import { MAX_DATA_BYTES, MAX_DATA_NAME_LENGTH, MAX_DATA_VALUE_BYTES } from "./data.ts"
import { ArtifactDataConflictError, ArtifactError, openArtifactStore } from "./store.ts"

const minutes = () => {
  let minute = 0
  return () => new Date(Date.UTC(2026, 11, 4, 9, minute++))
}

const openTemporaryStore = () => {
  const root = mkdtempSync(join(tmpdir(), "hinacode-artifacts-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return openArtifactStore(root, { now: minutes() })
}

const publishPage = async (store: ReturnType<typeof openArtifactStore>) =>
  store.publish({ title: "Poll", files: [{ path: "index.html", content: "<!doctype html>" }] })

const text = (bytes: number) => ({ text: "x".repeat(bytes - '{"text":""}'.length) })

const dataFile = (store: ReturnType<typeof openArtifactStore>, id: string) => join(store.root, id, "data.json")

describe("artifact data", () => {
  test("sets a record and reads it back", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)

    const record = await store.writeData(id, { collection: "votes", key: "developer", value: { choice: "b" } })

    const expected = {
      collection: "votes",
      key: "developer",
      version: 1,
      value: { choice: "b" },
      updatedAt: "2026-12-04T09:01:00.000Z",
    }
    expect(record).toEqual(expected)
    expect(await store.readData(id)).toEqual([expected])
  })

  test("filters reads by collection and key", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    await store.writeData(id, { collection: "votes", key: "a", value: { choice: "a" } })
    await store.writeData(id, { collection: "votes", key: "b", value: { choice: "b" } })
    await store.writeData(id, { collection: "status", key: "a", value: { text: "open" } })

    const names = async (filter?: { collection?: string; key?: string }) =>
      (await store.readData(id, filter)).map(({ collection, key }) => `${collection}/${key}`)
    expect(await names()).toEqual(["votes/a", "votes/b", "status/a"])
    expect(await names({ collection: "votes" })).toEqual(["votes/a", "votes/b"])
    expect(await names({ collection: "votes", key: "b" })).toEqual(["votes/b"])
    expect(await names({ key: "a" })).toEqual(["votes/a", "status/a"])
    expect(await names({ collection: "missing" })).toEqual([])
  })

  test("counts versions per record and starts again after a removal", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    await store.writeData(id, { collection: "votes", key: "developer", value: { choice: "a" } })
    const second = await store.writeData(id, { collection: "votes", key: "developer", value: { choice: "b" } })
    expect(second?.version).toBe(2)

    expect(await store.writeData(id, { collection: "votes", key: "developer", remove: true })).toBeNull()
    expect(await store.readData(id)).toEqual([])
    const again = await store.writeData(id, { collection: "votes", key: "developer", value: { choice: "c" } })
    expect(again?.version).toBe(1)
  })

  test("writes only when ifVersion matches, and 0 means absent", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    const created = await store.writeData(id, { collection: "tally", key: "b", value: { count: 1 }, ifVersion: 0 })
    expect(created?.version).toBe(1)

    const conflict = await store
      .writeData(id, { collection: "tally", key: "b", value: { count: 2 }, ifVersion: 0 })
      .catch((error: unknown) => error)
    expect(conflict).toBeInstanceOf(ArtifactDataConflictError)
    expect(conflict).toBeInstanceOf(ArtifactError)
    expect((conflict as ArtifactDataConflictError).current).toEqual(created)

    const updated = await store.writeData(id, { collection: "tally", key: "b", value: { count: 2 }, ifVersion: 1 })
    expect(updated).toMatchObject({ version: 2, value: { count: 2 } })

    const missing = await store
      .writeData(id, { collection: "tally", key: "c", value: { count: 1 }, ifVersion: 1 })
      .catch((error: unknown) => error)
    expect((missing as ArtifactDataConflictError).current).toBeNull()

    await expect(store.writeData(id, { collection: "tally", key: "b", remove: true, ifVersion: 1 })).rejects.toThrow(
      ArtifactDataConflictError,
    )
    expect(await store.readData(id, { collection: "tally" })).toEqual([updated])
  })

  test("leaves the file and the version alone when the value is unchanged", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    const first = await store.writeData(id, { collection: "votes", key: "developer", value: { a: 1, b: [1, 2] } })
    const before = statSync(dataFile(store, id))

    const same = await store.writeData(id, { collection: "votes", key: "developer", value: { b: [1, 2], a: 1 } })

    expect(same).toEqual(first)
    const after = statSync(dataFile(store, id))
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs])
  })

  test("removes a missing record without complaint", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)

    expect(await store.writeData(id, { collection: "votes", key: "nobody", remove: true })).toBeNull()
    expect(await store.readData(id)).toEqual([])
  })

  test("stores the JSON form of a value and refuses one that is not JSON", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)

    const record = await store.writeData(id, {
      collection: "votes",
      key: "developer",
      value: { at: new Date(Date.UTC(2026, 11, 4)), skipped: undefined },
    })
    expect(record?.value).toEqual({ at: "2026-12-04T00:00:00.000Z" })

    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    await expect(store.writeData(id, { collection: "votes", key: "cycle", value: cycle })).rejects.toThrow(
      ArtifactError,
    )
    await expect(store.writeData(id, { collection: "votes", key: "big", value: { n: 1n } })).rejects.toThrow(
      ArtifactError,
    )
    await expect(
      store.writeData(id, { collection: "votes", key: "list", value: [1, 2] as unknown as Record<string, unknown> }),
    ).rejects.toThrow(ArtifactError)
  })

  test("names may be any characters, including object property names", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)

    await store.writeData(id, { collection: "__proto__", key: "constructor", value: { ok: true } })

    expect(await store.readData(id, { collection: "__proto__", key: "constructor" })).toMatchObject([
      { collection: "__proto__", key: "constructor", value: { ok: true } },
    ])
  })

  test("enforces the name, value and file limits", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    const longest = "k".repeat(MAX_DATA_NAME_LENGTH)

    await expect(store.writeData(id, { collection: "", key: "a", value: {} })).rejects.toThrow(ArtifactError)
    await expect(store.writeData(id, { collection: "votes", key: `${longest}k`, value: {} })).rejects.toThrow(
      ArtifactError,
    )
    expect(await store.writeData(id, { collection: longest, key: longest, value: {} })).toMatchObject({ version: 1 })

    expect(
      await store.writeData(id, { collection: "big", key: "fits", value: text(MAX_DATA_VALUE_BYTES) }),
    ).not.toBeNull()
    await expect(
      store.writeData(id, { collection: "big", key: "over", value: text(MAX_DATA_VALUE_BYTES + 1) }),
    ).rejects.toThrow(ArtifactError)

    const filled = Math.floor(MAX_DATA_BYTES / MAX_DATA_VALUE_BYTES)
    const outcomes = await Array.from({ length: filled }, (_, index) => index).reduce<Promise<unknown[]>>(
      async (previous, index) => [
        ...(await previous),
        await store
          .writeData(id, { collection: "big", key: String(index), value: text(MAX_DATA_VALUE_BYTES) })
          .catch((error: unknown) => error),
      ],
      Promise.resolve([]),
    )
    const refusal = outcomes.find((outcome) => outcome instanceof ArtifactError)
    expect(refusal).toBeInstanceOf(ArtifactError)
    expect((refusal as Error).message).toMatch(/remove/i)
    expect(statSync(dataFile(store, id)).size).toBeLessThanOrEqual(MAX_DATA_BYTES)
  })

  test("keeps data across a new version and drops it with the artifact", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    await store.writeData(id, { collection: "votes", key: "developer", value: { choice: "b" } })

    await store.publish({ id, files: [{ path: "index.html", content: "<!doctype html>v2" }] })
    expect(await store.readData(id)).toMatchObject([{ key: "developer", value: { choice: "b" } }])

    await store.remove(id)
    expect(existsSync(dataFile(store, id))).toBe(false)
    await expect(store.readData(id)).rejects.toThrow(/No artifact has the id/)
  })

  test("holds data only on pages and on artifacts that exist", async () => {
    const store = openTemporaryStore()
    const document = await store.publish({ kind: "document", title: "Plan", markdown: "# Plan" })

    await expect(store.writeData(document.id, { collection: "a", key: "b", value: {} })).rejects.toThrow(
      /Only a page holds data/,
    )
    await expect(store.readData(document.id)).rejects.toThrow(/Only a page holds data/)
    await expect(store.writeData("aaaaaaaaaaaa", { collection: "a", key: "b", value: {} })).rejects.toThrow(
      /No artifact has the id "aaaaaaaaaaaa"/,
    )
  })

  test("stores a value's own __proto__ key as data", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    const value = (choice: string): Record<string, unknown> =>
      JSON.parse(`{"__proto__":{"choice":"${choice}"},"normal":true}`)

    await store.writeData(id, { collection: "votes", key: "developer", value: value("b") })
    const changed = await store.writeData(id, { collection: "votes", key: "developer", value: value("c") })

    expect(changed?.version).toBe(2)
    expect(JSON.stringify((await store.readData(id))[0]?.value)).toBe('{"__proto__":{"choice":"c"},"normal":true}')
  })

  test("refuses a data file it cannot read instead of overwriting it", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    for (const broken of ["{ not json", '{"records":[{"collection":"votes"}]}']) {
      writeFileSync(dataFile(store, id), broken)

      await expect(store.readData(id)).rejects.toThrow(ArtifactError)
      await expect(store.writeData(id, { collection: "votes", key: "a", value: {} })).rejects.toThrow(
        `The data of artifact ${id} cannot be read.`,
      )
    }
  })

  test("keeps every record when independent processes write at once", async () => {
    const store = openTemporaryStore()
    const { id } = await publishPage(store)
    const writers = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const child = fork(new URL("./store.test.process.ts", import.meta.url), ["data", store.root, id], {
          execArgv: [],
          stdio: ["ignore", "ignore", "pipe", "ipc"],
        })
        const closed = once(child, "exit")
        onTestFinished(async () => {
          if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
          await closed
        })
        const [ready] = await once(child, "message")
        expect(ready).toBe("ready")
        return child
      }),
    )

    const replies = await Promise.all(
      writers.map((child, index) => {
        const reply = once(child, "message").then(([message]) => message)
        child.send({ collection: "votes", key: `voter-${index}`, value: { index } })
        return reply
      }),
    )

    expect(replies).toEqual(writers.map((_, index) => expect.objectContaining({ key: `voter-${index}`, version: 1 })))
    const keys = (await store.readData(id, { collection: "votes" })).map((record) => record.key)
    expect(keys.toSorted()).toEqual(writers.map((_, index) => `voter-${index}`).toSorted())
  }, 30_000)
})
