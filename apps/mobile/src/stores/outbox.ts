import { needsChoice, Outbox, type OutboxMessage, unreachableMachine } from "@shared/outbox.ts"
import type { RpcRequest } from "@shared/contract.ts"
import { setStringAsync } from "expo-clipboard"
import { randomUUID } from "expo-crypto"
import { create } from "zustand"
import { confirmAction } from "@/lib/confirm"
import { call, type Server, useConnection } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { makeOutboxStore } from "@/lib/outbox-store"
import { outboxFiles } from "@/lib/storage"
import { useBanner } from "@/stores/banner"
import { useDrafts } from "@/stores/drafts"
import { useThreads } from "@/stores/threads"

interface OutboxState {
  readonly messages: readonly OutboxMessage[]
  readonly sending: ReadonlySet<string>
}

export const useOutbox = create<OutboxState>()(() => ({ messages: [], sending: new Set() }))

export const machineOf = (server: Pick<Server, "id" | "environmentId">) => server.environmentId ?? server.id

export const serverOf = (servers: readonly Server[], machine: string) =>
  servers.find((server) => server.environmentId === machine || server.id === machine)

const isReachable = (machine: string) =>
  serverOf(useConnection.getState().servers, machine)?.status === "connected"

function announceExistingWorktree({ threadId, workspace }: RpcRequest<"threads.deliver">) {
  const thread = useThreads.getState().byId[threadId]
  if (workspace?.mode !== "local" || !thread?.worktreeId) return
  useBanner.getState().show({
    kind: "worktree",
    title: thread.title,
    body: copy("thread_works_in_existing_worktree"),
  })
}

function showDeletedThread({ id, text, status }: OutboxMessage) {
  if (status.type !== "failed" || status.reason !== "gone") return
  confirmAction(
    copy("outbox_gone"),
    text,
    copy("outbox_copy"),
    () => void setStringAsync(text).then(() => outbox.take(id)).catch(report),
    { destructive: false },
  )
}

export const outbox = new Outbox({
  store: makeOutboxStore(outboxFiles),
  call: async (machine, method, payload) => {
    const server = serverOf(useConnection.getState().servers, machine)
    if (server === undefined) throw unreachableMachine()
    const result = await call(method, payload, { server: server.id })
    if (method === "threads.deliver") announceExistingWorktree(payload as RpcRequest<"threads.deliver">)
    return result
  },
  isReachable,
  newId: randomUUID,
  describeError: errorText,
  onChange: (messages, sending) => {
    const before = new Set(useOutbox.getState().messages.filter(needsChoice).map(({ id }) => id))
    useOutbox.setState({ messages, sending })
    for (const message of messages) if (!before.has(message.id)) showDeletedThread(message)
  },
})

const report = (cause: unknown) => console.error("Could not read waiting messages", cause)

const machinesOf = (servers: readonly Server[]) =>
  new Set(servers.flatMap(({ id, environmentId }) => (environmentId === null ? [id] : [id, environmentId])))

function clearQueuedDrafts() {
  const { byThreadId, setText } = useDrafts.getState()
  for (const { threadId, text } of useOutbox.getState().messages)
    if (text !== "" && byThreadId[threadId]?.trim() === text) setText(threadId, "")
}

export function startOutbox() {
  const { servers } = useConnection.getState()
  if (servers.length > 0) outbox.keepMachines(machinesOf(servers)).catch(report)
  outbox.refresh().then(clearQueuedDrafts).then(() => outbox.wake()).catch(report)
  useConnection.subscribe((state, previous) => {
    if (state.servers === previous.servers) return
    const machines = machinesOf(state.servers)
    if ([...machinesOf(previous.servers)].some((machine) => !machines.has(machine)))
      outbox.keepMachines(machines).catch(report)
    for (const server of state.servers) {
      const before = previous.servers.find(({ id }) => id === server.id)
      if (server.status === "connected" && before?.status !== "connected")
        outbox.wake(machineOf(server)).catch(report)
    }
  })
}
