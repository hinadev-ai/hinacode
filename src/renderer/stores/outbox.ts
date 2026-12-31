import { Effect } from "effect"
import { AtomRegistry } from "effect/reactivity"
import { toast } from "sonner"
import { create } from "zustand"
import type { RpcMethod, RpcRequest, RpcResponse } from "../../shared/contract.ts"
import { type EnvironmentStatus, isSwitchedOff } from "../../shared/domain.ts"
import { needsChoice, Outbox, type OutboxMessage, unreachableMachine } from "../../shared/outbox.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { makeOutboxStore, outboxTabs } from "../lib/outboxStore.ts"
import { registry } from "../lib/registry.ts"
import { callPromise, currentBranchAtom, environmentsAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { useDrafts } from "./drafts.ts"
import { trackSend } from "./sending.ts"
import { useThreads } from "./threads.ts"

interface OutboxState {
  readonly messages: ReadonlyArray<OutboxMessage>
  readonly sending: ReadonlySet<string>
}

export const useOutbox = create<OutboxState>()(() => ({ messages: [], sending: new Set() }))

const statuses = new Map<string, EnvironmentStatus>()

const canReach = (status: EnvironmentStatus | undefined) =>
  status !== undefined && (status === "connected" || isSwitchedOff(status))

export const isMachineReachable = (machine: string) => canReach(statuses.get(machine))

const afterDelivery = ({ threadId, workspace }: RpcRequest<"threads.deliver">) => {
  if (workspace?.mode !== "local") return
  const thread = useThreads.getState().byId[threadId]
  if (thread === undefined) return
  registry.refresh(currentBranchAtom(thread.projectId))
  if (thread.worktreeId !== null) toast(m.thread_works_in_existing_worktree())
}

const call = async <M extends RpcMethod>(
  machine: string,
  method: M,
  payload: RpcRequest<M>,
  threadId: string,
): Promise<RpcResponse<M>> => {
  if (!statuses.has(machine)) throw unreachableMachine()
  const send = () => callPromise(method, payload, { environment: machine })
  if (method !== "threads.deliver") return send()
  const result = await trackSend(threadId, send)
  afterDelivery(payload as RpcRequest<"threads.deliver">)
  return result
}

const showDeletedThreads = (messages: ReadonlyArray<OutboxMessage>) => {
  for (const { id, text, status } of messages) {
    if (status.type !== "failed" || status.reason !== "gone") continue
    toast.error(m.outbox_gone(), {
      id: `outbox-${id}`,
      description: text,
      duration: Infinity,
      action: {
        label: m.outbox_copy(),
        onClick: () => void navigator.clipboard.writeText(text).then(() => outbox.take(id)),
      },
      cancel: { label: m.outbox_remove(), onClick: () => void outbox.take(id) },
    })
  }
}

const tabs = outboxTabs()

export const outbox = new Outbox({
  store: makeOutboxStore(tabs),
  call,
  isReachable: isMachineReachable,
  newId: () => crypto.randomUUID(),
  now: Date.now,
  describeError: errorMessage,
  onChange: (messages, sending) => {
    const before = new Set(
      useOutbox
        .getState()
        .messages.filter(needsChoice)
        .map(({ id }) => id),
    )
    useOutbox.setState({ messages, sending })
    showDeletedThreads(messages.filter(({ id }) => !before.has(id)))
  },
})

const report = (cause: unknown) => console.error("Could not read waiting messages", cause)

export const machineChanged = (machine: string, status: EnvironmentStatus) => {
  const reachable = isMachineReachable(machine)
  statuses.set(machine, status)
  if (canReach(status) && !reachable) outbox.wake(machine).catch(report)
}

export const loadMachines = async () => {
  registry.refresh(environmentsAtom)
  const { clouds } = await Effect.runPromise(
    AtomRegistry.getResult(registry, environmentsAtom, { suspendOnWaiting: true }),
  )
  statuses.clear()
  for (const { id, status } of clouds) statuses.set(id, status)
  await outbox.keepMachines(new Set(statuses.keys()))
  await outbox.wake()
}

const clearQueuedDrafts = () => {
  const { byThreadId, discard } = useDrafts.getState()
  for (const { threadId, text, attachments } of useOutbox.getState().messages) {
    const draft = byThreadId[threadId]
    if (draft === undefined || text === "" || draft.text.trim() !== text.trim()) continue
    const addsNothing =
      draft.comments.length === 0 &&
      draft.quotes.length === 0 &&
      draft.attachments.every(({ id }) => attachments.some((sent) => sent.id === id))
    if (addsNothing) discard(threadId)
  }
}

export const startOutbox = () => {
  tabs.onmessage = ({ data }) => {
    if (data === "added") outbox.wake().catch(report)
    else outbox.refresh().catch(report)
  }
  outbox.refresh().then(clearQueuedDrafts).then(loadMachines).catch(report)
}
