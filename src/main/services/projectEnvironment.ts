import { Effect, Option } from "effect"
import { EnvironmentVariableInvalidError } from "./errors.ts"
import { projectEnvPrefix, Secrets } from "./Secrets.ts"

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const RESERVED = /^HINACODE_/i
const VALUE_LIMIT_BYTES = 32 * 1024

const check = (name: string, value: string) => {
  const refuse = (reason: EnvironmentVariableInvalidError["reason"]) =>
    Effect.fail(new EnvironmentVariableInvalidError({ name, reason }))
  if (!NAME.test(name)) return refuse("name")
  if (RESERVED.test(name)) return refuse("reserved")
  if (Buffer.byteLength(value) > VALUE_LIMIT_BYTES) return refuse("tooLong")
  return Effect.void
}

export const makeProjectEnvironment = Effect.gen(function* () {
  const secrets = yield* Secrets

  const names = (projectId: string) => secrets.namesUnder(projectEnvPrefix(projectId))

  const values = (projectId: string) =>
    names(projectId).pipe(
      Effect.flatMap((found) =>
        Effect.forEach(found, (name) =>
          secrets.get(`${projectEnvPrefix(projectId)}${name}`).pipe(Effect.map(Option.map((value) => [name, value]))),
        ),
      ),
      Effect.map((entries): Readonly<Record<string, string>> => Object.fromEntries(entries.flatMap(Option.toArray))),
    )

  const set = (projectId: string, name: string, value: string) =>
    check(name, value).pipe(Effect.andThen(secrets.set(`${projectEnvPrefix(projectId)}${name}`, value)))

  const remove = (projectId: string, name: string) => secrets.clear(`${projectEnvPrefix(projectId)}${name}`)

  const clear = (projectId: string) => secrets.clearUnder(projectEnvPrefix(projectId))

  return { names, values, set, remove, clear }
})
