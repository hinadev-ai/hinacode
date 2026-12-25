import type { RpcMethod, RpcRequest, RpcResponse } from "./contract.ts"
import {
  type AccessMode,
  type Attachment,
  isThreadBusy,
  isWiderAccess,
  type Thread,
  type WorkspaceChoice,
} from "./domain.ts"
import { accessToSend } from "./accessChanges.ts"
import { pressedStop, stoppedSince } from "./threadLifecycle.ts"

export const OUTBOX_MAX_FILE_BYTES = 10 * 1024 * 1024
const MIN_RETRY_MS = 1_000
const MAX_RETRY_MS = 60_000
const LOCAL_FILE = "local:"

export interface OutboxFile {
  readonly name: string
  readonly dataUrl: string
}

export type OutboxFailure = "archived" | "reset" | "gone" | "access" | "stopped" | "refused"

export type OutboxStatus =
  | { readonly type: "waiting" }
  | { readonly type: "attempted"; readonly repeatable: boolean }
  | {
      readonly type: "failed"
      readonly reason: OutboxFailure
      readonly message: string
      readonly attempted?: boolean
    }

export interface OutboxMessage {
  readonly id: string
  readonly seq: number
  readonly machine: string
  readonly threadId: string
  readonly text: string
  readonly attachments: ReadonlyArray<Attachment>
  readonly files: ReadonlyArray<OutboxFile>
  readonly workspace: WorkspaceChoice | null
  readonly steer: boolean
  readonly seen: string | null
  readonly reopen: boolean
  readonly access: AccessMode
  readonly stop: number | null
  readonly status: OutboxStatus
}

export type NewOutboxMessage = Pick<
  OutboxMessage,
  | "machine"
  | "threadId"
  | "text"
  | "attachments"
  | "files"
  | "workspace"
  | "steer"
  | "seen"
  | "reopen"
  | "access"
  | "stop"
>

export interface OutboxStore {
  readonly list: () => Promise<ReadonlyArray<OutboxMessage>>
  readonly add: (message: Omit<OutboxMessage, "seq">) => Promise<void>
  readonly change: (id: string, update: (message: OutboxMessage) => OutboxMessage | null) => Promise<void>
  readonly exclusive: (name: string, work: () => Promise<void>) => Promise<void>
}

export interface OutboxOptions {
  readonly store: OutboxStore
  readonly call: <M extends RpcMethod>(
    machine: string,
    method: M,
    payload: RpcRequest<M>,
    threadId: string,
  ) => Promise<RpcResponse<M>>
  readonly isReachable: (machine: string) => boolean
  readonly newId: () => string
  readonly describeError: (cause: unknown) => string
  readonly onChange: (messages: ReadonlyArray<OutboxMessage>, sending: ReadonlySet<string>) => void
}

type Outcome =
  | { readonly type: "sent" }
  | { readonly type: "later" }
  | { readonly type: "stop" }
  | Extract<OutboxStatus, { type: "failed" }>

export class OutboxFilesTooLargeError extends Error {}

export const unreachableMachine = () => Object.assign(new Error("The machine is not connected"), { tag: "Offline" })

export const isLocalFile = (attachment: Pick<Attachment, "path">) => attachment.path.startsWith(LOCAL_FILE)

export const fileBytes = (dataUrl: string) => {
  const data = dataUrl.slice(dataUrl.indexOf(",") + 1)
  return Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0)
}

export const localFile = (id: string, { name, dataUrl }: OutboxFile): Attachment => {
  const mime = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? "application/octet-stream"
  return {
    id,
    name,
    path: `${LOCAL_FILE}${id}`,
    mime,
    kind: mime.startsWith("image/") ? "image" : "file",
    bytes: fileBytes(dataUrl),
  }
}

export const seenOf = (thread: Pick<Thread, "status" | "turnEndedAt" | "updatedAt" | "forkedFrom">) =>
  thread.turnEndedAt ?? (isThreadBusy(thread.status) || thread.forkedFrom !== null ? thread.updatedAt : null)

export const unsentText = (current: string, sent: string) =>
  current.startsWith(sent) ? current.slice(sent.length).trimStart() : current

export const needsChoice = ({ status }: OutboxMessage) =>
  status.type === "failed" || (status.type === "attempted" && !status.repeatable)

export const mayHaveArrived = ({ status }: OutboxMessage) =>
  status.type === "attempted" || (status.type === "failed" && status.attempted === true)

const isStopped = ({ status }: OutboxMessage) => status.type === "failed" && status.reason === "stopped"

const beforeFailure = ({ status }: OutboxMessage): OutboxStatus =>
  status.type === "failed" && status.attempted ? { type: "attempted", repeatable: true } : { type: "waiting" }

const connectionTags: ReadonlySet<string> = new Set([
  "Offline",
  "Timeout",
  "Unauthorized",
  "RemoteBusy",
  "NotReady",
  "EnvironmentOffline",
  "EnvironmentUnauthorized",
  "EnvironmentIncompatible",
])

