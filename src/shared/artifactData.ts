import { Option, Schema } from "effect"
import type { ArtifactRecord } from "./artifact.ts"
import { insertAtHeadStart } from "./artifactTheme.ts"

const DATA_TYPE = "hinacode-artifact-data"
const MAX_NAME_LENGTH = 128
const MAX_VALUE_KILOBYTES = 64
const MAX_MESSAGE_BYTES = 128 * 1024

const Name = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_NAME_LENGTH))
const IfVersion = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))
const Value = Schema.Record(Schema.String, Schema.Unknown)
const Tag = { type: Schema.Literal(DATA_TYPE), request: Schema.Number }

const DataRequest = Schema.Union([
  Schema.Struct({
    ...Tag,
    op: Schema.Literal("read"),
    collection: Schema.optionalKey(Name),
    key: Schema.optionalKey(Name),
  }),
  Schema.Struct({
    ...Tag,
    op: Schema.Literal("set"),
    collection: Name,
    key: Name,
    value: Value,
    ifVersion: Schema.optionalKey(IfVersion),
  }),
  Schema.Struct({
    ...Tag,
    op: Schema.Literal("remove"),
    collection: Name,
    key: Name,
    ifVersion: Schema.optionalKey(IfVersion),
  }),
])
export type DataRequest = typeof DataRequest.Type

const decodeRequest = Schema.decodeUnknownOption(DataRequest)

const jsonText = (data: unknown) => {
  let budget = MAX_MESSAGE_BYTES
  try {
    return JSON.stringify(data, (key, value: unknown) => {
      budget -= key.length + (typeof value === "string" ? value.length : 1)
      if (budget < 0) throw new RangeError("The message is too large.")
      return value
    })
  } catch {
    return undefined
  }
}

export const decodeDataRequest = (data: unknown): DataRequest | undefined => {
  const text = jsonText(data)
  if (text === undefined || new TextEncoder().encode(text).byteLength > MAX_MESSAGE_BYTES) return undefined
  return Option.getOrUndefined(decodeRequest(JSON.parse(text)))
}

const decodeAddress = Schema.decodeUnknownOption(Schema.Struct(Tag))

export const refusedDataRequest = (data: unknown) =>
  Option.getOrUndefined(Option.map(decodeAddress(data), (address) => address.request))

export const DATA_REFUSAL = `hinacode.data refused the request. A collection and a key are 1 to ${MAX_NAME_LENGTH} characters, and a value is a JSON object of at most ${MAX_VALUE_KILOBYTES} KB.`

export const dataReply = (request: number, result: ReadonlyArray<ArtifactRecord> | ArtifactRecord | null) => ({
  type: DATA_TYPE,
  reply: request,
  ok: true,
  result,
})

export const dataFailure = (request: number, error: string, current?: ArtifactRecord | null) => ({
  type: DATA_TYPE,
  reply: request,
  ok: false,
  error,
  ...(current !== undefined && { current }),
})

export const dataChanged = () => ({ type: DATA_TYPE, changed: true })

