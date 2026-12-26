import { Context, Effect, Layer, Option } from "effect"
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
import { readAvailableMemory } from "./memory.ts"
import { SandboxMachineError, Sandboxes, type SetupError } from "./Sandboxes.ts"

export const LOW_MEMORY_BYTES = 4 * 1024 ** 3

export interface LowMemory {
  readonly availableBytes: number
  readonly shortage: number
}

type Place = { readonly on: "cloud" } | { readonly on: "here"; readonly lowMemory: LowMemory | null }

export class Placement extends Context.Service<
  Placement,
  {
    readonly decide: (
      projectId: string,
      wanted?: RunsOn,
      ownerProjectId?: string | null,
    ) => Effect.Effect<Place, PersistenceError>
    readonly lowMemoryHere: (ownerProjectId?: string | null) => Effect.Effect<LowMemory | null, PersistenceError>
    readonly lowMemoryAtSend: (
      thread: Pick<Thread, "id" | "ownerProjectId">,
    ) => Effect.Effect<LowMemory | null, PersistenceError>
    readonly place: (input: {
      readonly threadId: string
      readonly attachments: ReadonlyArray<Attachment>
      readonly workspace?: WorkspaceChoice | undefined
      readonly count?: number | undefined
      readonly runOn?: RunsOn | undefined
    }) => Effect.Effect<PlacedDraft, SetupError | NotFoundError | AttachmentError>
  }
>()("hinacode/Placement") {}

export const make = (availableMemory: Effect.Effect<number>) =>
  Effect.gen(function* () {
    const settings = yield* Settings
    const projects = yield* Projects
    const threads = yield* Threads
    const attachments = yield* Attachments
    const worktrees = yield* Worktrees
    const sandboxes = yield* Sandboxes
    const secrets = yield* Secrets
    const git = yield* Git
    const chosenHere = new Set<string>()
    let shortage = 0
    let isShort = false

    const lowMemory = Effect.map(availableMemory, (availableBytes): LowMemory | null => {
      const wasShort = isShort
      isShort = availableBytes < LOW_MEMORY_BYTES
      if (!isShort) return null
      if (!wasShort) shortage += 1
      return { availableBytes, shortage }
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

    const decide = (projectId: string, wanted?: RunsOn, ownerProjectId?: string | null) =>
      Effect.gen(function* (): Effect.fn.Return<Place, PersistenceError> {
        if (wanted === "cloud") return { on: "cloud" }
        const placement = yield* placementFor(ownerProjectId)
        if (wanted === "here" || placement === "local") return { on: "here", lowMemory: null }
        const movable = yield* canRunInCloud(projectId)
        if (movable && placement === "cloud") return { on: "cloud" }
        const low = yield* lowMemory
        return movable && low !== null ? { on: "cloud" } : { on: "here", lowMemory: low }
      })

    const lowMemoryHere = (ownerProjectId?: string | null) =>
      Effect.flatMap(placementFor(ownerProjectId), (placement) =>
        placement === "local" ? Effect.succeed(null) : lowMemory,
      )

    const lowMemoryAtSend: (typeof Placement.Service)["lowMemoryAtSend"] = ({ id, ownerProjectId }) =>
      Effect.suspend(() => (chosenHere.has(id) ? Effect.succeed(null) : lowMemoryHere(ownerProjectId)))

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
        const decided = yield* decide(thread.projectId, runOn, thread.ownerProjectId)
        if (decided.on === "here") {
          if (runOn === "here") chosenHere.add(threadId)
          else chosenHere.delete(threadId)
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

    return Placement.of({ decide, lowMemoryHere, lowMemoryAtSend, place })
  })

export const lowMemoryAtFirstTurn = (threadId: string) =>
  Effect.map(Effect.context<Placement | Threads>(), (services) =>
    Effect.gen(function* () {
      const thread = yield* Threads.use((threads) => threads.get(threadId))
      if (thread.sideOf !== null || (yield* Threads.use((threads) => threads.started(threadId)))) return null
      return yield* Placement.use((placement) => placement.lowMemoryAtSend(thread))
    }).pipe(Effect.provideContext(services)),
  )

export const layer = Layer.effect(Placement, make(readAvailableMemory))
