import { Effect, FileSystem, Layer, Semaphore } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

export const oneStartPerTurnLayer = Layer.effect(
  ChildProcessSpawner.ChildProcessSpawner,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const files = yield* FileSystem.FileSystem
    const turn = yield* Semaphore.make(1)
    const folderAnswers = (command: ChildProcess.Command) =>
      ChildProcess.isStandardCommand(command) && command.options.cwd !== undefined
        ? files.access(command.options.cwd)
        : Effect.void
    return ChildProcessSpawner.make((command) =>
      folderAnswers(command).pipe(
        Effect.andThen(Semaphore.withPermit(turn, Effect.tap(spawner.spawn(command), Effect.yieldNow))),
      ),
    )
  }),
)
