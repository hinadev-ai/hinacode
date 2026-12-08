import { describe, expect, it } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/sql"
import * as Db from "../db/client.ts"
import { makeProjectEnvironment } from "./projectEnvironment.ts"
import * as Secrets from "./Secrets.ts"

const SEALED = "sealed:"

const sealingKeyring = Secrets.safeStorageKeyring(
  {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value) => Buffer.from(`v11${SEALED}${Buffer.from(value).toString("hex")}`),
    decryptString: (sealed) => Buffer.from(sealed.toString().slice(3 + SEALED.length), "hex").toString(),
  },
  "linux",
)

const testLayer = Secrets.layer.pipe(
  Layer.provide(sealingKeyring),
  Layer.provideMerge(Db.layer(":memory:")),
  Layer.provide(NodeServices.layer),
)

const storedRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient
  return yield* sql<{ readonly key: string; readonly value: string }>`SELECT key, value FROM setting`
})

describe("project environment variables", () => {
  it.effect("are sealed by the keyring, and only their names are listed", () =>
    Effect.gen(function* () {
      const environment = yield* makeProjectEnvironment
      yield* environment.set("p1", "STRIPE_KEY", "sk_live_plaintext")

      expect(yield* environment.names("p1")).toStrictEqual(["STRIPE_KEY"])
      expect(yield* environment.values("p1")).toStrictEqual({ STRIPE_KEY: "sk_live_plaintext" })
      const rows = yield* storedRows
      expect(rows.map(({ key }) => key)).toStrictEqual(["secret.project.p1.env.STRIPE_KEY"])
      expect(rows[0]?.value).not.toContain("sk_live_plaintext")
      expect(JSON.parse(rows[0]!.value)).toMatchObject({ encrypted: true })
    }).pipe(Effect.provide(testLayer)),
  )

  it.effect("refuses names HinaCode sets itself and names a shell cannot read", () =>
    Effect.gen(function* () {
      const environment = yield* makeProjectEnvironment
      for (const name of ["HINACODE_TOKEN", "hinacode_branch", "1PASSWORD", "API-URL", "API URL", ""]) {
        const error = yield* Effect.flip(environment.set("p1", name, "s3cret"))
        expect(error._tag).toBe("EnvironmentVariableInvalidError")
        expect(error.message).not.toContain("s3cret")
      }
      expect(yield* environment.names("p1")).toStrictEqual([])
    }).pipe(Effect.provide(testLayer)),
  )

  it.effect("refuses a value longer than 32 KiB", () =>
    Effect.gen(function* () {
      const environment = yield* makeProjectEnvironment
      const error = yield* Effect.flip(environment.set("p1", "CERT", "x".repeat(32 * 1024 + 1)))

      expect(error.message).toBe("The value of CERT is longer than 32 KiB.")
      expect(yield* environment.names("p1")).toStrictEqual([])
    }).pipe(Effect.provide(testLayer)),
  )
})
