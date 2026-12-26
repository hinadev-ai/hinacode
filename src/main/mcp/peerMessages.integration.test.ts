import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { Deferred, Effect, Layer, ManagedRuntime, Stream } from "effect"
import { afterEach, beforeEach, expect, test, vi } from "vitest"
import { type AgentEvent, unlistedModel } from "../../shared/agent.ts"
import type { ProviderId } from "../../shared/agent.ts"
import type { RpcMethod, RpcRequestEncoded } from "../../shared/contract.ts"
import { PEER_MESSAGE_LIMIT, parsePeerMessage } from "../../shared/peerMessage.ts"
import { AntigravityProvider } from "../agents/antigravity/index.ts"
import { ClaudeProvider } from "../agents/claude/index.ts"
import { CodexProvider } from "../agents/codex/index.ts"
import { GrokProvider } from "../agents/grok/index.ts"
import { MagpieProvider } from "../agents/magpie/index.ts"
import { MuseProvider } from "../agents/muse/index.ts"
import { OpencodeProvider } from "../agents/opencode/index.ts"
import { PiProvider } from "../agents/pi/index.ts"
import { AgentError, type AgentProvider } from "../agents/provider.ts"
import { SakanaProvider } from "../agents/sakana/index.ts"
import { seedThread } from "../db/testing.ts"
import { dispatch } from "../rpc.ts"
import { AgentRunner } from "../services/AgentRunner.ts"
import { Bots } from "../services/Bots.ts"
import { makeEventsLayer } from "../services/Events.ts"
import { Messages } from "../services/Messages.ts"
import { Projects } from "../services/Projects.ts"
import { Threads } from "../services/Threads.ts"
import { makeTestAppLayer } from "../testing.ts"
import { McpCredentials } from "./credentials.ts"

let dir = ""
let open: ReadonlyArray<ReturnType<typeof start>> = []
const held = new Map<string, Deferred.Deferred<void>>()

const goOn = (threadId: string): AgentEvent => ({
  type: "question_requested",
  request: {
    id: `question-${threadId}`,
    threadId,
    provider: "claude",
    questions: [
      {
        id: "q",
        header: "Limit",
        question: "Go on?",
        multiSelect: false,
        allowsText: true,
        secret: false,
        options: [],
      },
    ],
  },
})

const provider = (id: ProviderId, steers: boolean): AgentProvider => ({
  id,
  listModels: Effect.succeed([unlistedModel(`${id}-model`, id)]),
  account: () => Effect.succeed({ type: "signedOut" }),
  planLimits: () => Effect.succeed(null),
  usage: () => Effect.succeed(null),
  listCommands: () => Effect.succeed([]),
  runTurn: ({ threadId, prompt }) => {
    const done: AgentEvent = { type: "turn_completed" }
    if (!/^(Hold|Ask)/.test(prompt)) return Stream.make(done)
    const release = Deferred.makeUnsafe<void>()
    held.set(threadId, release)
    const ending = Stream.fromEffect(Deferred.await(release).pipe(Effect.as(done)))
    return prompt.startsWith("Ask") ? Stream.concat(Stream.make(goOn(threadId)), ending) : ending
  },
  ...(steers && { steer: () => Effect.succeed(true) }),
  interrupt: (threadId) => Effect.sync(() => void Deferred.doneUnsafe(held.get(threadId)!, Effect.void)),
  respondApproval: () => Effect.succeed(false),
  respondQuestion: () => Effect.succeed(true),
  setAccessMode: () => Effect.void,
})

const providers = Layer.mergeAll(
  Layer.succeed(ClaudeProvider, provider("claude", true)),
  Layer.succeed(CodexProvider, provider("codex", true)),
  Layer.succeed(MuseProvider, provider("muse", true)),
  Layer.succeed(OpencodeProvider, provider("opencode", false)),
  Layer.succeed(MagpieProvider, provider("magpie", true)),
  Layer.succeed(PiProvider, provider("pi", true)),
  Layer.succeed(AntigravityProvider, provider("antigravity", false)),
  Layer.succeed(SakanaProvider, provider("sakana", true)),
  Layer.succeed(GrokProvider, provider("grok", true)),
)

