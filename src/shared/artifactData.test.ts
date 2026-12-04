import { runInNewContext } from "node:vm"
import { describe, expect, test } from "vitest"
import { decodeDataRequest, injectDataClient, refusedDataRequest } from "./artifactData.ts"

const request = { type: "hinacode-artifact-data", request: 1 }
const set = { ...request, op: "set", collection: "votes", key: "developer", value: { choice: "b" } }

describe("decodeDataRequest", () => {
  test("decodes a read, a set and a remove", () => {
    expect(decodeDataRequest({ ...request, op: "read" })).toEqual({ ...request, op: "read" })
    expect(decodeDataRequest({ ...request, op: "read", collection: "votes", key: "developer" })).toEqual({
      ...request,
      op: "read",
      collection: "votes",
      key: "developer",
    })
    expect(decodeDataRequest({ ...set, ifVersion: 0 })).toEqual({ ...set, ifVersion: 0 })
    expect(
      decodeDataRequest({ ...request, op: "remove", collection: "votes", key: "developer", ifVersion: 3 }),
    ).toEqual({ ...request, op: "remove", collection: "votes", key: "developer", ifVersion: 3 })
  })

  test("drops an artifact id the page tries to name", () => {
    expect(decodeDataRequest({ ...set, id: "someoneelse1", artifact: "someoneelse1" })).toEqual(set)
  })

  test("refuses a wrong tag and an unknown op", () => {
    expect(decodeDataRequest({ ...set, type: "hinacode-artifact-problem" })).toBeUndefined()
    expect(decodeDataRequest({ ...set, type: undefined })).toBeUndefined()
    expect(decodeDataRequest({ ...set, op: "drop" })).toBeUndefined()
    expect(decodeDataRequest("hinacode-artifact-data")).toBeUndefined()
    expect(decodeDataRequest(null)).toBeUndefined()
  })

  test("refuses what is not plain JSON", () => {
    const cycle: Record<string, unknown> = { ...set }
    cycle.value = { self: cycle }
    expect(decodeDataRequest(cycle)).toBeUndefined()
    expect(decodeDataRequest({ ...set, value: { count: 1n } })).toBeUndefined()
    expect(decodeDataRequest({ ...set, request: 1n })).toBeUndefined()
  })

  test("refuses a message over 128 KB", () => {
    expect(decodeDataRequest({ ...set, value: { text: "x".repeat(120 * 1024) } })).toEqual({
      ...set,
      value: { text: "x".repeat(120 * 1024) },
    })
    expect(decodeDataRequest({ ...set, value: { text: "x".repeat(128 * 1024) } })).toBeUndefined()
  })

  test("refuses a small message that expands past the limit without serializing all of it", () => {
    let visits = 0
    let shared: Record<string, unknown> = {
      get leaf() {
        visits += 1
        return 1
      },
    }
    for (let depth = 0; depth < 24; depth++) shared = { a: shared, b: shared }

    expect(decodeDataRequest({ ...set, value: shared })).toBeUndefined()
    expect(visits).toBeLessThan(128 * 1024)
  })

  test("keeps a value's own __proto__ key as data", () => {
    const value: unknown = JSON.parse('{"__proto__":{"choice":"b"},"normal":true}')
    const decoded = decodeDataRequest({ ...set, value })
    expect(JSON.stringify(decoded && "value" in decoded ? decoded.value : null)).toBe(
      '{"__proto__":{"choice":"b"},"normal":true}',
    )
  })

  test("refuses a missing, empty or over-long collection or key", () => {
    const { collection: _collection, ...withoutCollection } = set
    const { key: _key, ...withoutKey } = set
    expect(decodeDataRequest(withoutCollection)).toBeUndefined()
    expect(decodeDataRequest(withoutKey)).toBeUndefined()
    expect(decodeDataRequest({ ...set, collection: "" })).toBeUndefined()
    expect(decodeDataRequest({ ...set, key: "" })).toBeUndefined()
    expect(decodeDataRequest({ ...set, key: "k".repeat(129) })).toBeUndefined()
    expect(decodeDataRequest({ ...request, op: "read", collection: "" })).toBeUndefined()
    expect(decodeDataRequest({ ...set, key: "k".repeat(128) })).toEqual({ ...set, key: "k".repeat(128) })
  })

  test("refuses a value that is not an object", () => {
    for (const value of [[1, 2], "b", null, 4, undefined]) {
      expect(decodeDataRequest({ ...set, value }), JSON.stringify(value)).toBeUndefined()
    }
  })

  test("refuses an ifVersion that is not a whole number of at least 0", () => {
    for (const ifVersion of [-1, 1.5, "1", null]) {
      expect(decodeDataRequest({ ...set, ifVersion }), String(ifVersion)).toBeUndefined()
    }
  })
})

