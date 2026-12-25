import { Clock, Context, Effect, Layer, Option, Schema, Semaphore } from "effect"
import type {
  Attachment,
  CheckoutTarget,
  PlacedDraft,
  RunsOn,
  Thread,
  WorkspaceChoice,
} from "../../../shared/domain.ts"
import { toCheckoutTarget } from "../../../shared/domain.ts"
import { type AttachmentError, Attachments } from "../Attachments.ts"
import type { NotFoundError, PersistenceError } from "../errors.ts"
import { Git } from "../Git.ts"
import { Projects } from "../Projects.ts"
import { Secrets, threadSecretPrefix } from "../Secrets.ts"
import { isSecretReference } from "../ThreadSecrets.ts"
import { Settings } from "../Settings.ts"
import { Threads } from "../Threads.ts"
import { Worktrees } from "../Worktrees.ts"
import { type Memory, readMemory } from "./memory.ts"
import { SandboxMachineError, Sandboxes, type SetupError } from "./Sandboxes.ts"

const GIB = 1024 ** 3
export const THREAD_NEEDS_BYTES = 2.5 * GIB
const LEAST_RESERVE_BYTES = 2 * GIB
const RESERVED_SHARE = 1 / 8
const STILL_GROWING_MS = 2 * 60_000

export class ShortOnMemoryError extends Schema.TaggedError<ShortOnMemoryError>()("ShortOnMemoryError", {
  available: Schema.Number,
  needed: Schema.Number,
}) {
  override get message(): string {
    const gigabytes = (bytes: number) => (bytes / GIB).toFixed(1)
    return `This machine has ${gigabytes(this.available)} GB of memory free, and HinaCode starts another thread here only with ${gigabytes(this.needed)} GB free. Stop a thread, or run this one on a cloud sandbox.`
  }
}

export class Placement extends Context.Service<
  Placement,
  {
    readonly decide: (
      projectId: string,
      wanted?: RunsOn,
      ownerProjectId?: string | null,
    ) => Effect.Effect<RunsOn, PersistenceError>
    readonly requireMemory: (
      projectId: string,
      ownerProjectId?: string | null,
    ) => Effect.Effect<void, PersistenceError | ShortOnMemoryError>
    readonly admitDraft: (thread: Thread, count?: number) => Effect.Effect<void, PersistenceError | ShortOnMemoryError>
    readonly place: (input: {
      readonly threadId: string
      readonly attachments: ReadonlyArray<Attachment>
      readonly workspace?: WorkspaceChoice | undefined
      readonly count?: number | undefined
      readonly runOn?: RunsOn | undefined
    }) => Effect.Effect<PlacedDraft, SetupError | NotFoundError | AttachmentError>
  }
>()("hinacode/Placement") {}