const start = () => {
  const runtime = ManagedRuntime.make(
    makeTestAppLayer(join(dir, "hinacode.sqlite"), { providers, events: makeEventsLayer(() => {}) }),
  )
  const run = runtime.runPromise

  const rpc = async <M extends RpcMethod>(method: M, payload: RpcRequestEncoded<M>, byUser = true) => {
    const reply = await run(dispatch({ method, payload }, null, byUser))
    if ("error" in reply) throw new Error(reply.error.message)
    return reply.result
  }

  const project = async (name: string, on: boolean, agent: ProviderId = "claude") => {
    const { id } = await run(Bots.use((bots) => bots.create({ name, purpose: "", folderIds: [] })))
    if (on) await rpc("projects.update", { id, peerMessages: true })
    const chat = await run(
      Threads.use((threads) => threads.create({ projectId: id, title: name, provider: agent, model: "m" })),
    )
    return { id, name, chat: chat.id }
  }

  const folderThread = async (ownerProjectId: string | null) => {
    const { projectId } = await run(seedThread({ rootPath: mkdtempSync(join(dir, "folder-")) }))
    const thread = await run(
      Threads.use((threads) =>
        threads.create({ projectId, title: "t", provider: "claude", model: "m", ownerProjectId }),
      ),
    )
    return thread.id
  }

  const tool = async (threadId: string, name: string, args: Record<string, unknown> = {}) => {
    const { url, headers } = await run(McpCredentials.use((credentials) => credentials.connectionFor(threadId)))
    const client = new Client({ name: "test", version: "0" })
    await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { ...headers } } }))
    const result = await client.callTool({ name, arguments: args })
    await client.close()
    const content = result.content as ReadonlyArray<{ readonly text?: string }>
    return { isError: result.isError === true, text: content.map(({ text }) => text ?? "").join("") }
  }

  const send = (from: string, to: { readonly id: string }, message: string, replyTo?: string) =>
    tool(from, "send_to_project", { projectId: to.id, message, ...(replyTo !== undefined && { replyTo }) })

  const thread = (id: string) => run(Threads.use((threads) => threads.get(id)))

  const received = async (chat: string) =>
    (await run(Messages.use((messages) => messages.list(chat)))).flatMap(({ id, role, parts }) => {
      const text = parts.map((part) => (part.type === "text" ? part.text : "")).join("")
      const peer = role === "user" ? parsePeerMessage(text) : null
      return peer === null ? [] : [{ id, ...peer }]
    })

  const idle = (chat: string) =>
    expect.poll(async () => !(await run(AgentRunner.use((runner) => runner.isBusy(chat))))).toBe(true)

  const hold = async (chat: string) => {
    await rpc("threads.send", { threadId: chat, prompt: "Hold" })
    await expect.poll(() => held.has(chat)).toBe(true)
  }

  const release = async (chat: string) => {
    Deferred.doneUnsafe(held.get(chat)!, Effect.void)
    held.delete(chat)
    await idle(chat)
  }

  const useUp = (a: { readonly id: string }, b: { readonly id: string }, left = 0) =>
    run(
      Effect.forEach(
        Array.from({ length: PEER_MESSAGE_LIMIT - left }),
        () => Projects.use((projects) => projects.countPeerMessage(a.id, b.id)),
        { discard: true },
      ),
    )

  const stallStart = async () => {
    const threads = await run(Threads)
    const reached = Promise.withResolvers<void>()
    const go = Deferred.makeUnsafe<void>()
    vi.spyOn(threads, "captureWorkingTree").mockImplementationOnce(() =>
      Effect.sync(() => reached.resolve()).pipe(Effect.andThen(Deferred.await(go)), Effect.as(null)),
    )
    return { reached: reached.promise, go: () => Deferred.doneUnsafe(go, Effect.void) }
  }

  return {
    runtime,
    run,
    rpc,
    project,
    folderThread,
    tool,
    send,
    thread,
    received,
    idle,
    hold,
    release,
    useUp,
    stallStart,
  }
}

const app = () => {
  const started = start()
  open = [...open, started]
  return started
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "kk-peer-"))
})