const failureOf = (tag: string, message: string): OutboxFailure => {
  if (tag === "ThreadArchivedError") return "archived"
  if (tag === "ThreadResetError") return "reset"
  if (tag === "ThreadAccessError") return "access"
  if (tag === "ThreadStoppedError") return "stopped"
  return tag === "NotFoundError" && message.startsWith("No thread ") ? "gone" : "refused"
}

const describe = (cause: unknown) => ({
  tag: typeof cause === "object" && cause !== null && "tag" in cause ? String(cause.tag) : "",
  message: cause instanceof Error ? cause.message : String(cause),
})

const failed = (reason: OutboxFailure, message = ""): Outcome => ({ type: "failed", reason, message })

const threadKey = ({ machine, threadId }: Pick<OutboxMessage, "machine" | "threadId">) => `${machine} ${threadId}`

export class Outbox {
  private readonly options: OutboxOptions
  private messages: ReadonlyArray<OutboxMessage> = []
  private readonly sending = new Set<string>()
  private readonly delivered = new Set<string>()
  private readonly unsavedAttempts = new Set<string>()
  private readonly draining = new Map<string, { again: boolean }>()
  private readonly retries = new Map<string, { attempt: number; timer: ReturnType<typeof setTimeout> | undefined }>()

  constructor(options: OutboxOptions) {
    this.options = options
  }

  async refresh() {
    this.messages = (await this.options.store.list())
      .filter(({ id }) => !this.delivered.has(id))
      .map((message) =>
        this.unsavedAttempts.has(message.id) && message.status.type === "waiting"
          ? { ...message, status: { type: "attempted" as const, repeatable: true } }
          : message,
      )
      .sort((a, b) => a.seq - b.seq)
    this.publish()
  }

  async enqueue(message: NewOutboxMessage) {
    const bytes = message.files.reduce((sum, { dataUrl }) => sum + fileBytes(dataUrl), 0)
    if (bytes > OUTBOX_MAX_FILE_BYTES) throw new OutboxFilesTooLargeError()
    await this.options.store.add({ ...message, id: this.options.newId(), status: { type: "waiting" } })
    await this.refresh().catch((cause: unknown) => console.error("Could not read waiting messages", cause))
    this.drain(message)
  }

  async wake(machine?: string) {
    await this.refresh()
    const threads = new Map(
      this.messages
        .filter((message) => machine === undefined || message.machine === machine)
        .map((message) => [threadKey(message), message]),
    )
    for (const [key, message] of threads) {
      this.forgetRetry(key)
      this.drain(message)
    }
  }

  async take(id: string) {
    let taken: OutboxMessage | null = null
    await this.options.store.change(id, (message) => {
      taken = message
      return null
    })
    if (this.unsavedAttempts.has(id) && taken !== null)
      taken = { ...(taken as OutboxMessage), status: { type: "attempted", repeatable: true } }
    await this.refresh()
    const message = taken as OutboxMessage | null
    if (message !== null) this.drain(message)
    return message
  }

  async hold(threadId: string) {
    await this.refresh()
    for (const { id } of this.messages.filter((message) => message.threadId === threadId))
      await this.options.store.change(id, (message) =>
        needsChoice(message)
          ? message
          : {
              ...message,
              status: { type: "failed", reason: "stopped", message: "", attempted: mayHaveArrived(message) },
            },
      )
    await this.refresh()
  }

  async retry(id: string, shown: Pick<Thread, "id" | "accessMode" | "lastStop"> | undefined) {
    let retried: OutboxMessage | null = null
    await this.options.store.change(id, (message) => {
      if (!needsChoice(message)) return message
      const { status } = message
      const changed = status.type === "failed" && (status.reason === "archived" || status.reason === "reset")
      retried = message
      return {
        ...message,
        reopen: changed || message.reopen,
        access: status.type === "failed" && status.reason === "access" && shown ? accessToSend(shown) : message.access,
        stop: shown ? pressedStop(shown) : message.stop,
        status: beforeFailure(message),
      }
    })
    const message = retried as OutboxMessage | null
    if (message !== null && isStopped(message))
      for (const { id: other } of this.messages.filter(({ threadId }) => threadId === message.threadId))
        await this.options.store.change(other, (held) =>
          isStopped(held) ? { ...held, status: beforeFailure(held) } : held,
        )
    await this.refresh()
    if (message !== null) this.drain(message)
  }

  async keepMachines(machines: ReadonlySet<string>) {
    await this.refresh()
    for (const { id, machine } of this.messages) {
      if (!machines.has(machine)) await this.options.store.change(id, () => null)
    }
    await this.refresh()
  }

  private publish() {
    this.options.onChange(this.messages, new Set(this.sending))
  }

  private drain(thread: Pick<OutboxMessage, "machine" | "threadId">) {
    const key = threadKey(thread)
    const running = this.draining.get(key)
    if (running !== undefined) {
      running.again = true
      return
    }
    const run = { again: false }
    this.draining.set(key, run)
    void this.options.store
      .exclusive(key, () => this.sendInOrder(key, thread.machine))
      .catch((cause: unknown) => {
        console.error("Could not send waiting messages", cause)
        this.retryLater(key, thread)
      })
      .finally(() => {
        this.draining.delete(key)
        if (run.again) this.drain(thread)
      })
  }