describe("refusedDataRequest", () => {
  test("names the request of a message that is addressed to the bridge", () => {
    expect(refusedDataRequest({ ...set, key: "" })).toBe(1)
    expect(refusedDataRequest({ ...set, request: 7, value: { text: "x".repeat(128 * 1024) } })).toBe(7)
    const cycle: Record<string, unknown> = { ...set }
    cycle.value = { self: cycle }
    expect(refusedDataRequest(cycle)).toBe(1)
  })

  test("stays silent for anything else", () => {
    expect(refusedDataRequest({ ...set, type: "hinacode-artifact-problem" })).toBeUndefined()
    expect(refusedDataRequest({ ...set, request: "1" })).toBeUndefined()
    expect(refusedDataRequest({ ...set, request: 1n })).toBeUndefined()
    expect(refusedDataRequest(null)).toBeUndefined()
    expect(refusedDataRequest("hinacode-artifact-data")).toBeUndefined()
  })
})

type Detached = {
  subscribe(collection: string, callback: (records: unknown[]) => void): () => void
  get(collection: string, key: string): Promise<unknown>
  list(collection?: string): Promise<unknown[]>
  set(collection: string, key: string, value: unknown, options?: { ifVersion: number }): Promise<{ version: number }>
  remove(collection: string, key: string, options?: { ifVersion: number }): Promise<null>
}

const detachedData = () => {
  const script = /<script id="hinacode-data">([\s\S]*)<\/script>/.exec(injectDataClient(""))?.[1] ?? ""
  const page: { window?: unknown; parent?: unknown; TextEncoder?: unknown; hinacode?: { data: Detached } } = {}
  page.window = page
  page.parent = page
  page.TextEncoder = TextEncoder
  runInNewContext(script, page)
  if (page.hinacode === undefined) throw new Error("The client did not define window.hinacode.")
  return page.hinacode.data
}

describe("the data client outside a frame", () => {
  test("keeps records in memory with the same version rules", async () => {
    const data = detachedData()
    const seen: unknown[][] = []
    data.subscribe("votes", (records) => seen.push(records))

    expect(await data.set("votes", "developer", { choice: "b" })).toMatchObject({ version: 1, value: { choice: "b" } })
    expect(await data.set("votes", "developer", { choice: "b" })).toMatchObject({ version: 1 })
    expect(await data.set("votes", "developer", { choice: "c" }, { ifVersion: 1 })).toMatchObject({ version: 2 })
    await expect(data.set("votes", "developer", { choice: "d" }, { ifVersion: 1 })).rejects.toMatchObject({
      current: { version: 2, value: { choice: "c" } },
    })
    await expect(data.set("votes", "big", { count: 1n })).rejects.toMatchObject({
      message: expect.stringMatching(/JSON/),
    })
    expect(await data.get("votes", "developer")).toMatchObject({ value: { choice: "c" } })
    expect(await data.remove("votes", "developer")).toBeNull()
    expect(await data.get("votes", "developer")).toBeNull()
    expect(await data.list("votes")).toEqual([])
    await expect.poll(() => seen.at(-1)).toEqual([])
    expect(seen.some((records) => records.length === 1)).toBe(true)
  })

  test("settles when a subscriber saves the value it was given", async () => {
    const data = detachedData()
    let calls = 0
    data.subscribe("votes", () => {
      calls += 1
      void data.set("votes", "developer", { choice: "b" })
    })
    const settle = async () => {
      for (let turn = 0; turn < 200; turn++) await Promise.resolve()
      return calls
    }

    const afterFirstRound = await settle()
    expect(await settle()).toBe(afterFirstRound)
    expect(await data.get("votes", "developer")).toMatchObject({ version: 1 })
  })

  test("refuses what the store refuses", async () => {
    const data = detachedData()
    const refusal = (call: Promise<unknown>) =>
      call.then(
        () => "saved",
        (error: Error) => error.message,
      )

    expect(await refusal(data.set("votes", "", { choice: "b" }))).toMatch(/1 to 128 characters/)
    expect(await refusal(data.set("v".repeat(129), "developer", { choice: "b" }))).toMatch(/1 to 128 characters/)
    expect(await refusal(data.remove("votes", ""))).toMatch(/1 to 128 characters/)
    expect(await refusal(data.get("votes", ""))).toMatch(/1 to 128 characters/)
    expect(await refusal(data.set("votes", "developer", ["b"]))).toMatch(/JSON object/)
    expect(await refusal(data.set("votes", "developer", "b"))).toMatch(/JSON object/)
    expect(await refusal(data.set("votes", "developer", { text: "x".repeat(64 * 1024) }))).toMatch(/64 KB/)
    expect(await data.list("votes")).toEqual([])
  })
})