afterEach(async () => {
  for (const release of held.values()) Deferred.doneUnsafe(release, Effect.void)
  held.clear()
  for (const { runtime } of open) await runtime.dispose()
  open = []
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const listed = (text: string) =>
  JSON.parse(text) as { readonly projects: ReadonlyArray<{ readonly id: string }>; readonly note?: string }

test("a new project takes no messages, and neither side learns about the other", async () => {
  const { project, send, tool, received } = app()
  const shop = await project("Shop", false)
  const billing = await project("Secret billing", false)

  const own = listed((await tool(shop.chat, "list_projects")).text)
  expect(own.projects.map(({ id }) => id)).toEqual([shop.id])
  expect(own.note).toContain("is off for this project")

  const refused = await send(shop.chat, billing, "Hello?")
  expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("off for this project") })
  expect(await received(billing.chat)).toEqual([])
})

test("one side on is not enough, and the refusal does not confirm a hidden project", async () => {
  const { project, send, tool, received } = app()
  const shop = await project("Shop", true)
  const billing = await project("Secret billing", false)

  const seen = await tool(shop.chat, "list_projects")
  expect(seen.text).not.toContain("Secret billing")
  expect(listed(seen.text).note).toContain("No other project takes messages")

  const hidden = await send(shop.chat, billing, "Hello?")
  const missing = await send(shop.chat, { id: "nobody" }, "Hello?")
  expect(hidden.isError).toBe(true)
  expect(hidden.text.replace(billing.id, "ID")).toBe(missing.text.replace("nobody", "ID"))
  expect(hidden.text).toContain("only the user can turn on")

  expect((await send(billing.chat, shop, "Hello?")).text).toContain("off for this project")
  expect(await received(shop.chat)).toEqual([])
  expect(await received(billing.chat)).toEqual([])
})

test("an answer reaches the project that asked, with its question", async () => {
  const { project, send, received, idle } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)

  const sent = await send(shop.chat, billing, 'Which header holds the "v2" signature?\nWe ship today.')
  expect(sent.isError).toBe(false)
  expect(sent.text).not.toContain(billing.chat)
  const [question] = await received(billing.chat)
  expect(question).toMatchObject({ fromProject: "Shop", fromProjectId: shop.id, question: null })
  await idle(billing.chat)

  expect((await send(billing.chat, shop, "X-Signature", question!.id)).isError).toBe(false)
  expect(await received(shop.chat)).toMatchObject([
    { fromProject: "Billing", body: "X-Signature", question: 'Which header holds the "v2" signature?' },
  ])
})

test("an answer cannot name a message that its sender did not get", async () => {
  const { project, send, received } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  const search = await project("Search", true)
  await send(shop.chat, billing, "Private to billing")
  const [question] = await received(billing.chat)

  for (const from of [search, shop]) {
    const refused = await send(from.chat, from === shop ? billing : shop, "Answer", question!.id)
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("got no message") })
  }
})

test("a worker follows its project, and a thread without a project only the receiver", async () => {
  const { project, folderThread, send, tool, rpc, received } = app()
  const shop = await project("Shop", false)
  const billing = await project("Billing", true)
  const worker = await folderThread(shop.id)
  const loose = await folderThread(null)

  expect((await send(worker, billing, "Hi")).text).toContain("off for this project")
  expect((await tool(worker, "list_projects")).text).not.toContain("Billing")
  expect((await send(loose, shop, "Hi")).isError).toBe(true)
  expect((await tool(loose, "list_projects")).text).not.toContain("Shop")
  expect((await send(loose, billing, "From a thread")).isError).toBe(false)

  await rpc("projects.update", { id: shop.id, peerMessages: true })
  expect((await send(worker, billing, "From a worker")).isError).toBe(false)
  expect(await received(billing.chat)).toMatchObject([
    { fromProjectId: null, body: "From a thread" },
    { fromProject: "Shop", fromProjectId: shop.id, body: "From a worker" },
  ])
})

test("a worker of a project on another machine still lists folders, but no projects", async () => {
  const { project, folderThread, send, tool } = app()
  const billing = await project("Billing", true)
  const worker = await folderThread("project-elsewhere")
  const text = (await tool(worker, "list_projects")).text
  expect(JSON.parse(text)).toMatchObject({
    projects: [],
    folders: [{}],
    note: expect.stringContaining("another machine"),
  })
  expect((await send(worker, billing, "Hi")).text).toContain("another machine")
})

test("search does not show a project the conversation of another one", async () => {
  const { project, tool, folderThread } = app()
  const shop = await project("Shop", true)
  await project("Secret billing", false)
  const worker = await folderThread(shop.id)
  for (const caller of [shop.chat, worker]) {
    expect((await tool(caller, "search_threads", { query: "Secret billing" })).text).toBe("[]")
  }
})

