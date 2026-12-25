import { createHash, randomBytes } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NodeServices } from "@effect/platform-node"
import { afterEach, beforeEach, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import type { SqlClient } from "effect/sql"
import { MAX_TRANSFER_CHUNK_BYTES, MAX_TRANSFER_FILE_BYTES } from "../../shared/fileTransfer.ts"
import * as Db from "../db/client.ts"
import { seedThread } from "../db/testing.ts"
import { DownloadsFolder, FileReceiver, layer } from "./FileReceiver.ts"

let dir = ""
let downloads = ""
let project = ""
let outside = ""

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "kk-receive-test-")))
  downloads = join(dir, "Downloads")
  project = join(dir, "project")
  outside = join(dir, "outside")
  for (const folder of [downloads, project, outside, join(project, "assets"), join(project, ".git/hooks")]) {
    mkdirSync(folder, { recursive: true })
  }
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const run = <A, E>(effect: Effect.Effect<A, E, FileReceiver | SqlClient.SqlClient>) =>
  Effect.gen(function* () {
    yield* seedThread({ rootPath: project })
    return yield* effect
  }).pipe(
    Effect.provide(
      Layer.fresh(layer).pipe(
        Layer.provide(Layer.succeed(DownloadsFolder, () => downloads)),
        Layer.provideMerge(Db.layer(":memory:")),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  )

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

const deliver = (name: string, bytes: Buffer, folder?: string, digest = sha256(bytes)) =>
  Effect.gen(function* () {
    const receiver = yield* FileReceiver
    const { id } = yield* receiver.begin({ name, size: bytes.length, ...(folder !== undefined && { folder }) })
    for (let offset = 0; offset < bytes.length; offset += MAX_TRANSFER_CHUNK_BYTES) {
      const data = bytes.subarray(offset, offset + MAX_TRANSFER_CHUNK_BYTES).toString("base64")
      yield* receiver.chunk({ id, offset, data })
    }
    return yield* receiver.end({ id, sha256: digest })
  })

const received = () => join(downloads, "HinaCode")

it.effect("stores a file in Downloads/HinaCode, readable and not executable", () =>
  run(
    Effect.gen(function* () {
      const bytes = randomBytes(MAX_TRANSFER_CHUNK_BYTES * 2 + 17)
      const { path } = yield* deliver("写真.bin", bytes)
      expect(path).toBe(join(received(), "写真.bin"))
      expect(readFileSync(path).equals(bytes)).toBe(true)
      expect(statSync(path).mode & 0o111).toBe(0)
      expect(readdirSync(received())).toEqual(["写真.bin"])
    }),
  ),
)

it.effect("stores an empty file", () =>
  run(
    Effect.gen(function* () {
      const { path } = yield* deliver("empty.txt", Buffer.alloc(0))
      expect(statSync(path).size).toBe(0)
    }),
  ),
)

it.effect("numbers a taken name, also when two transfers finish together", () =>
  run(
    Effect.gen(function* () {
      mkdirSync(received())
      writeFileSync(join(received(), "a.txt"), "mine")
      const sent = yield* Effect.all([deliver("a.txt", Buffer.from("1")), deliver("a.txt", Buffer.from("2"))], {
        concurrency: "unbounded",
      })
      expect(sent.map(({ path }) => path).toSorted()).toEqual([
        join(received(), "a (1).txt"),
        join(received(), "a (2).txt"),
      ])
      expect(readFileSync(join(received(), "a.txt"), "utf8")).toBe("mine")
    }),
  ),
)

it.effect("does not write through a symlink that has the file's name", () =>
  run(
    Effect.gen(function* () {
      mkdirSync(received())
      writeFileSync(join(outside, "target"), "safe")
      symlinkSync(join(outside, "target"), join(received(), "a.txt"))
      const { path } = yield* deliver("a.txt", Buffer.from("new"))
      expect(path).toBe(join(received(), "a (1).txt"))
      expect(readFileSync(join(outside, "target"), "utf8")).toBe("safe")
    }),
  ),
)

it.effect("accepts a folder in a project and refuses every other one", () =>
  run(
    Effect.gen(function* () {
      const bytes = Buffer.from("x")
      const { path } = yield* deliver("x.txt", bytes, join(project, "assets"))
      expect(path).toBe(join(project, "assets/x.txt"))
      symlinkSync(outside, join(project, "escape"))
      for (const folder of [
        outside,
        join(project, "escape"),
        `${project}/../outside`,
        join(project, ".git/hooks"),
        join(project, "missing"),
        "assets",
      ]) {
        const refused = yield* Effect.flip(deliver("x.txt", bytes, folder))
        expect(refused._tag, folder).toBe("FileReceiveError")
      }
      expect(readdirSync(outside)).toEqual([])
      expect(readdirSync(join(project, ".git/hooks"))).toEqual([])
    }),
  ),
)

it.effect("keeps nothing of a file whose checksum, length or order is wrong", () =>
  run(
    Effect.gen(function* () {
      const receiver = yield* FileReceiver
      const data = Buffer.from("abc").toString("base64")
      yield* Effect.flip(deliver("bad.txt", Buffer.from("abc"), undefined, "0".repeat(64)))
      const short = yield* receiver.begin({ name: "short.txt", size: 9 })
      yield* receiver.chunk({ id: short.id, offset: 0, data })
      yield* Effect.flip(receiver.end({ id: short.id, sha256: sha256(Buffer.from("abc")) }))
      const long = yield* receiver.begin({ name: "long.txt", size: 2 })
      yield* Effect.flip(receiver.chunk({ id: long.id, offset: 0, data }))
      const gap = yield* receiver.begin({ name: "gap.txt", size: 9 })
      yield* Effect.flip(receiver.chunk({ id: gap.id, offset: 3, data }))
      expect(readdirSync(received())).toEqual([])
    }),
  ),
)

it.effect("ignores a chunk that is sent again after a reconnect", () =>
  run(
    Effect.gen(function* () {
      const receiver = yield* FileReceiver
      const { id } = yield* receiver.begin({ name: "a.txt", size: 6 })
      const chunk = (offset: number, text: string) =>
        receiver.chunk({ id, offset, data: Buffer.from(text).toString("base64") })
      yield* chunk(0, "abc")
      yield* chunk(0, "abc")
      yield* chunk(3, "def")
      const { path } = yield* receiver.end({ id, sha256: sha256(Buffer.from("abcdef")) })
      expect(readFileSync(path, "utf8")).toBe("abcdef")
    }),
  ),
)

it.effect("hides a file in progress and removes it on cancel", () =>
  run(
    Effect.gen(function* () {
      const receiver = yield* FileReceiver
      const { id } = yield* receiver.begin({ name: "a.txt", size: 6 })
      expect(readdirSync(received())).toEqual([`.hinacode-${id}.part`])
      yield* receiver.cancel(id)
      expect(readdirSync(received())).toEqual([])
      yield* Effect.flip(receiver.end({ id, sha256: "0".repeat(64) }))
    }),
  ),
)

it.effect("removes parts a crash left behind, but not recent ones", () =>
  run(
    Effect.gen(function* () {
      mkdirSync(received())
      const part = (digit: string) => join(received(), `.hinacode-${digit.repeat(8)}-0000-4000-8000-000000000000.part`)
      for (const path of [part("1"), part("2")]) writeFileSync(path, "x")
      utimesSync(part("1"), new Date(0), new Date(0))
      yield* deliver("a.txt", Buffer.from("a"))
      expect([existsSync(part("1")), existsSync(part("2"))]).toEqual([false, true])
    }),
  ),
)

it.effect("refuses a file over the limit and a folder it may not write to", () =>
  run(
    Effect.gen(function* () {
      const receiver = yield* FileReceiver
      const big = yield* Effect.flip(receiver.begin({ name: "big", size: MAX_TRANSFER_FILE_BYTES + 1 }))
      expect(big.message).toContain("at most 10 GB")
      chmodSync(downloads, 0o500)
      const denied = yield* Effect.flip(receiver.begin({ name: "a", size: 1 }))
      chmodSync(downloads, 0o700)
      expect(denied.message).toContain("may not write")
    }),
  ),
)