  private async sendInOrder(key: string, machine: string) {
    while (this.options.isReachable(machine)) {
      await this.refresh()
      const head = this.messages.find((message) => threadKey(message) === key)
      if (head === undefined || needsChoice(head)) return
      const claimed = await this.claim(head.id, true).catch((cause: unknown) => {
        console.error("Could not save that a message is being sent", cause)
        this.unsavedAttempts.add(head.id)
        return head
      })
      if (claimed === null) continue
      this.sending.add(head.id)
      this.publish()
      try {
        const outcome = await this.deliver(claimed, mayHaveArrived(head))
        if (outcome.type === "later") return this.retryLater(key, claimed)
        if (outcome.type === "stop") return
        this.forgetRetry(key)
        if (outcome.type === "sent") await this.forgetSent(claimed)
        else
          await this.options.store.change(claimed.id, (message) => ({
            ...message,
            status: isStopped(message) ? { ...message.status, attempted: false } : outcome,
          }))
      } finally {
        this.sending.delete(head.id)
        await this.refresh()
      }
    }
  }

  private async claim(id: string, repeatable: boolean) {
    let claimed: OutboxMessage | null = null
    await this.options.store.change(id, (message) => {
      if (needsChoice(message)) return message
      claimed = { ...message, status: { type: "attempted", repeatable } }
      return claimed
    })
    return claimed as OutboxMessage | null
  }

  private async forgetSent({ id, machine, threadId }: OutboxMessage) {
    let stoppedMeanwhile = false
    this.delivered.add(id)
    await this.options.store
      .change(id, (message) => {
        stoppedMeanwhile = isStopped(message)
        return null
      })
      .catch((cause: unknown) => console.error("Could not clean up a sent message", cause))
    if (stoppedMeanwhile)
      await this.options
        .call(machine, "threads.interrupt", { threadId }, threadId)
        .catch((cause: unknown) => console.error("Could not stop a thread again", cause))
  }

  private retryLater(key: string, thread: Pick<OutboxMessage, "machine" | "threadId">) {
    const attempt = this.retries.get(key)?.attempt ?? 0
    this.forgetRetry(key)
    const timer = this.options.isReachable(thread.machine)
      ? setTimeout(() => this.drain(thread), Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** attempt))
      : undefined
    this.retries.set(key, { attempt: attempt + 1, timer })
  }

  private forgetRetry(key: string) {
    clearTimeout(this.retries.get(key)?.timer)
    this.retries.delete(key)
  }

  private outcomeOf(cause: unknown): Outcome {
    const { tag, message } = describe(cause)
    return connectionTags.has(tag)
      ? { type: "later" }
      : failed(failureOf(tag, message), this.options.describeError(cause))
  }

  private async deliver(message: OutboxMessage, attempted: boolean): Promise<Outcome> {
    const { id, machine, threadId, text, attachments, files, workspace, steer, seen, reopen, access, stop } = message
    try {
      await this.options.call(
        machine,
        "threads.deliver",
        {
          id,
          threadId,
          text,
          attachments,
          files,
          workspace: workspace ?? undefined,
          steer,
          seen,
          reopen,
          access,
          stop,
        },
        threadId,
      )
      return { type: "sent" }
    } catch (cause) {
      if (describe(cause).tag !== "SchemaError") return this.outcomeOf(cause)
      if (!attempted) return this.deliverToOlderVersion(message)
      await this.claim(id, false)
      return { type: "stop" }
    }
  }

  private async deliverToOlderVersion(message: OutboxMessage): Promise<Outcome> {
    const { id, machine, threadId, text, workspace } = message
    const call: OutboxOptions["call"] = (...args) => this.options.call(...args)
    let thread: Thread | undefined
    const attachments = [...message.attachments]
    try {
      thread =
        (await call(machine, "threads.list", undefined, threadId)).find((listed) => listed.id === threadId) ??
        (await call(machine, "threads.sidechats", undefined, threadId)).find((listed) => listed.id === threadId)
      if (thread === undefined) return failed("gone")
      if (!message.reopen) {
        if (thread.status === "archived") return failed("archived")
        if (message.seen !== null && seenOf(thread) === null) return failed("reset")
      }
      if (stoppedSince(thread, message.stop)) return failed("stopped")
      if (isWiderAccess(thread.accessMode, message.access)) return failed("access")
      for (const source of message.files)
        attachments.push(await call(machine, "attachments.stage", { threadId, source }, threadId))
    } catch (cause) {
      return this.outcomeOf(cause)
    }
    if ((await this.claim(id, false)) === null) return { type: "stop" }
    try {
      if (isThreadBusy(thread.status))
        await call(
          machine,
          message.steer ? "threads.steer" : "threads.queue",
          { threadId, text, attachments },
          threadId,
        )
      else
        await call(
          machine,
          "threads.send",
          { threadId, prompt: text, attachments, workspace: workspace ?? undefined },
          threadId,
        )
      return { type: "sent" }
    } catch (cause) {
      const outcome = this.outcomeOf(cause)
      return outcome.type === "later" ? { type: "stop" } : outcome
    }
  }
}