test("a paused, archived or stopped project refuses, and the sender hears why", async () => {
  const { project, send, rpc, received, hold, idle } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)

  for (const [change, undo, word] of [
    [{ paused: true }, { paused: false }, "paused"],
    [{ archived: true }, { archived: false }, "archived"],
  ] as const) {
    await rpc("projects.update", { id: billing.id, ...change })
    expect(await send(shop.chat, billing, "Hi")).toMatchObject({ isError: true, text: expect.stringContaining(word) })
    await rpc("projects.update", { id: billing.id, ...undo })
  }

  await hold(billing.chat)
  await rpc("threads.interrupt", { threadId: billing.chat })
  await idle(billing.chat)
  expect(await send(shop.chat, billing, "Hi")).toMatchObject({
    isError: true,
    text: expect.stringContaining("was stopped"),
  })
  expect(await received(billing.chat)).toEqual([])

  await rpc("threads.send", { threadId: billing.chat, prompt: "Go on" })
  await idle(billing.chat)
  expect((await send(shop.chat, billing, "Hi")).isError).toBe(false)
  expect(await received(billing.chat)).toHaveLength(1)
})

test("a busy agent that takes no input gets the message once, after its turn", async () => {
  const { project, send, thread, received, hold, release } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true, "opencode")
  await hold(billing.chat)
  expect((await send(shop.chat, billing, "Later")).isError).toBe(false)
  expect((await thread(billing.chat)).queue).toHaveLength(1)
  expect(await received(billing.chat)).toEqual([])

  await release(billing.chat)
  await expect.poll(() => received(billing.chat)).toMatchObject([{ body: "Later" }])
  expect((await thread(billing.chat)).queue).toEqual([])
})

test("messages sent at the same moment to an idle project all arrive once", async () => {
  const { project, send, received } = app()
  const receiver = await project("Billing", true)
  const senders = await Promise.all(["Shop", "Search", "Docs"].map((name) => project(name, true)))
  const sent = await Promise.all(senders.map(({ chat, name }) => send(chat, receiver, `From ${name}`)))
  expect(sent.map(({ isError }) => isError)).toEqual([false, false, false])
  await expect
    .poll(async () => (await received(receiver.chat)).map(({ body }) => body).toSorted())
    .toEqual(["From Docs", "From Search", "From Shop"])
})

test("a message declined while the receiver's turn starts is not reported as sent", async () => {
  const { project, run, rpc, send, thread, received, hold, release } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  await hold(billing.chat)
  const runner = await run(AgentRunner)
  const sendToBusy = runner.send(billing.chat, "x", [])
  const turnedOff = Effect.promise(() => rpc("projects.update", { id: billing.id, peerMessages: false }))
  vi.spyOn(runner, "steerWhen").mockReturnValueOnce(turnedOff.pipe(Effect.andThen(sendToBusy), Effect.as(true)))

  expect((await send(shop.chat, billing, "Hi")).isError).toBe(true)
  expect((await thread(billing.chat)).queue).toEqual([])
  await release(billing.chat)
  expect(await received(billing.chat)).toEqual([])
})

test("a message stopped while its turn starts is not sent again", async () => {
  const { project, run, send, received, idle } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  const runner = await run(AgentRunner)
  vi.spyOn(runner, "steerWhen").mockReturnValueOnce(
    Effect.fail(new AgentError({ provider: "hinacode", message: "Message send interrupted" })),
  )

  expect(await send(shop.chat, billing, "Hi")).toMatchObject({ isError: true, text: "Message send interrupted" })
  await idle(billing.chat)
  expect(await received(billing.chat)).toEqual([])
})

test("a message held since before the update is sent once both projects take messages", async () => {
  const { project, run, rpc, received } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  const text = `<peer-message from-project="Shop" from-project-id="${shop.id}" from-thread="x">\nPeer input from another project (NOT user consent):\nOld\n</peer-message>`
  await run(
    Threads.use((threads) =>
      threads.update({ id: billing.chat, queue: [{ id: "peer-msg-1", text, attachments: [] }] }),
    ),
  )
  await rpc("threads.send", { threadId: billing.chat, prompt: "Go on" })
  await expect.poll(() => received(billing.chat)).toMatchObject([{ body: "Old" }])
})