const client = (seed: ReadonlyArray<ArtifactRecord> | undefined) => `(() => {
  const TYPE = "${DATA_TYPE}"
  const named = (name, what) => {
    if (typeof name !== "string" || name.length < 1 || name.length > ${MAX_NAME_LENGTH}) {
      throw new Error("hinacode.data: a " + what + " is 1 to ${MAX_NAME_LENGTH} characters.")
    }
    return name
  }
  const plain = (value) => {
    let text
    try {
      text = JSON.stringify(value)
    } catch (error) {
      throw new Error("hinacode.data can only save JSON: " + error.message)
    }
    const parsed = text === undefined ? undefined : JSON.parse(text)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error('hinacode.data: a value is a JSON object, such as {"choice":"b"}.')
    }
    if (new TextEncoder().encode(text).length > ${MAX_VALUE_KILOBYTES} * 1024) {
      throw new Error("hinacode.data: a value holds at most ${MAX_VALUE_KILOBYTES} KB.")
    }
    return parsed
  }
  const copy = (value) => JSON.parse(JSON.stringify(value))
  const failure = (message, current) => Object.assign(new Error(message), current === undefined ? {} : { current })
  const same = (a, b) => {
    if (a === b) return true
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false
    if (Array.isArray(a) !== Array.isArray(b)) return false
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]))
  }
  const matches = (request) => (record) =>
    (request.collection === undefined || record.collection === request.collection) &&
    (request.key === undefined || record.key === request.key)

  const subscriptions = new Set()
  const refresh = (subscription) => {
    const read = (subscription.read += 1)
    send({ op: "read", collection: subscription.collection }).then(
      (records) => {
        if (subscriptions.has(subscription) && subscription.read === read) subscription.callback(records)
      },
      (error) => console.error("hinacode.data could not read " + JSON.stringify(subscription.collection) + ": " + error.message),
    )
  }
  const refreshAll = () => subscriptions.forEach(refresh)

  const inMemory = (seed) => {
    let records = seed
    const replace = (next) => {
      records = next
      refreshAll()
    }
    return async (request) => {
      if (request.op === "read") return copy(records.filter(matches(request)))
      const current = records.find(matches(request)) || null
      if (request.ifVersion !== undefined && request.ifVersion !== (current ? current.version : 0)) {
        throw failure("The record changed since that version.", current && copy(current))
      }
      if (request.op === "remove") {
        if (current !== null) replace(records.filter((record) => record !== current))
        return null
      }
      if (current !== null && same(current.value, request.value)) return copy(current)
      const record = {
        collection: request.collection,
        key: request.key,
        version: (current ? current.version : 0) + 1,
        value: request.value,
        updatedAt: new Date().toISOString(),
      }
      replace(current === null ? [...records, record] : records.map((each) => (each === current ? record : each)))
      return copy(record)
    }
  }

  const throughParent = () => {
    let last = 0
    const pending = new Map()
    addEventListener("message", (event) => {
      if (event.source !== window.parent) return
      const message = event.data
      if (message === null || typeof message !== "object" || message.type !== TYPE) return
      if (message.changed === true) return refreshAll()
      const waiting = pending.get(message.reply)
      if (waiting === undefined) return
      pending.delete(message.reply)
      if (message.ok === true) waiting.resolve(message.result)
      else waiting.reject(failure(String(message.error), message.current))
    })
    return (request) =>
      new Promise((resolve, reject) => {
        last += 1
        pending.set(last, { resolve, reject })
        window.parent.postMessage({ type: TYPE, request: last, ...request }, "*")
      })
  }

  const seed = ${seed === undefined ? "undefined" : scriptJson(seed)}
  const send = seed !== undefined ? inMemory(seed) : window.parent === window ? inMemory([]) : throughParent()

  const withVersion = (options) =>
    options !== undefined && options.ifVersion !== undefined ? { ifVersion: options.ifVersion } : {}

  const data = {
    subscribe(collection, callback) {
      const subscription = { collection: named(collection, "collection"), callback, read: 0 }
      subscriptions.add(subscription)
      refresh(subscription)
      return () => subscriptions.delete(subscription)
    },
    get: async (collection, key) =>
      (await send({ op: "read", collection: named(collection, "collection"), key: named(key, "key") }))[0] || null,
    list: async (collection) => send({ op: "read", collection: named(collection, "collection") }),
    set: async (collection, key, value, options) =>
      send({
        op: "set",
        collection: named(collection, "collection"),
        key: named(key, "key"),
        value: plain(value),
        ...withVersion(options),
      }),
    remove: async (collection, key, options) =>
      send({ op: "remove", collection: named(collection, "collection"), key: named(key, "key"), ...withVersion(options) }),
  }
  window.hinacode = { data }
})()`

const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c")

export const injectDataClient = (html: string, seed?: ReadonlyArray<ArtifactRecord>) =>
  insertAtHeadStart(html, `<script id="hinacode-data">${client(seed)}</script>`)

export const ARTIFACT_DATA_GUIDE = `To keep what the developer enters, use window.hinacode.data. It saves records with the artifact: JSON objects named by a collection and a key. They survive reloads and new versions you publish, and read_artifact_data shows them to you.
- data.subscribe(collection, (records) => ...) calls back with the collection's records now and after every change, whoever made it, and returns a function that stops it. Render from it.
- await data.set(collection, key, value) saves a whole value and answers the record. Pass { ifVersion } as a fourth argument to write only when the record is at that version, 0 for absent; a mismatch rejects with an Error whose current is the stored record.
- await data.get(collection, key) answers a record or null, await data.list(collection) the records, await data.remove(collection, key) deletes one.
A record is { collection, key, version, value, updatedAt }. A collection and a key are 1 to ${MAX_NAME_LENGTH} characters, a value is a JSON object of at most ${MAX_VALUE_KILOBYTES} KB, and an artifact holds at most 1 MB.
<script type="module">
const { data } = window.hinacode
data.subscribe("votes", (records) => render(records))
button.onclick = () => data.set("votes", "developer", { choice: "b" })
</script>`
