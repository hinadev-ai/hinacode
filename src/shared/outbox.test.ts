import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { RpcMethod } from "./contract.ts"
import type { Thread } from "./domain.ts"
import {
  mayHaveArrived,
  type NewOutboxMessage,
  Outbox,
  OUTBOX_MAX_FILE_BYTES,
  type OutboxMessage,
  type OutboxStore,
  seenOf,
} from "./outbox.ts"

class Refusal extends Error {
  readonly tag: string
  constructor(tag: string, message = tag) {
    super(message)
    this.tag = tag
  }
}

const gate = () => {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open: () => open() }
}

const disk = () => {
  let saved = "[]"
  const locks = new Map<string, Promise<void>>()
  const fails = { add: false, change: false, remove: false }
  const read = () => JSON.parse(saved) as OutboxMessage[]
  const store: OutboxStore = {
    list: async () => read(),
    add: async (message) => {
      if (fails.add) throw new Error("disk full")
      const all = read()
      saved = JSON.stringify([...all, { ...message, seq: Math.max(0, ...all.map(({ seq }) => seq)) + 1 }])
    },
    change: async (id, update) => {
      saved = JSON.stringify(
        read().flatMap((message) => {
          if (message.id !== id) return [message]
          const next = update(message)
          if (next === null ? fails.remove : fails.change) throw new Error("disk full")
          return next === null ? [] : [next]
        }),
      )
    },
    exclusive: (name, work) => {
      const next = (locks.get(name) ?? Promise.resolve()).then(work)
      locks.set(
        name,
        next.catch(() => {}),
      )
      return next
    },
  }
  return { store, fails, read }
}

const makeServer = ({ old = false } = {}) => {
  const accepted: Array<{ readonly id: string | null; readonly threadId: string; readonly text: string }> = []
  const calls: RpcMethod[] = []
  const known = new Set<string>()
  const state = {
    online: true,
    old,
    before: async (_method: RpcMethod, _text: string) => {},
    after: async (_method: RpcMethod, _text: string) => {},
    thread: { status: "idle", turnEndedAt: "2026-12-01T00:00:00.000Z", forkedFrom: null, accessMode: "full" },
  }
  const call = async (machine: string, method: RpcMethod, payload: unknown): Promise<unknown> => {
    if (machine !== "laptop") throw new Refusal("NotFoundError", `No environment with id ${machine}`)
    if (!state.online) throw new Refusal("Offline")
    calls.push(method)
    const input = (payload ?? {}) as { id: string; threadId: string; text?: string; prompt?: string }
    const text = input.text ?? input.prompt ?? ""
    await state.before(method, text)
    if (method === "threads.interrupt") return undefined
    if (method === "threads.list") return [{ id: "a", ...state.thread }]
    if (method === "attachments.stage") return { id: "staged", path: "/srv/staged" }
    if (method === "threads.deliver") {
      if (state.old) throw new Refusal("SchemaError")
      if (!known.has(input.id)) accepted.push({ id: input.id, threadId: input.threadId, text })
      known.add(input.id)
    } else accepted.push({ id: null, threadId: input.threadId, text })
    await state.after(method, text)
    return undefined
  }
  return { accepted, calls, state, call, texts: () => accepted.map(({ text }) => text) }
}

let nextId = 0

const client = (server: ReturnType<typeof makeServer>, { store }: ReturnType<typeof disk>) => {
  let messages: ReadonlyArray<OutboxMessage> = []
  let sending: ReadonlySet<string> = new Set()
  const outbox = new Outbox({
    store,
    call: server.call as never,
    isReachable: () => server.state.online,
    describeError: (cause) => (cause as Error).message,
    newId: () => `m-${++nextId}`,
    onChange: (next, active) => {
      messages = next
      sending = active
    },
  })
  return {
    outbox,
    shown: () => messages.map(({ text, status }) => [text, status.type]),
    first: () => messages[0]!,
    sending: () => sending,
  }
}

const write = (text: string, over: Partial<NewOutboxMessage> = {}): NewOutboxMessage => ({
  machine: "laptop",
  threadId: "a",
  text,
  attachments: [],
  files: [],
  workspace: null,
  steer: false,
  seen: "2026-12-01T00:00:00.000Z",
  reopen: false,
  access: "full",
  stop: null,
  ...over,
})

const shownThread = { id: "a", accessMode: "full" as const, lastStop: null }