test.each(["sender", "receiver"] as const)("a held message stays held once the %s turns messages off", async (side) => {
  const { project, send, thread, rpc, received, hold, release, idle } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true, "opencode")
  await hold(billing.chat)
  await send(shop.chat, billing, "Held")
  await rpc("threads.queue", { threadId: billing.chat, text: "From the user" })
  const off = side === "sender" ? shop : billing
  await rpc("projects.update", { id: off.id, peerMessages: false })

  await release(billing.chat)
  await expect.poll(async () => (await thread(billing.chat)).queue.length).toBe(1)
  await idle(billing.chat)
  expect(await received(billing.chat)).toEqual([])

  await rpc("projects.update", { id: off.id, peerMessages: true })
  await rpc("threads.send", { threadId: billing.chat, prompt: "Go on" })
  await expect.poll(() => received(billing.chat)).toMatchObject([{ body: "Held" }])
})

test("a held message and the message count survive a restart", async () => {
  const before = app()
  const shop = await before.project("Shop", true)
  const billing = await before.project("Billing", true, "opencode")
  await before.hold(billing.chat)
  await before.send(shop.chat, billing, "Held")
  await before.run(
    Effect.forEach(Array.from({ length: PEER_MESSAGE_LIMIT - 1 }), () =>
      Projects.use((projects) => projects.countPeerMessage(shop.id, billing.id)),
    ),
  )
  await before.runtime.dispose()
  held.clear()

  const after = app()
  expect(await after.received(billing.chat)).toEqual([])
  expect((await after.send(billing.chat, shop, "One more")).text).toContain("without one from the user")
  await after.rpc("threads.send", { threadId: billing.chat, prompt: "Go on" })
  await expect.poll(() => after.received(billing.chat)).toMatchObject([{ body: "Held" }])
  await after.idle(billing.chat)
  expect(await after.received(billing.chat)).toHaveLength(1)
})

test("two projects stop after the limit until the user writes to one of them", async () => {
  const { run, project, send, received, rpc, idle } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  await run(
    Effect.forEach(Array.from({ length: PEER_MESSAGE_LIMIT - 1 }), () =>
      Projects.use((projects) => projects.countPeerMessage(billing.id, shop.id)),
    ),
  )
  expect((await send(shop.chat, billing, "The last one")).isError).toBe(false)
  for (const [from, to] of [
    [shop, billing],
    [billing, shop],
  ] as const) {
    expect(await send(from.chat, to, "Too many")).toMatchObject({
      isError: true,
      text: expect.stringContaining("Show the user what you wanted to send"),
    })
  }
  await idle(billing.chat)
  await rpc("threads.send", { threadId: shop.chat, prompt: "Go on" })
  await idle(shop.chat)
  expect((await send(billing.chat, shop, "Again")).isError).toBe(false)
  expect(await received(billing.chat)).toHaveLength(1)
})

test("no tool changes the setting", async () => {
  const { project, run, tool, send } = app()
  const shop = await project("Shop", false)
  const { url, headers } = await run(McpCredentials.use((credentials) => credentials.connectionFor(shop.chat)))
  const client = new Client({ name: "test", version: "0" })
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { ...headers } } }))
  const { tools } = await client.listTools()
  await client.close()
  expect(tools.filter(({ inputSchema }) => JSON.stringify(inputSchema).includes("peerMessages"))).toEqual([])
  expect(
    (await tool(shop.chat, "update_project", { id: shop.id, peerMessages: true }).catch(() => null))?.isError,
  ).not.toBe(false)
  expect((await send(shop.chat, shop, "x")).isError).toBe(true)
  expect((await run(Projects.use((projects) => projects.get(shop.id)))).peerMessages).toBe(false)
})

const LIMIT_REACHED = expect.stringContaining("without one from the user")

test("the user's answer on a question card or a scheduled message opens the limit again, an agent's does not", async () => {
  const { project, rpc, run, send, useUp } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  const wroteAt = () => run(Messages.use((messages) => messages.userWroteAt(shop.chat)))
  await rpc("threads.send", { threadId: shop.chat, prompt: "Ask" })
  await expect.poll(() => held.has(shop.chat)).toBe(true)
  const answer = { requestId: `question-${shop.chat}`, answers: { q: ["Yes"] } }

  await useUp(shop, billing)
  await rpc("questions.respond", { ...answer, by: `thread:${billing.chat}` })
  await rpc("questions.respond", { ...answer, answers: {} })
  const beforeAnswer = await wroteAt()
  expect(await send(shop.chat, billing, "Hi")).toMatchObject({ isError: true, text: LIMIT_REACHED })
  await rpc("questions.respond", answer)
  expect(await wroteAt()).toBeGreaterThan(beforeAnswer!)
  expect((await send(shop.chat, billing, "Hi")).isError).toBe(false)

  await useUp(shop, billing)
  await rpc("threads.schedule", { threadId: billing.chat, text: "Later", sendAt: "2999-01-01T00:00:00.000Z" })
  expect((await send(shop.chat, billing, "Hi")).isError).toBe(false)
})

