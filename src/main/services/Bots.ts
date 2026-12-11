import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Context, Effect, FileSystem, Layer } from "effect"
import type { Project } from "../../shared/domain.ts"
import { botMemoryStarter, botSoulStarter } from "../agents/botInstructions.ts"
import { type PersistenceError, persistence } from "./errors.ts"
import { Projects } from "./Projects.ts"

export class Bots extends Context.Service<
  Bots,
  {
    readonly create: (input: {
      readonly name: string
      readonly purpose: string
    }) => Effect.Effect<Project, PersistenceError>
  }
>()("hinacode/Bots") {}

export const layer = (root: string) =>
  Layer.effect(
    Bots,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const projects = yield* Projects
      return Bots.of({
        create: ({ name, purpose }) =>
          Effect.gen(function* () {
            const home = join(root, randomUUID())
            yield* fs.makeDirectory(join(home, "memory"), { recursive: true })
            yield* fs.writeFileString(join(home, "SOUL.md"), botSoulStarter(name, purpose))
            yield* fs.writeFileString(join(home, "MEMORY.md"), botMemoryStarter)
            return yield* projects.insertBot({ name, rootPath: home })
          }).pipe(Effect.mapError(persistence("bots.create"))),
      })
    }),
  )
