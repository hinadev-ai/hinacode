import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Context, Effect, FileSystem, Layer } from "effect"
import { INSTRUCTIONS_FILE, MEMORY_FILE, type Project, type ProjectPlacement } from "../../shared/domain.ts"
import { instructionsStarter, memoryStarter } from "../agents/projectInstructions.ts"
import { type PersistenceError, persistence } from "./errors.ts"
import { Projects } from "./Projects.ts"

export class Bots extends Context.Service<
  Bots,
  {
    readonly create: (input: {
      readonly name: string
      readonly purpose: string
      readonly folderIds: ReadonlyArray<string>
      readonly placement?: ProjectPlacement | null | undefined
      readonly icon?: string | null | undefined
    }) => Effect.Effect<Project, PersistenceError>
  }
>()("hinacode/Bots") {}

const LEGACY_INSTRUCTIONS_FILE = "SOUL.md"

export const layer = (root: string) =>
  Layer.effect(
    Bots,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const projects = yield* Projects

      const renameLegacyInstructions = (home: string) =>
        Effect.gen(function* () {
          const legacy = join(home, LEGACY_INSTRUCTIONS_FILE)
          const current = join(home, INSTRUCTIONS_FILE)
          if ((yield* fs.exists(legacy)) && !(yield* fs.exists(current))) yield* fs.rename(legacy, current)
        })

      yield* projects.list.pipe(
        Effect.flatMap((all) =>
          Effect.forEach(
            all.filter(({ kind }) => kind === "bot"),
            ({ rootPath }) => renameLegacyInstructions(rootPath),
            { discard: true },
          ),
        ),
        Effect.catch((error) => Effect.logWarning("could not rename SOUL.md to INSTRUCTIONS.md", error)),
      )

      return Bots.of({
        create: ({ name, purpose, folderIds, placement = null, icon = null }) =>
          Effect.gen(function* () {
            const home = join(root, randomUUID())
            yield* fs.makeDirectory(join(home, "memory"), { recursive: true })
            yield* fs.writeFileString(join(home, INSTRUCTIONS_FILE), instructionsStarter(name, purpose))
            yield* fs.writeFileString(join(home, MEMORY_FILE), memoryStarter)
            return yield* projects.insertBot({ name, rootPath: home, folderIds, placement, icon })
          }).pipe(Effect.mapError(persistence("bots.create"))),
      })
    }),
  )