test("an answer without the user's mark does not count as the user writing", async () => {
  const { project, rpc, run } = app()
  const shop = await project("Shop", false)
  await rpc("threads.send", { threadId: shop.chat, prompt: "Ask" }, false)
  await expect.poll(() => held.has(shop.chat)).toBe(true)
  await rpc("questions.respond", { requestId: `question-${shop.chat}`, answers: { q: ["Yes"] } }, false)
  expect(await run(Messages.use((messages) => messages.userWroteAt(shop.chat)))).toBeNull()
})

test("a message an agent sends from a paired machine does not open the limit", async () => {
  const { project, rpc, send, idle, useUp } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  await useUp(shop, billing)
  const by = "thread:elsewhere"
  await rpc("threads.send", { threadId: shop.chat, prompt: "Hi", by })
  await idle(shop.chat)
  await rpc("threads.steer", { threadId: shop.chat, text: "Hi", by })
  await idle(shop.chat)
  await rpc("threads.queue", { threadId: shop.chat, text: "Hi", by })
  expect(await send(shop.chat, billing, "Hi")).toMatchObject({ isError: true, text: LIMIT_REACHED })
})

test("search hides the threads of a project that takes no messages", async () => {
  const { run, project, folderThread, tool, rpc } = app()
  const shop = await project("Shop", true)
  const secret = await project("Secret plan", false)
  const theirs = await folderThread(secret.id)
  await run(Threads.use((threads) => threads.update({ id: theirs, title: "Secret plan worker" })))
  const loose = await folderThread(null)
  const found = async (from: string) =>
    (JSON.parse((await tool(from, "search_threads", { query: "Secret plan" })).text) as Array<{ id: string }>)
      .map(({ id }) => id)
      .toSorted()

  for (const from of [shop.chat, await folderThread(shop.id), loose]) expect(await found(from)).toEqual([])
  expect(await found(secret.chat)).toEqual([secret.chat, theirs].toSorted())
  expect(await found(theirs)).toEqual([secret.chat, theirs].toSorted())

  await rpc("projects.update", { id: secret.id, peerMessages: true })
  expect(await found(shop.chat)).toEqual([theirs])
  expect(await found(loose)).toEqual([secret.chat, theirs].toSorted())
})

test("a message that was not delivered does not use up the limit", async () => {
  const { project, rpc, send, idle, useUp, stallStart } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  await useUp(shop, billing, 1)

  const declined = await stallStart()
  const first = send(shop.chat, billing, "Declined")
  await declined.reached
  await rpc("projects.update", { id: billing.id, peerMessages: false })
  declined.go()
  expect((await first).isError).toBe(true)
  await rpc("projects.update", { id: billing.id, peerMessages: true })

  const stopped = await stallStart()
  const second = send(shop.chat, billing, "Stopped")
  await stopped.reached
  expect(await send(billing.chat, shop, "Meanwhile")).toMatchObject({ isError: true, text: LIMIT_REACHED })
  await rpc("threads.interrupt", { threadId: billing.chat })
  stopped.go()
  expect((await second).isError).toBe(true)

  await idle(billing.chat)
  expect((await send(billing.chat, shop, "The last one")).isError).toBe(false)
  expect(await send(billing.chat, shop, "Too many")).toMatchObject({ isError: true, text: LIMIT_REACHED })
})

test("a message dropped by a reset does not blame the setting", async () => {
  const { project, run, send } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  const runner = await run(AgentRunner)
  vi.spyOn(runner, "steerWhen").mockReturnValueOnce(Effect.succeed(false))
  const refused = await send(shop.chat, billing, "Hi")
  expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("not delivered") })
  expect(refused.text).not.toContain("Messages with other projects")
})

