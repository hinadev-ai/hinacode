import {
  ArtifactError,
  ArtifactFeedbackSchema,
  ArtifactSchema,
  type ArtifactStore,
  type ListedArtifact,
  normalizeArtifactPath,
} from "@hinacode/artifacts"
import { Effect } from "effect"
import { Peers } from "../../remote/peers.ts"
import { Artifacts } from "../../services/Artifacts.ts"
import { Threads } from "../../services/Threads.ts"
import { threadReach } from "./threadReach.ts"

const SharedArtifactSchema = ArtifactSchema.omit({ author: true })

export const artifactsAcrossMachines = Effect.gen(function* () {
  const { store } = yield* Artifacts
  const threads = yield* Threads
  const peers = yield* Peers
  const { elsewhere } = yield* threadReach

  const reachableBy = (callerId: string) =>
    Effect.gen(function* () {
      const caller = yield* threads.get(callerId)
      const [reachable, artifacts] = yield* Effect.all([elsewhere(caller), peers.ask("artifacts.list", undefined)], {
        concurrency: "unbounded",
      })
      const places = new Map(reachable.map(({ thread, machine }) => [thread.id, machine]))
      return artifacts.flatMap((artifact): ReadonlyArray<ListedArtifact> => {
        const { threadId, environmentId = "" } = artifact
        if (threadId === undefined || !places.has(threadId)) return []
        const machine = places.get(threadId) ?? { id: environmentId, name: "another machine" }
        return [{ ...SharedArtifactSchema.parse(artifact), machine }]
      })
    }).pipe(Effect.orElseSucceed((): ReadonlyArray<ListedArtifact> => []))

  const answer = <A>(asked: Effect.Effect<A, { readonly message: string }>) =>
    Effect.runPromise(Effect.mapError(asked, ({ message }) => new ArtifactError(message)))

  return (callerId: string) =>
    Effect.map(Effect.cached(reachableBy(callerId)), (reachable): ArtifactStore => {
      const others = () => Effect.runPromise(reachable)

      const remote = async (id: string) =>
        (await store.get(id)) === null ? (await others()).find((artifact) => artifact.id === id) : undefined

      const refuseRemote = async (id: string) => {
        const artifact = await remote(id)
        if (artifact === undefined) return
        throw new ArtifactError(
          `Artifact ${id} is on ${artifact.machine?.name}, so it cannot be changed from here. Ask its thread ${artifact.threadId} with send_to_thread.`,
        )
      }

      return {
        ...store,
        get: async (id) => (await store.get(id)) ?? (await remote(id)) ?? null,
        list: async (threadId) => {
          const here = await store.list(threadId)
          if (threadId !== undefined) return here
          const ids = new Set(here.map(({ id }) => id))
          return [...here, ...(await others()).filter(({ id }) => !ids.has(id))].toSorted((a, b) =>
            b.updatedAt.localeCompare(a.updatedAt),
          )
        },
        file: async (id, path) => {
          const artifact = await remote(id)
          if (artifact === undefined) return store.file(id, path)
          const file = artifact.files.find((each) => each.path === normalizeArtifactPath(path))
          if (file === undefined) return null
          const { dataUrl } = await answer(peers.ask("artifacts.file", { id, path: file.path }))
          const { version, revision, kind } = artifact
          const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64")
          return { bytes, type: file.type, version, revision, kind }
        },
        feedback: async (id) =>
          (await remote(id)) === undefined
            ? store.feedback(id)
            : ArtifactFeedbackSchema.parse(await answer(peers.ask("artifacts.feedback", { id }))),
        readData: async (id, filter) =>
          (await remote(id)) === undefined
            ? store.readData(id, filter)
            : [...(await answer(peers.ask("artifacts.readData", { id, ...filter })))],
        publish: async (input) => {
          if (input.id !== undefined) await refuseRemote(input.id)
          return store.publish(input)
        },
        comment: async (id, input) => {
          await refuseRemote(id)
          return store.comment(id, input)
        },
        writeData: async (id, write) => {
          await refuseRemote(id)
          return store.writeData(id, write)
        },
      }
    })
})
