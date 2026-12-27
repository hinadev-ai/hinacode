import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "@effect/vitest"
import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import * as Db from "../db/client.ts"
import { seedThread } from "../db/testing.ts"
import * as Artifacts from "./Artifacts.ts"
import { makeEventsLayer } from "./Events.ts"
import * as MediaSources from "./MediaSources.ts"
import * as Scratch from "./Scratch.ts"
import * as Secrets from "./Secrets.ts"

let dir = ""
let workspace = ""
let scratchRoot = ""
let outside = ""

const write = (path: string, text = "clip") => {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, text)
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "kk-media-test-"))
  workspace = join(dir, "work")
  scratchRoot = join(dir, "scratch")
  outside = join(dir, "outside")
  write(join(workspace, "out/take 1.mp4"))
  write(join(workspace, "out/take.vtt"), "WEBVTT\n")
  write(join(workspace, "voice.webm"))
  write(join(workspace, "notes.txt"), "private")
  write(join(workspace, "huge.mp4"), "x".repeat(6 * 1024 * 1024 + 1))
  write(join(outside, "secret.mp4"), "secret")
  symlinkSync(join(outside, "secret.mp4"), join(workspace, "link.mp4"))
  symlinkSync(outside, join(workspace, "folder"))
  symlinkSync(join(workspace, "notes.txt"), join(workspace, "renamed.mp4"))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const provided = <A, E>(
  effect: Effect.Effect<
    A,
    E,
    MediaSources.MediaSources | Artifacts.Artifacts | Layer.Success<ReturnType<typeof Db.layer>>
  >,
) =>
  effect.pipe(
    Effect.provide(
      MediaSources.layer.pipe(
        Layer.provideMerge(Artifacts.layer(join(dir, "artifacts"))),
        Layer.provide(Scratch.layer(scratchRoot, { tmpRoot: join(dir, "tmp") })),
        Layer.provide(Secrets.layer),
        Layer.provide(Secrets.noKeyring),
        Layer.provide(makeEventsLayer(() => {})),
        Layer.provideMerge(Db.layer(":memory:")),
        Layer.provide(NodeServices.layer),
      ),
    ),
  )

const statusOf = (source: string, kind: "image" | "video" | "audio" | "captions" = "video") =>
  provided(
    Effect.gen(function* () {
      const { threadId } = yield* seedThread({ rootPath: workspace })
      const own = join(scratchRoot, `20270101-000000-demo-${threadId}`)
      write(join(own, "voice.mp3"))
      write(join(own, "secrets/key.mp4"))
      write(join(own, ".hinacode/key.mp4"))
      symlinkSync(join(own, "secrets/key.mp4"), join(own, "shortcut.mp4"))
      write(join(scratchRoot, "20270101-000000-other-11111111-1111-1111-1111-111111111111/theirs.mp4"))
      const media = yield* MediaSources.MediaSources
      return (yield* media.check(threadId, source.replace("$SCRATCH", own), kind)).status
    }),
  )

describe("MediaSources", () => {
  it.live.each([
    ["out/take 1.mp4", "video"],
    ["./out/../out/take 1.mp4", "video"],
    ["out/take.vtt", "captions"],
    ["voice.webm", "audio"],
    ["voice.mp3", "audio"],
    ["$SCRATCH/voice.mp3", "audio"],
  ] as const)("serves %s as %s", ([source, kind]) =>
    Effect.gen(function* () {
      expect(yield* statusOf(source, kind)).toBe("ready")
    }),
  )

  it.live("serves an absolute path inside the workspace", () =>
    Effect.gen(function* () {
      expect(yield* statusOf(join(workspace, "out/take 1.mp4"))).toBe("ready")
    }),
  )

  it.live.each([
    "../outside/secret.mp4",
    "out/../../outside/secret.mp4",
    "link.mp4",
    "folder/secret.mp4",
    "/etc/passwd",
    "//server/share/a.mp4",
    "\\\\server\\share\\a.mp4",
    "file:///etc/passwd",
    "https://example.com/a.mp4",
    "$SCRATCH/secrets/key.mp4",
    "$SCRATCH/.hinacode/key.mp4",
    "$SCRATCH/shortcut.mp4",
    "$SCRATCH/../20270101-000000-other-11111111-1111-1111-1111-111111111111/theirs.mp4",
    "artifact:../../etc/passwd",
    "",
  ])("blocks %s", (source) =>
    Effect.gen(function* () {
      expect(yield* statusOf(source)).toBe("blocked")
    }),
  )

  it.live.each([
    ["notes.txt", "video", "unsupported"],
    ["renamed.mp4", "video", "unsupported"],
    ["out/take 1.mp4", "image", "unsupported"],
    ["out/take 1.mp4", "captions", "unsupported"],
    ["out", "video", "missing"],
    ["gone.mp4", "video", "missing"],
  ] as const)("reports %s as %s: %s", ([source, kind, status]) =>
    Effect.gen(function* () {
      expect(yield* statusOf(source, kind)).toBe(status)
    }),
  )

  it.live("reads a small file and refuses a large one", () =>
    provided(
      Effect.gen(function* () {
        const { threadId } = yield* seedThread({ rootPath: workspace })
        const media = yield* MediaSources.MediaSources
        expect(yield* media.read(threadId, "out/take.vtt", "captions")).toEqual({
          dataUrl: `data:text/vtt;base64,${Buffer.from("WEBVTT\n").toString("base64")}`,
        })
        expect((yield* Effect.flip(media.read(threadId, "huge.mp4", "video"))).status).toBe("tooLarge")
      }),
    ),
  )

  it.live("serves nothing from the workspace of a thread that does not exist", () =>
    provided(
      Effect.gen(function* () {
        const media = yield* MediaSources.MediaSources
        expect(yield* media.check("nobody", join(workspace, "out/take 1.mp4"), "video")).toEqual({ status: "blocked" })
      }),
    ),
  )
})