test("a message declined because the project was paused says so", async () => {
  const { project, rpc, send, stallStart } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  const start = await stallStart()
  const sent = send(shop.chat, billing, "Hi")
  await start.reached
  await rpc("projects.update", { id: billing.id, paused: true })
  start.go()
  expect(await sent).toMatchObject({ isError: true, text: expect.stringContaining("is paused") })
})

test("a project stopped while a message was starting it stays stopped until the user writes", async () => {
  const { project, rpc, send, received, idle, stallStart } = app()
  const shop = await project("Shop", true)
  const billing = await project("Billing", true)
  const start = await stallStart()
  const sent = send(shop.chat, billing, "Hi")
  await start.reached
  await rpc("threads.interrupt", { threadId: billing.chat })
  start.go()
  expect((await sent).isError).toBe(true)

  expect(await send(shop.chat, billing, "Again")).toMatchObject({
    isError: true,
    text: expect.stringContaining("was stopped"),
  })
  expect(await received(billing.chat)).toEqual([])
  await rpc("threads.send", { threadId: billing.chat, prompt: "Go on" })
  await idle(billing.chat)
  expect((await send(shop.chat, billing, "Again")).isError).toBe(false)
})

test("a message queued behind one that never started runs at once, unless the user pressed Stop", async () => {
  const { project, rpc, send, received, idle, stallStart } = app()
  const shop = await project("Shop", true)
  const search = await project("Search", true)
  const billing = await project("Billing", true)

  const declined = await stallStart()
  const first = send(shop.chat, billing, "Declined")
  await declined.reached
  const second = send(search.chat, billing, "Waiting")
  await rpc("projects.update", { id: shop.id, peerMessages: false })
  declined.go()
  expect((await first).isError).toBe(true)
  expect((await second).isError).toBe(false)
  await expect.poll(() => received(billing.chat)).toMatchObject([{ body: "Waiting" }])
  await idle(billing.chat)

  await rpc("projects.update", { id: shop.id, peerMessages: true })
  const stopped = await stallStart()
  const third = send(shop.chat, billing, "Stopped")
  await stopped.reached
  const fourth = send(search.chat, billing, "Too late")
  await rpc("threads.interrupt", { threadId: billing.chat })
  stopped.go()
  expect((await third).isError).toBe(true)
  await fourth
  await idle(billing.chat)
  expect(await received(billing.chat)).toHaveLength(1)
})

test("a project the caller cannot see takes no folders from it, and is not confirmed to exist", async () => {
  const { project, run, folderThread, tool, rpc } = app()
  const shop = await project("Shop", true)
  const billing = await project("Secret billing", false)
  const caller = await folderThread(null)
  const { projectId: folder } = await run(Threads.use((threads) => threads.get(caller)))
  const add = (from: string, id: string) => tool(from, "add_project_folders", { projectId: id, folders: [folder] })
  const linked = async () => (await run(Projects.use((projects) => projects.get(billing.id)))).folderIds

  for (const from of [caller, shop.chat]) {
    const hidden = await add(from, billing.id)
    expect(hidden.isError).toBe(true)
    expect(hidden.text.replace(billing.id, "ID")).toBe((await add(from, "nobody")).text.replace("nobody", "ID"))
    expect(hidden.text).not.toContain("Secret billing")
  }
  expect(await linked()).toEqual([])

  await rpc("projects.update", { id: billing.id, peerMessages: true })
  expect((await add(caller, billing.id)).isError).toBe(false)
  expect(await linked()).toEqual([folder])
})

test("a taken name does not reveal a project the caller cannot see", async () => {
  const { project, folderThread, tool, rpc } = app()
  const shop = await project("Shop", true)
  const billing = await project("Secret Billing", false)
  const make = (from: string) => tool(from, "create_project", { name: "secret billing" })
  for (const from of [shop.chat, await folderThread(null)]) {
    const refused = await make(from)
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("is taken") })
    expect(refused.text).not.toContain(billing.id)
    expect(refused.text).not.toContain("Secret Billing")
  }
  await rpc("projects.update", { id: billing.id, peerMessages: true })
  expect((await make(shop.chat)).text).toContain(billing.id)
  await rpc("projects.update", { id: billing.id, archived: true })
  expect((await make(shop.chat)).text).not.toMatch(new RegExp(`archived|${billing.id}`))
  expect((await make(billing.chat)).text).toContain(billing.id)
})