export const make = (memory: Effect.Effect<Memory>) =>
  Effect.gen(function* () {
    const settings = yield* Settings
    const projects = yield* Projects
    const threads = yield* Threads
    const attachments = yield* Attachments
    const worktrees = yield* Worktrees
    const sandboxes = yield* Sandboxes
    const secrets = yield* Secrets
    const git = yield* Git
    const deciding = Semaphore.makeUnsafe(1)
    const admitted = new Set<string>()
    let begun: ReadonlyArray<number> = []

    const shortage = (count: number) =>
      Effect.gen(function* () {
        const { available, total } = yield* memory
        const now = yield* Clock.currentTimeMillis
        begun = begun.filter((at) => now - at < STILL_GROWING_MS)
        const reserve = Math.max(LEAST_RESERVE_BYTES, total * RESERVED_SHARE)
        const needed = reserve + THREAD_NEEDS_BYTES * (begun.length + count)
        return available < needed ? new ShortOnMemoryError({ available, needed }) : null
      })

    const beginHere = (count: number) =>
      Effect.map(Clock.currentTimeMillis, (now): RunsOn => {
        begun = [...begun, ...Array.from({ length: count }, () => now)]
        return "here"
      })

    const canRunInCloud = (projectId: string) =>
      Effect.map(projects.listWithRepositories, (all) =>
        all.some(({ id, kind, repository }) => id === projectId && kind === "folder" && repository !== undefined),
      )

    const placementFor = (ownerProjectId: string | null | undefined) =>
      Effect.gen(function* () {
        if (ownerProjectId !== undefined && ownerProjectId !== null) {
          const owner = yield* projects
            .get(ownerProjectId)
            .pipe(Effect.catchTag("NotFoundError", () => Effect.succeed(null)))
          if (owner?.placement !== undefined && owner.placement !== null) return owner.placement
        }
        return (yield* settings.get).sandboxes.placement
      })

    const decide = (projectId: string, wanted?: RunsOn, ownerProjectId?: string | null, count = 1) =>
      Semaphore.withPermit(
        deciding,
        Effect.gen(function* () {
          if (wanted === "cloud") return wanted
          const placement = yield* placementFor(ownerProjectId)
          if (wanted === "here" || placement === "local" || !(yield* canRunInCloud(projectId)))
            return yield* beginHere(count)
          if (placement === "cloud" || (yield* shortage(count)) !== null) return "cloud"
          return yield* beginHere(count)
        }),
      )

    const requireMemory = (projectId: string, ownerProjectId?: string | null, count = 1) =>
      Semaphore.withPermit(
        deciding,
        Effect.gen(function* () {
          const placement = yield* placementFor(ownerProjectId)
          if (placement !== "local" && (yield* canRunInCloud(projectId))) {
            const short = yield* shortage(count)
            if (short !== null) return yield* short
          }
          yield* beginHere(count)
        }),
      )

    const admitDraft = (thread: Thread, count = 1) =>
      thread.status !== "draft" || admitted.delete(thread.id)
        ? Effect.void
        : requireMemory(thread.projectId, thread.ownerProjectId, count)

    const requireOnGitHub = (projectId: string, target: CheckoutTarget) =>
      Effect.gen(function* () {
        if (target._tag !== "branch") return
        const name = target.ref.replace(/^origin\//, "")
        const { rootPath } = yield* projects.get(projectId)
        const found = yield* Effect.option(git.remote(rootPath, ["ls-remote", "origin", `refs/heads/${name}`]))
        if (Option.isNone(found)) return
        const [sha = ""] = found.value.trim().split(/\s/)
        if (sha === "")
          return yield* new SandboxMachineError({
            message: `"${name}" is not a branch on GitHub, so a cloud sandbox cannot check it out. Push it, or pick another branch.`,
          })
        if (name !== target.ref) return
        const ahead = yield* git
          .run(rootPath, [
            "rev-list",
            "--count",
            "--ignore-missing",
            `refs/heads/${name}`,
            `^${sha}`,
            `^refs/remotes/origin/${name}`,
          ])
          .pipe(
            Effect.map(Number),
            Effect.orElseSucceed(() => 0),
          )
        if (ahead > 0)
          return yield* new SandboxMachineError({
            message: `"${name}" has commits that are not on GitHub, so a cloud sandbox would start without them. Push them, or pick another branch.`,
          })
      })

    const inFreshClone = ({ mode, target }: WorkspaceChoice, forksBranch: boolean): WorkspaceChoice => {
      if (target._tag !== "branch") return { mode, target }
      const name = target.ref.replace(/^origin\//, "")
      return { mode, target: { ...target, ref: forksBranch ? `origin/${name}` : name } }
    }

    const secretsOf = (threadId: string) =>
      Effect.gen(function* () {
        const prefix = threadSecretPrefix(threadId)
        const names = yield* secrets.namesUnder(prefix)
        const found = yield* Effect.forEach(names, (name) =>
          Effect.map(
            secrets.get(`${prefix}${name}`),
            Option.map((value) => ({ name, value })),
          ),
        )
        const values = found.flatMap(Option.toArray)
        const reference = values.find(({ value }) => isSecretReference(value))
        if (reference !== undefined)
          return yield* new SandboxMachineError({
            message: `"${reference.name}" is a 1Password reference, which a cloud sandbox cannot read. Run this thread on this machine, or save the key itself as the secret.`,
          })
        return values
      })

    const place: (typeof Placement.Service)["place"] = (input) =>
      threads.whilePlacing(input.threadId, placeDraft(input))

    const placeDraft: (typeof Placement.Service)["place"] = ({
      threadId,
      attachments: files,
      workspace,
      count = 1,
      runOn,
    }) =>
      Effect.gen(function* () {
        const thread = yield* threads.get(threadId)
        const stays = { thread, attachments: files, workspace }
        if (thread.status !== "draft") return stays
        if ((yield* decide(thread.projectId, runOn, thread.ownerProjectId, count)) === "here") {
          admitted.add(threadId)
          return stays
        }
        const branch = yield* worktrees
          .currentBranch(thread.projectId)
          .pipe(Effect.option, Effect.map(Option.getOrNull))
        const races = count > 1
        const chosen: WorkspaceChoice | undefined =
          workspace ?? (races || branch === null ? undefined : { mode: "local", target: toCheckoutTarget(branch) })
        if (chosen !== undefined) yield* requireOnGitHub(thread.projectId, chosen.target)
        const forksBranch = races || chosen?.mode === "worktree"
        const there = chosen && inFreshClone(chosen, forksBranch)
        const { provider, model, effort, fastMode, accessMode } = thread
        const threadSecrets = yield* secretsOf(threadId)
        const moved = yield* sandboxes.draftThread({
          projectId: thread.projectId,
          branch: !forksBranch && there?.target._tag === "branch" ? there.target.ref : null,
          ownerProjectId: thread.ownerProjectId,
          options: { provider, model, effort, fastMode, accessMode },
          secrets: threadSecrets,
          files: yield* Effect.forEach(files, (attachment) =>
            Effect.map(attachments.read(attachment.path), ({ dataUrl }) => ({ attachment, dataUrl })),
          ),
        })
        yield* secrets
          .clearUnder(threadSecretPrefix(threadId))
          .pipe(Effect.catch((error) => Effect.logWarning("could not clear a placed draft's secrets", error)))
        return { ...moved, workspace: there }
      })

    return Placement.of({ decide, requireMemory, admitDraft, place })
  })

export const layer = Layer.effect(Placement, make(readMemory))