const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, "error").mockImplementation(() => {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("sending once", () => {
  it("keeps the id through a drop before the server accepts, and sends after reconnecting", async () => {
    const server = makeServer()
    const app = client(server, disk())
    server.state.before = async () => {
      server.state.online = false
      throw new Refusal("Offline")
    }
    await app.outbox.enqueue(write("one"))
    await settle()
    expect(app.shown()).toEqual([["one", "attempted"]])
    const { id } = app.first()

    server.state.before = async () => {}
    server.state.online = true
    await app.outbox.wake("laptop")
    await settle()
    expect(server.accepted).toEqual([{ id, threadId: "a", text: "one" }])
    expect(app.shown()).toEqual([])
  })

  it("does not send twice when the reply is lost after the server accepted", async () => {
    const server = makeServer()
    const app = client(server, disk())
    server.state.after = async () => {
      throw new Refusal("Timeout")
    }
    await app.outbox.enqueue(write("one"))
    await settle()
    expect(server.texts()).toEqual(["one"])
    server.state.after = async () => {}
    await app.outbox.wake()
    await settle()
    expect(server.calls).toEqual(["threads.deliver", "threads.deliver"])
    expect(server.texts()).toEqual(["one"])
    expect(app.shown()).toEqual([])
  })

  it.each(["before", "after"] as const)("survives the app being killed %s the server accepts", async (moment) => {
    const server = makeServer()
    const storage = disk()
    server.state[moment] = () => new Promise(() => {})
    await client(server, storage).outbox.enqueue(write("one"))
    await settle()
    server.state[moment] = async () => {}

    const restarted = client(server, { ...storage, store: { ...storage.store, exclusive: (_, work) => work() } })
    await restarted.outbox.wake()
    await settle()
    expect(server.texts()).toEqual(["one"])
    expect(storage.read()).toEqual([])
  })

  it("does not call a failed cleanup a failed send, and goes on to the next message", async () => {
    const server = makeServer()
    const storage = disk()
    storage.fails.remove = true
    const app = client(server, storage)
    await app.outbox.enqueue(write("one"))
    await app.outbox.enqueue(write("two"))
    await settle()
    expect(app.shown()).toEqual([])
    expect(server.texts()).toEqual(["one", "two"])

    storage.fails.remove = false
    const restarted = client(server, storage)
    await restarted.outbox.wake()
    await settle()
    expect(server.texts()).toEqual(["one", "two"])
    expect(storage.read()).toEqual([])
  })

  it("lets two tabs share a queue without sending twice, even to an older server", async () => {
    const server = makeServer({ old: true })
    const storage = disk()
    server.state.online = false
    const tab = client(server, storage)
    const other = client(server, storage)
    await tab.outbox.enqueue(write("one"))
    await other.outbox.enqueue(write("two"))
    server.state.online = true
    await Promise.all([tab.outbox.wake(), other.outbox.wake()])
    await settle()
    expect(server.texts()).toEqual(["one", "two"])
  })
})

describe("order", () => {
  it("sends in the order written, whatever the clock says and across a restart", async () => {
    const server = makeServer()
    const storage = disk()
    server.state.online = false
    vi.setSystemTime("2030-01-01T00:00:00.000Z")
    await client(server, storage).outbox.enqueue(write("one"))
    vi.setSystemTime("2020-01-01T00:00:00.000Z")
    await client(server, storage).outbox.enqueue(write("two"))
    const app = client(server, storage)
    await app.outbox.enqueue(write("three"))
    server.state.online = true
    await app.outbox.wake()
    await settle()
    expect(server.texts()).toEqual(["one", "two", "three"])
  })

  it("holds a new message behind one that is still being sent", async () => {
    const server = makeServer()
    const slow = gate()
    server.state.before = (_, text) => (text === "one" ? slow.opened : Promise.resolve())
    const app = client(server, disk())
    await app.outbox.enqueue(write("one"))
    await app.outbox.enqueue(write("two"))
    await settle()
    expect(server.texts()).toEqual([])
    slow.open()
    await settle()
    expect(server.texts()).toEqual(["one", "two"])
  })

  it("stops only the thread whose message was refused, until it is retried or removed", async () => {
    const server = makeServer()
    server.state.before = async (_, text) => {
      if (text === "bad") throw new Refusal("AgentError", "The folder is missing")
    }
    const app = client(server, disk())
    await app.outbox.enqueue(write("bad"))
    await app.outbox.enqueue(write("behind"))
    await app.outbox.enqueue(write("elsewhere", { threadId: "b" }))
    await settle()
    expect(server.texts()).toEqual(["elsewhere"])
    expect(app.first().status).toEqual({ type: "failed", reason: "refused", message: "The folder is missing" })

    await app.outbox.wake()
    await settle()
    expect(server.texts()).toEqual(["elsewhere"])

    server.state.before = async () => {}
    await app.outbox.retry(app.first().id, shownThread)
    await settle()
    expect(server.texts()).toEqual(["elsewhere", "bad", "behind"])
  })

  it("sends what waited behind a refused message once that one is removed", async () => {
    const server = makeServer()
    server.state.before = async (_, text) => {
      if (text === "bad") throw new Refusal("AgentError")
    }
    const app = client(server, disk())
    await app.outbox.enqueue(write("bad"))
    await app.outbox.enqueue(write("behind"))
    await settle()
    await app.outbox.take(app.first().id)
    await settle()
    expect(server.texts()).toEqual(["behind"])
  })
})

describe("storage", () => {
  it("rejects a message it could not store, and never sends it", async () => {
    const server = makeServer()
    const storage = disk()
    storage.fails.add = true
    await expect(client(server, storage).outbox.enqueue(write("one"))).rejects.toThrow("disk full")
    await settle()
    expect(server.calls).toEqual([])
  })

  it("still sends when storage fills up afterwards, and stays honest about the attempt", async () => {
    const server = makeServer()
    const storage = disk()
    const app = client(server, storage)
    storage.fails.change = true
    server.state.after = async () => {
      server.state.online = false
      throw new Refusal("Offline")
    }
    await app.outbox.enqueue(write("one"))
    await settle()
    expect(server.texts()).toEqual(["one"])
    const taken = await app.outbox.take(app.first().id)
    expect(taken !== null && mayHaveArrived(taken)).toBe(true)
  })

  it("refuses files that would not fit through the connection", async () => {
    const storage = disk()
    const files = [
      { name: "big.bin", dataUrl: `data:;base64,${"A".repeat(Math.ceil((OUTBOX_MAX_FILE_BYTES + 3) / 3) * 4)}` },
    ]
    await expect(client(makeServer(), storage).outbox.enqueue(write("one", { files }))).rejects.toThrow()
    expect(storage.read()).toEqual([])
  })
})

describe("removing", () => {
  it("never sends a message removed before it started sending", async () => {
    const server = makeServer()
    server.state.online = false
    const app = client(server, disk())
    await app.outbox.enqueue(write("one"))
    const taken = await app.outbox.take(app.first().id)
    expect(taken !== null && mayHaveArrived(taken)).toBe(false)
    server.state.online = true
    await app.outbox.wake()
    await settle()
    expect(server.calls).toEqual([])
  })

  it("says that a message removed during its send may have arrived", async () => {
    const server = makeServer()
    const slow = gate()
    server.state.before = () => slow.opened
    const app = client(server, disk())
    await app.outbox.enqueue(write("one"))
    await settle()
    expect(app.sending()).toEqual(new Set([app.first().id]))
    const taken = await app.outbox.take(app.first().id)
    expect(taken !== null && mayHaveArrived(taken)).toBe(true)
    slow.open()
    await settle()
    expect(app.shown()).toEqual([])
  })

  it("does not send what another tab removed just before", async () => {
    const server = makeServer()
    server.state.online = false
    const storage = disk()
    const app = client(server, storage)
    const other = client(server, storage)
    await app.outbox.enqueue(write("one"))
    await other.outbox.refresh()
    server.state.online = true
    await Promise.all([other.outbox.take(app.first().id), app.outbox.wake()])
    await settle()
    expect(server.calls).toEqual([])
  })

  it("drops the messages of a machine that is no longer paired", async () => {
    const server = makeServer()
    server.state.online = false
    const storage = disk()
    const app = client(server, storage)
    await app.outbox.enqueue(write("one"))
    await app.outbox.enqueue(write("two", { machine: "desktop" }))
    await app.outbox.keepMachines(new Set(["desktop"]))
    expect(storage.read().map(({ text }) => text)).toEqual(["two"])
  })
})

describe("a thread that changed meanwhile", () => {
  it.each([
    ["ThreadArchivedError", "archived", ""],
    ["ThreadResetError", "reset", ""],
    ["NotFoundError", "gone", "No thread with id a"],
  ])("keeps the text on %s", async (tag, reason, message) => {
    const server = makeServer()
    server.state.before = async () => {
      throw new Refusal(tag, message)
    }
    const app = client(server, disk())
    await app.outbox.enqueue(write("one"))
    await settle()
    expect(app.first()).toMatchObject({ text: "one", status: { type: "failed", reason } })
  })

  it("remembers only what the server said about the conversation, not the device clock", () => {
    const at = { turnEndedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", forkedFrom: null }
    expect(seenOf({ ...at, status: "idle" })).toBe(at.turnEndedAt)
    expect(seenOf({ ...at, turnEndedAt: null, status: "running" })).toBe(at.updatedAt)
    expect(seenOf({ ...at, turnEndedAt: null, status: "idle" })).toBeNull()
    const forkedFrom = { sessionId: "s", messageId: "m" } as unknown as Thread["forkedFrom"]
    expect(seenOf({ ...at, turnEndedAt: null, status: "idle", forkedFrom })).toBe(at.updatedAt)
  })

  it("sends with the access shown when the user presses Send anyway", async () => {
    const server = makeServer({ old: true })
    const app = client(server, disk())
    await app.outbox.enqueue(write("one", { access: "supervised" }))
    await settle()
    expect(app.first()).toMatchObject({ status: { type: "failed", reason: "access" } })
    expect(server.accepted).toEqual([])

    await app.outbox.retry(app.first().id, shownThread)
    await settle()
    expect(server.texts()).toEqual(["one"])
  })

  it.each(["arrives", "is lost"])(
    "Stop in one window holds what another one would send next when the first %s",
    async (end) => {
      const server = makeServer()
      const shared = disk()
      const sender = client(server, shared)
      const stopper = client(server, shared)
      const sending = gate()
      server.state.before = async () => {
        await sending.opened
        if (end === "is lost") throw new Refusal("Timeout")
      }
      await sender.outbox.enqueue(write("one"))
      await sender.outbox.enqueue(write("two"))
      await settle()
      expect(sender.sending().size).toBe(1)

      await stopper.outbox.hold("a")
      sending.open()
      await vi.advanceTimersByTimeAsync(120_000)
      const arrived = end === "arrives" ? ["one"] : []
      expect(server.texts()).toEqual(arrived)
      expect(sender.shown()).toEqual(["one", "two"].slice(arrived.length).map((text) => [text, "failed"]))

      server.state.before = async () => {}
      await stopper.outbox.retry(sender.first().id, shownThread)
      await settle()
      expect(server.texts()).toEqual(["one", "two"])
    },
  )

  it("stops the thread when a message arrives after Stop was pressed during its delivery", async () => {
    const server = makeServer()
    const app = client(server, disk())
    const uploading = gate()
    server.state.before = async (method) => {
      if (method === "threads.deliver") await uploading.opened
    }
    await app.outbox.enqueue(write("one"))
    await app.outbox.enqueue(write("two"))
    await settle()
    await app.outbox.hold("a")
    uploading.open()
    await settle()
    expect(server.calls).toEqual(["threads.deliver", "threads.interrupt"])
    expect(app.shown()).toEqual([["two", "failed"]])
  })

  it("holds the messages behind one that Stop kept from starting", async () => {
    const server = makeServer()
    const app = client(server, disk())
    const starting = gate()
    server.state.before = async () => {
      await starting.opened
      throw new Refusal("AgentError", "Stopped before the turn started")
    }
    await app.outbox.enqueue(write("one"))
    await app.outbox.enqueue(write("two"))
    await settle()
    await app.outbox.hold("a")
    starting.open()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(server.calls).toHaveLength(1)
    expect(app.shown()).toEqual([
      ["one", "failed"],
      ["two", "failed"],
    ])

    server.state.before = async () => {}
    expect(mayHaveArrived(app.first())).toBe(false)
    await app.outbox.retry(app.first().id, shownThread)
    await settle()
    expect(server.texts()).toEqual(["one", "two"])
  })

  it("asks when the thread was stopped elsewhere, and accepts that Stop at Send anyway", async () => {
    const server = makeServer({ old: true })
    const app = client(server, disk())
    const lastStop = { seq: 7, reason: "stopped" as const, askedBy: "user" }
    Object.assign(server.state.thread, { lastStop })
    await app.outbox.enqueue(write("one"))
    await settle()
    expect(server.texts()).toEqual([])
    expect(app.first()).toMatchObject({ status: { type: "failed", reason: "stopped" } })

    await app.outbox.retry(app.first().id, { ...shownThread, lastStop })
    await settle()
    expect(server.texts()).toEqual(["one"])
  })

  it("keeps the access of a stopped message, so that a wider thread still asks", async () => {
    const server = makeServer({ old: true })
    const app = client(server, disk())
    server.state.online = false
    await app.outbox.enqueue(write("one", { access: "supervised" }))
    await app.outbox.hold("a")
    server.state.online = true
    await app.outbox.retry(app.first().id, shownThread)
    await settle()
    expect(server.texts()).toEqual([])
    expect(app.first()).toMatchObject({ status: { type: "failed", reason: "access" } })
  })

  it("holds waiting messages after Stop until the user sends them", async () => {
    const server = makeServer()
    const app = client(server, disk())
    server.state.online = false
    await app.outbox.enqueue(write("one"))
    await app.outbox.enqueue(write("two"))
    await app.outbox.enqueue(write("elsewhere", { threadId: "b" }))
    await app.outbox.hold("a")

    server.state.online = true
    await app.outbox.wake("laptop")
    await settle()
    expect(server.texts()).toEqual(["elsewhere"])
    expect(app.first()).toMatchObject({ text: "one", status: { type: "failed", reason: "stopped" } })
    expect(mayHaveArrived(app.first())).toBe(false)

    await app.outbox.enqueue(write("three"))
    await app.outbox.take(app.first().id)
    await settle()
    expect(server.texts()).toEqual(["elsewhere"])
    expect(app.first()).toMatchObject({ text: "two", status: { type: "failed", reason: "stopped" } })

    await app.outbox.retry(app.first().id, shownThread)
    await settle()
    expect(server.texts()).toEqual(["elsewhere", "two", "three"])
  })
})

describe("retrying", () => {
  it("waits longer each time while the machine answers busy, and stops while it is offline", async () => {
    const server = makeServer()
    server.state.before = async () => {
      throw new Refusal("RemoteBusy")
    }
    const app = client(server, disk())
    await app.outbox.enqueue(write("one"))
    await vi.advanceTimersByTimeAsync(7_500)
    expect(server.calls).toHaveLength(4)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(server.calls.length).toBeLessThan(70)

    server.state.online = false
    await vi.advanceTimersByTimeAsync(120_000)
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe("an older server", () => {
  it("receives the message through the methods it knows", async () => {
    const server = makeServer({ old: true })
    const app = client(server, disk())
    await app.outbox.enqueue(write("one", { files: [{ name: "a.txt", dataUrl: "data:text/plain;base64,aGk=" }] }))
    await settle()
    expect(server.calls).toEqual(["threads.deliver", "threads.list", "attachments.stage", "threads.send"])
    server.state.thread.status = "running"
    await app.outbox.enqueue(write("two"))
    await app.outbox.enqueue(write("three", { steer: true }))
    await settle()
    expect(server.calls.filter((method) => method === "threads.queue" || method === "threads.steer")).toEqual([
      "threads.queue",
      "threads.steer",
    ])
  })

  it("never gets an automatic repeat of a message it may have accepted", async () => {
    const server = makeServer({ old: true })
    const app = client(server, disk())
    server.state.after = async () => {
      throw new Refusal("Timeout")
    }
    await app.outbox.enqueue(write("one"))
    await app.outbox.enqueue(write("two"))
    await settle()
    server.state.after = async () => {}
    await app.outbox.wake()
    await vi.advanceTimersByTimeAsync(600_000)
    expect(server.texts()).toEqual(["one"])
    expect(app.first().status).toEqual({ type: "attempted", repeatable: false })

    await app.outbox.take(app.first().id)
    await settle()
    expect(server.texts()).toEqual(["one", "two"])
  })

  it("asks instead of sending again when the reply was lost before the server became older", async () => {
    const server = makeServer()
    const { outbox, shown, first } = client(server, disk())
    server.state.after = async () => {
      server.state.online = false
      throw new Refusal("Offline")
    }
    await outbox.enqueue(write("once"))
    await settle()
    expect(server.texts()).toEqual(["once"])

    server.state.after = async () => {}
    server.state.old = true
    server.state.online = true
    await outbox.wake("laptop")
    await settle()

    expect(server.texts()).toEqual(["once"])
    expect(shown()).toEqual([["once", "attempted"]])
    expect(mayHaveArrived(first())).toBe(true)
  })

  it("does not reopen an archived thread there", async () => {
    const server = makeServer({ old: true })
    server.state.thread.status = "archived"
    const app = client(server, disk())
    await app.outbox.enqueue(write("one"))
    await settle()
    expect(server.accepted).toEqual([])
    expect(app.first().status).toMatchObject({ type: "failed", reason: "archived" })
    await app.outbox.retry(app.first().id, shownThread)
    await settle()
    expect(server.texts()).toEqual(["one"])
  })
})
