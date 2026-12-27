import { readFile, realpath, stat } from "node:fs/promises"
import { isAbsolute, resolve as resolvePath } from "node:path"
import { Context, Effect, Layer, Schema } from "effect"
import { isArtifactId, normalizeArtifactPath } from "@hinacode/artifacts"
import type { MediaKind, MediaStatus } from "../../shared/domain.ts"
import { extensionOf, previewMimeOf } from "../../shared/media.ts"
import { isInside } from "../security.ts"
import { Artifacts } from "./Artifacts.ts"
import { isShareableScratchFile, Scratch } from "./Scratch.ts"
import { makeActiveWorkspace } from "./workspace.ts"

const MAX_READ_BYTES = 6 * 1024 * 1024
const ARTIFACT_SOURCE = /^artifact:([^/]+)(?:\/(.*))?$/s
const HAS_SCHEME = /^[a-z][a-z\d+.-]+:/i
const TYPES: Record<MediaKind, RegExp> = {
  image: /^image\//,
  video: /^video\//,
  audio: /^(?:audio|video)\//,
  captions: /^text\/vtt$/,
}

export class MediaUnavailableError extends Schema.TaggedError<MediaUnavailableError>()("MediaUnavailableError", {
  source: Schema.String,
  status: Schema.Literals(["missing", "blocked", "unsupported", "tooLarge"]),
}) {
  override get message(): string {
    return this.status === "tooLarge"
      ? `"${this.source}" is too large to load here`
      : `"${this.source}" cannot be shown (${this.status})`
  }
}

export type LocatedMedia =
  | { readonly from: "file"; readonly path: string; readonly type: string }
  | { readonly from: "artifact"; readonly bytes: Uint8Array<ArrayBuffer>; readonly type: string }

const typeFor = (kind: MediaKind, path: string) => {
  const type = extensionOf(path) === "vtt" ? "text/vtt" : previewMimeOf(path)
  return type !== undefined && TYPES[kind].test(type) ? type : null
}

type Found = { readonly path: string } | "missing" | "blocked"

const findIn = async (root: string, source: string, isAllowed: (root: string, path: string) => boolean) => {
  const realRoot = await realpath(root).catch(() => null)
  if (realRoot === null) return "missing"
  const candidate = resolvePath(root, source)
  if (!isInside(root, candidate) && !isInside(realRoot, candidate)) return "blocked"
  const path = await realpath(candidate).catch(() => null)
  if (path === null) return "missing"
  if (!isAllowed(realRoot, path)) return "blocked"
  return (await stat(path)).isFile() ? { path } : "missing"
}

export class MediaSources extends Context.Service<
  MediaSources,
  {
    readonly locate: (
      threadId: string,
      source: string,
      kind: MediaKind,
    ) => Effect.Effect<LocatedMedia, MediaUnavailableError>
    readonly check: (threadId: string, source: string, kind: MediaKind) => Effect.Effect<{ status: MediaStatus }>
    readonly read: (
      threadId: string,
      source: string,
      kind: MediaKind,
    ) => Effect.Effect<{ readonly dataUrl: string }, MediaUnavailableError>
  }
>()("hinacode/MediaSources") {}

export const layer = Layer.effect(
  MediaSources,
  Effect.gen(function* () {
    const artifacts = yield* Artifacts
    const scratch = yield* Scratch
    const activeWorkspace = yield* makeActiveWorkspace

    const fromArtifact = (id: string, path: string) =>
      Effect.gen(function* () {
        const normalized = path === "" ? "" : normalizeArtifactPath(path)
        if (!isArtifactId(id) || normalized === null) return "blocked" as const
        return (yield* artifacts.file(id, normalized)) ?? ("missing" as const)
      })

    const fromFolders = (threadId: string, source: string) =>
      Effect.gen(function* () {
        const workspace = yield* activeWorkspace(threadId).pipe(
          Effect.map(({ cwd }) => cwd),
          Effect.orElseSucceed(() => null),
        )
        const own = yield* scratch.folder(threadId)
        const folders = [
          ...(workspace === null ? [] : [{ root: workspace, isAllowed: isInside }]),
          ...(own === null
            ? []
            : [{ root: own.path, isAllowed: (_: string, path: string) => isShareableScratchFile(own.root, path) }]),
        ]
        const found = yield* Effect.promise(() =>
          Promise.all(
            folders.map(({ root, isAllowed }) => findIn(root, source, isAllowed).catch((): Found => "missing")),
          ),
        )
        const file = found.find((result) => typeof result === "object")
        if (file !== undefined) return file
        return isAbsolute(source)
          ? found.includes("missing")
            ? "missing"
            : "blocked"
          : found.includes("blocked")
            ? "blocked"
            : "missing"
      })

    const locate = (threadId: string, source: string, kind: MediaKind) =>
      Effect.gen(function* () {
        const unavailable = (status: MediaUnavailableError["status"]) => new MediaUnavailableError({ source, status })
        const [, id, path = ""] = ARTIFACT_SOURCE.exec(source) ?? []
        if (id !== undefined) {
          const file = yield* fromArtifact(id, path)
          if (typeof file === "string") return yield* unavailable(file)
          const type = path === "" ? file.type : typeFor(kind, path)
          if (type === null || !TYPES[kind].test(type)) return yield* unavailable("unsupported")
          return { from: "artifact" as const, bytes: file.bytes, type }
        }
        if (source === "" || source.includes("\0") || HAS_SCHEME.test(source) || /^[\\/]{2}/.test(source))
          return yield* unavailable("blocked")
        const found = yield* fromFolders(threadId, source)
        if (typeof found === "string") return yield* unavailable(found)
        const type = typeFor(kind, found.path)
        if (type === null) return yield* unavailable("unsupported")
        return { from: "file" as const, path: found.path, type }
      })

    const check = (threadId: string, source: string, kind: MediaKind) =>
      locate(threadId, source, kind).pipe(
        Effect.as({ status: "ready" as const }),
        Effect.catch(({ status }) => Effect.succeed({ status: status === "tooLarge" ? ("ready" as const) : status })),
      )

    const read = (threadId: string, source: string, kind: MediaKind) =>
      Effect.gen(function* () {
        const file = yield* locate(threadId, source, kind)
        const unavailable = (status: MediaUnavailableError["status"]) => new MediaUnavailableError({ source, status })
        const attempt = <A>(run: () => Promise<A>) =>
          Effect.tryPromise({ try: run, catch: () => unavailable("missing") })
        const size = file.from === "artifact" ? file.bytes.byteLength : (yield* attempt(() => stat(file.path))).size
        if (size > MAX_READ_BYTES) return yield* unavailable("tooLarge")
        const bytes = file.from === "artifact" ? file.bytes : yield* attempt(() => readFile(file.path))
        return { dataUrl: `data:${file.type};base64,${Buffer.from(bytes).toString("base64")}` }
      })

    return MediaSources.of({ locate, check, read })
  }),
)
