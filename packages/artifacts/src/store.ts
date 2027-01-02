import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { lock } from "proper-lockfile"
import {
  type Artifact,
  type ArtifactAuthor,
  type ArtifactKind,
  ArtifactSchema,
  contentType,
  DOCUMENT_ENTRY,
  isArtifactId,
  normalizeArtifactPath,
  SHEET_ENTRY,
  WHITEBOARD_ENTRY,
} from "./artifact.ts"
import {
  applyDataWrite,
  type ArtifactData,
  ArtifactDataSchema,
  type ArtifactRecord,
  type DataFilter,
  type DataWrite,
  emptyData,
  filterData,
} from "./data.ts"
import {
  type ArtifactComment,
  type ArtifactFeedback,
  ArtifactFeedbackSchema,
  type CommentAnchor,
  CommentAnchorSchema,
  type CommentAuthor,
  type CommentMessage,
  emptyFeedback,
} from "./feedback.ts"
import { z } from "zod"
import { mergeWorkbook, parseWorkbook, type SheetPatch, SheetWorkbookSchema, workbookFile } from "./sheet.ts"
import type { SheetWorkbook } from "./sheetModel.ts"
import {
  duplicateId,
  EMPTY_SCENE,
  mergeScene,
  parseScene,
  sceneFile,
  type WhiteboardPatch,
  type WhiteboardScene,
} from "./whiteboard.ts"

export const MAX_ARTIFACT_BYTES = 16 * 1024 * 1024

export class ArtifactError extends Error {
  override name = "ArtifactError"
}

export class ArtifactConflictError extends ArtifactError {
  override name = "ArtifactConflictError"
  readonly current: Artifact
  constructor(current: Artifact) {
    super(`Artifact ${current.id} is at version ${current.version}.`)
    this.current = current
  }
}

export class ArtifactDataConflictError extends ArtifactError {
  override name = "ArtifactDataConflictError"
  readonly current: ArtifactRecord | null
  constructor(current: ArtifactRecord | null) {
    super(
      current === null
        ? "The record does not exist."
        : `The record ${current.collection}/${current.key} is at version ${current.version}.`,
    )
    this.current = current
  }
}

type FileInput = { path: string; content: string; encoding?: "utf8" | "base64" }

type PublishCommon = {
  id?: string
  title?: string
  threadId?: string
  baseRevision?: number
  author?: ArtifactAuthor
}

type ContentInput =
  | { kind?: "page"; entry?: string; files: FileInput[] }
  | { kind: "document"; markdown: string }
  | { kind: "whiteboard"; scene: WhiteboardScene }
  | { kind: "sheet"; workbook: SheetWorkbook }

export type PublishInput =
  | (PublishCommon & ContentInput)
  | (PublishCommon & { kind: "whiteboard"; patch: WhiteboardPatch })
  | (PublishCommon & { kind: "sheet"; patch: SheetPatch })

const sceneOf = (scene: WhiteboardScene) => {
  const duplicate = duplicateId(scene.elements.map((element) => element.id))
  if (duplicate !== undefined) throw new ArtifactError(`The element id "${duplicate}" appears more than once.`)
  return sceneFile(scene)
}

const checkedWorkbook = (workbook: SheetWorkbook) => {
  const parsed = SheetWorkbookSchema.safeParse(workbook)
  if (!parsed.success) throw new ArtifactError(`The workbook is not valid. ${z.prettifyError(parsed.error)}`)
  return parsed.data
}

const contentOf = (input: ContentInput): { kind: ArtifactKind; entry: string; files: FileInput[] } => {
  switch (input.kind) {
    case "document":
      return { kind: "document", entry: DOCUMENT_ENTRY, files: [{ path: DOCUMENT_ENTRY, content: input.markdown }] }
    case "whiteboard":
      return {
        kind: "whiteboard",
        entry: WHITEBOARD_ENTRY,
        files: [{ path: WHITEBOARD_ENTRY, content: sceneOf(input.scene) }],
      }
    case "sheet":
      return {
        kind: "sheet",
        entry: SHEET_ENTRY,
        files: [{ path: SHEET_ENTRY, content: workbookFile(checkedWorkbook(input.workbook)) }],
      }
    case "page":
    case undefined:
      return { kind: "page", entry: input.entry ?? "index.html", files: input.files }
  }
}

const updateTool: Record<ArtifactKind, string> = {
  page: "publish_artifact",
  document: "publish_document",
  whiteboard: "publish_whiteboard",
  sheet: "publish_sheet",
}

const checkPatch = ({ upsert, remove = [] }: WhiteboardPatch) => {
  const duplicate = duplicateId(upsert.map((element) => element.id))
  if (duplicate !== undefined) throw new ArtifactError(`The element id "${duplicate}" appears more than once.`)
  const both = upsert.find((element) => remove.includes(element.id))
  if (both !== undefined) throw new ArtifactError(`The element "${both.id}" is both added and removed. Pass it once.`)
}

export type CommentInput = {
  comment?: string
  anchor?: CommentAnchor
  author: CommentAuthor
  body: string
  resolve?: boolean
  undelivered?: true
}

export type ArtifactFileContent = {
  bytes: Uint8Array<ArrayBuffer>
  type: string
  version: number
  revision: number
  kind: ArtifactKind
}

export type ListedArtifact = Omit<Artifact, "author"> & {
  author?: ArtifactAuthor
  machine?: { id: string; name: string }
}

export type ArtifactStore = {
  root: string
  publish(input: PublishInput): Promise<Artifact>
  get(id: string): Promise<ListedArtifact | null>
  list(threadId?: string): Promise<ListedArtifact[]>
  file(id: string, path: string): Promise<ArtifactFileContent | null>
  remove(id: string): Promise<boolean>
  rename(id: string, title: string): Promise<Artifact>
  giveTo(id: string, threadId: string): Promise<Artifact>
  addDocumentImage(id: string, image: { bytes: Uint8Array; type: string }): Promise<string>
  feedback(id: string): Promise<ArtifactFeedback | null>
  comment(id: string, input: CommentInput): Promise<{ feedback: ArtifactFeedback; comment: ArtifactComment }>
  resolveComment(id: string, comment: string, resolved: boolean): Promise<ArtifactFeedback>
  markDelivered(id: string, message: string): Promise<ArtifactFeedback>
  readData(id: string, filter?: DataFilter): Promise<ArtifactRecord[]>
  writeData(id: string, write: DataWrite): Promise<ArtifactRecord | null>
}

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"

const randomText = (length: number) =>
  Array.from(randomBytes(length), (byte) => ID_ALPHABET[byte % ID_ALPHABET.length]).join("")

const newId = () => randomText(12)

const shortId = (prefix: "c" | "m") => `${prefix}_${randomText(6)}`

const FEEDBACK_FILE = "feedback.json"

const DATA_FILE = "data.json"

const decodeFiles = (files: FileInput[]) => {
  if (files.length === 0) throw new ArtifactError("An artifact needs at least one file, such as index.html.")
  const decoded = new Map<string, Buffer>()
  let total = 0
  for (const file of files) {
    const path = normalizeArtifactPath(file.path)
    if (path === null) {
      throw new ArtifactError(
        `Invalid file path "${file.path}". Use a relative path inside the artifact, such as "index.html" or "assets/app.js".`,
      )
    }
    if (decoded.has(path)) throw new ArtifactError(`The file "${path}" appears more than once.`)
    const bytes = Buffer.from(file.content, file.encoding === "base64" ? "base64" : "utf8")
    total += bytes.byteLength
    decoded.set(path, bytes)
  }
  if (total > MAX_ARTIFACT_BYTES) {
    throw new ArtifactError(`The artifact is ${total} bytes. A version holds at most ${MAX_ARTIFACT_BYTES} bytes.`)
  }
  for (const path of decoded.keys()) {
    const parts = path.split("/")
    for (let depth = 1; depth < parts.length; depth++) {
      const parent = parts.slice(0, depth).join("/")
      if (decoded.has(parent)) throw new ArtifactError(`"${parent}" cannot be both a file and a directory.`)
    }
  }
  return decoded
}

const claimVersion = async (directory: string, from: number): Promise<number> => {
  try {
    await mkdir(join(directory, String(from)))
    return from
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error
    return claimVersion(directory, from + 1)
  }
}

const lockArtifact = async (directory: string, onCompromised: (error: Error) => void) => {
  for (;;) {
    try {
      return await lock(directory, { realpath: false, onCompromised })
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ELOCKED") throw error
      await delay(25)
    }
  }
}

const titleOf = (title: string | undefined) => {
  const trimmed = title?.trim() ?? ""
  if (trimmed === "") throw new ArtifactError("An artifact needs a title.")
  return trimmed
}

const IMAGE_DIRECTORY = "images"

const imageExtensions: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
}

const isDocumentImagePath = (path: string) => {
  const [directory, name, ...rest] = path.split("/")
  return directory === IMAGE_DIRECTORY && name !== undefined && rest.length === 0
}

const imageName = ({ bytes, type }: { bytes: Uint8Array; type: string }) => {
  const extension = imageExtensions[type]
  if (extension === undefined) {
    throw new ArtifactError(`A document image cannot be ${type}. Paste a PNG, JPEG, GIF or WebP image.`)
  }
  if (bytes.byteLength === 0) throw new ArtifactError("The image is empty. Paste an image with content.")
  if (bytes.byteLength > MAX_ARTIFACT_BYTES) {
    throw new ArtifactError(
      `The image is ${bytes.byteLength} bytes. An image holds at most ${MAX_ARTIFACT_BYTES} bytes.`,
    )
  }
  return `${createHash("sha256").update(bytes).digest("hex")}.${extension}`
}

const missing = (id: string) => new ArtifactError(`No artifact has the id "${id}". Omit id to publish a new artifact.`)

const unknown = (id: string) => new ArtifactError(`No artifact has the id "${id}". Call list_artifacts to see the ids.`)

const isMissingFile = (error: unknown) =>
  error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")

const anchorOn = (artifact: Artifact, anchor: CommentAnchor): CommentAnchor => {
  const parsed = CommentAnchorSchema.safeParse(anchor)
  if (!parsed.success) throw new ArtifactError(parsed.error.issues[0]?.message ?? "Invalid anchor.")
  if (parsed.data.kind === "text" && artifact.kind !== "document") {
    throw new ArtifactError(`Artifact ${artifact.id} is a ${artifact.kind}. Only a document's comments quote text.`)
  }
  if (parsed.data.kind === "elements" && artifact.kind !== "whiteboard") {
    throw new ArtifactError(
      `Artifact ${artifact.id} is a ${artifact.kind}. Only a whiteboard's comments name elements.`,
    )
  }
  if (parsed.data.kind === "cells" && artifact.kind !== "sheet") {
    throw new ArtifactError(`Artifact ${artifact.id} is a ${artifact.kind}. Only a sheet's comments name cells.`)
  }
  return parsed.data
}

const withComment = (current: ArtifactFeedback, comment: ArtifactComment) => {
  const comments = current.comments.some((existing) => existing.id === comment.id)
    ? current.comments.map((existing) => (existing.id === comment.id ? comment : existing))
    : [...current.comments, comment]
  const updated = { ...current, comments }
  return { feedback: updated, result: { feedback: updated, comment } }
}

const findComment = (current: ArtifactFeedback, artifact: Artifact, id: string) => {
  const found = current.comments.find((comment) => comment.id === id)
  if (found === undefined) {
    throw new ArtifactError(`Artifact ${artifact.id} has no comment "${id}". read_artifact lists its open comments.`)
  }
  return found
}

export const openArtifactStore = (root: string, options: { now?: () => Date } = {}): ArtifactStore => {
  const now = options.now ?? (() => new Date())
  const manifestCache = new Map<string, { readonly stamp: string; readonly artifact: Artifact }>()

  const withLock = async <T>(id: string, operation: (assertLocked: () => void) => Promise<T>): Promise<T> => {
    await mkdir(root, { recursive: true })
    let compromised: Error | undefined
    const release = await lockArtifact(join(root, id), (error) => {
      compromised = error
    })
    const assertLocked = () => {
      if (compromised !== undefined)
        throw new ArtifactError("The artifact lock was lost. Try publishing again.", { cause: compromised })
    }
    try {
      const result = await operation(assertLocked)
      assertLocked()
      return result
    } finally {
      if (compromised === undefined) await release()
    }
  }

  const get = async (id: string): Promise<Artifact | null> => {
    if (!isArtifactId(id)) return null
    const manifestPath = join(root, id, "artifact.json")
    try {
      const info = await stat(manifestPath, { bigint: true })
      const stamp = `${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
      const cached = manifestCache.get(id)
      if (cached !== undefined && cached.stamp === stamp) return cached.artifact
      const manifest = ArtifactSchema.safeParse(JSON.parse(await readFile(manifestPath, "utf8")))
      if (!manifest.success || manifest.data.id !== id) {
        manifestCache.delete(id)
        return null
      }
      manifestCache.set(id, { stamp, artifact: manifest.data })
      return manifest.data
    } catch {
      manifestCache.delete(id)
      return null
    }
  }

  const list = async (threadId?: string) => {
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    const directories = entries.filter((entry) => entry.isDirectory())
    const present = new Set(directories.map((entry) => entry.name))
    for (const id of manifestCache.keys()) {
      if (!present.has(id)) manifestCache.delete(id)
    }
    const artifacts = await Promise.all(directories.map((entry) => get(entry.name)))
    return artifacts
      .filter((artifact) => artifact !== null)
      .filter((artifact) => threadId === undefined || artifact.threadId === threadId)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  const writeJson = async (id: string, name: string, value: unknown, assertLocked: () => void) => {
    const directory = join(root, id)
    const temporary = join(directory, `${name}.${randomUUID()}.tmp`)
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`)
    assertLocked()
    await rename(temporary, join(directory, name))
  }

  const writeManifest = (artifact: Artifact, assertLocked: () => void) =>
    writeJson(artifact.id, "artifact.json", artifact, assertLocked)

  const currentScene = async (artifact: Artifact | null) => {
    if (artifact === null) return EMPTY_SCENE
    const text = await readFile(join(root, artifact.id, String(artifact.version), WHITEBOARD_ENTRY), "utf8")
    const scene = parseScene(text)
    if (scene === null) throw new ArtifactError(`Whiteboard ${artifact.id} holds a scene that cannot be read.`)
    return scene
  }

  const currentWorkbook = async (artifact: Artifact | null) => {
    if (artifact === null) return null
    const text = await readFile(join(root, artifact.id, String(artifact.version), SHEET_ENTRY), "utf8")
    const workbook = parseWorkbook(text)
    if (workbook === null) throw new ArtifactError(`Sheet ${artifact.id} holds a workbook that cannot be read.`)
    return workbook
  }

  const prepare = (input: ContentInput) => {
    const content = contentOf(input)
    const files = decodeFiles(content.files)
    const entry = normalizeArtifactPath(content.entry)
    if (entry === null || !files.has(entry)) {
      throw new ArtifactError(
        `The entry "${content.entry}" is not one of the files. Include it, or set entry to a file you publish.`,
      )
    }
    return { kind: content.kind, entry, files }
  }

  const publish = async (input: PublishInput): Promise<Artifact> => {
    if (input.id === undefined) titleOf(input.title)
    const whiteboardPatch = input.kind === "whiteboard" && "patch" in input ? input.patch : undefined
    const sheetPatch = input.kind === "sheet" && "patch" in input ? input.patch : undefined
    if (whiteboardPatch !== undefined) checkPatch(whiteboardPatch)
    const prepared = "patch" in input ? null : prepare(input)
    if (input.id !== undefined && !isArtifactId(input.id)) {
      throw new ArtifactError(
        `Invalid artifact id "${input.id}". Pass an id that ${updateTool[input.kind ?? "page"]} returned.`,
      )
    }
    const id = input.id ?? newId()
    return withLock(id, async (assertLocked) => {
      const previous = input.id === undefined ? null : await get(id)
      if (input.id !== undefined && previous === null) throw missing(id)
      const title = titleOf(input.title ?? previous?.title)
      const kind = input.kind ?? "page"
      if (previous !== null && previous.kind !== kind) {
        throw new ArtifactError(`Artifact ${id} is a ${previous.kind}. Update it with ${updateTool[previous.kind]}.`)
      }
      if (previous !== null && input.baseRevision !== undefined && previous.revision !== input.baseRevision) {
        throw new ArtifactConflictError(previous)
      }
      const { entry, files } =
        prepared ??
        (sheetPatch !== undefined
          ? prepare({
              kind: "sheet",
              workbook: mergeWorkbook(await currentWorkbook(previous), sheetPatch),
            })
          : prepare({
              kind: "whiteboard",
              scene: mergeScene(await currentScene(previous), whiteboardPatch ?? { upsert: [] }),
            }))

      const author = input.author ?? "agent"
      const inPlace = previous !== null && author === "developer" && previous.author === "developer"
      const directory = join(root, id)
      await mkdir(directory, { recursive: true })
      const version = inPlace ? previous.version : await claimVersion(directory, (previous?.version ?? 0) + 1)
      const versionDirectory = join(directory, String(version))
      for (const [path, bytes] of files) {
        assertLocked()
        const target = join(versionDirectory, path)
        await mkdir(dirname(target), { recursive: true })
        const temporary = `${target}.${randomUUID()}.tmp`
        await writeFile(temporary, bytes)
        await rename(temporary, target)
      }

      const timestamp = now().toISOString()
      const threadId = previous?.threadId ?? input.threadId
      const artifact: Artifact = {
        id,
        kind,
        title,
        entry,
        version,
        revision: (previous?.revision ?? 0) + 1,
        author,
        files: Array.from(files, ([path, bytes]) => ({ path, type: contentType(path), size: bytes.byteLength })),
        createdAt: previous?.createdAt ?? timestamp,
        updatedAt: timestamp,
        ...(threadId === undefined ? {} : { threadId }),
      }
      await writeManifest(artifact, assertLocked)
      if (inPlace) return artifact

      const stale = (await readdir(directory)).filter(
        (name) => /^\d+$/.test(name) && Number(name) !== version && Number(name) !== previous?.version,
      )
      assertLocked()
      await Promise.all(stale.map((name) => rm(join(directory, name), { recursive: true, force: true })))
      return artifact
    })
  }

  const file = async (id: string, path: string) => {
    const normalized = normalizeArtifactPath(path)
    if (normalized === null) return null
    let missingVersion: number | undefined
    for (;;) {
      const artifact = await get(id)
      if (!artifact) return null
      const listed = artifact.files.find((candidate) => candidate.path === normalized)
      if (!listed)
        return artifact.kind === "document" && isDocumentImagePath(normalized) ? image(artifact, normalized) : null
      if (artifact.version === missingVersion) return null
      try {
        const bytes = await readFile(join(root, id, String(artifact.version), listed.path))
        return {
          bytes,
          type: contentType(listed.path),
          version: artifact.version,
          revision: artifact.revision,
          kind: artifact.kind,
        }
      } catch (error) {
        if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") return null
        missingVersion = artifact.version
      }
    }
  }

  const image = async (artifact: Artifact, path: string): Promise<ArtifactFileContent | null> => {
    try {
      const bytes = await readFile(join(root, artifact.id, path))
      return {
        bytes,
        type: contentType(path),
        version: artifact.version,
        revision: artifact.revision,
        kind: artifact.kind,
      }
    } catch {
      return null
    }
  }

  const addDocumentImage = async (id: string, input: { bytes: Uint8Array; type: string }) => {
    const name = imageName(input)
    if (!isArtifactId(id)) throw missing(id)
    return withLock(id, async (assertLocked) => {
      const artifact = await get(id)
      if (artifact === null) throw missing(id)
      if (artifact.kind !== "document") {
        throw new ArtifactError(`Artifact ${id} is a ${artifact.kind}. Only a document stores pasted images.`)
      }
      const path = `${IMAGE_DIRECTORY}/${name}`
      const target = join(root, id, path)
      await mkdir(dirname(target), { recursive: true })
      const temporary = `${target}.${randomUUID()}.tmp`
      await writeFile(temporary, input.bytes)
      assertLocked()
      await rename(temporary, target)
      return path
    })
  }

  const remove = async (id: string) => {
    if (!isArtifactId(id)) return false
    return withLock(id, async (assertLocked) => {
      if ((await get(id)) === null) return false
      assertLocked()
      await rm(join(root, id), { recursive: true, force: true })
      manifestCache.delete(id)
      return true
    })
  }

  const giveTo = async (id: string, threadId: string) => {
    if (!isArtifactId(id)) throw missing(id)
    return withLock(id, async (assertLocked) => {
      const previous = await get(id)
      if (previous === null) throw missing(id)
      const artifact = { ...previous, threadId }
      await writeManifest(artifact, assertLocked)
      return artifact
    })
  }

  const renameArtifact = async (id: string, title: string) => {
    const name = titleOf(title)
    if (!isArtifactId(id)) throw missing(id)
    return withLock(id, async (assertLocked) => {
      const previous = await get(id)
      if (previous === null) throw missing(id)
      const artifact = { ...previous, title: name, updatedAt: now().toISOString() }
      await writeManifest(artifact, assertLocked)
      return artifact
    })
  }

  const readFeedback = async (id: string): Promise<ArtifactFeedback> => {
    let text: string
    try {
      text = await readFile(join(root, id, FEEDBACK_FILE), "utf8")
    } catch (error) {
      if (isMissingFile(error)) return emptyFeedback()
      throw error
    }
    const parsed = ArtifactFeedbackSchema.safeParse(JSON.parse(text))
    if (!parsed.success) throw new ArtifactError(`The feedback of artifact ${id} cannot be read.`)
    return parsed.data
  }

  const feedback = async (id: string) => ((await get(id)) === null ? null : readFeedback(id))

  const updateFeedback = async <T>(
    id: string,
    change: (
      current: ArtifactFeedback,
      artifact: Artifact,
      timestamp: string,
    ) => { feedback: ArtifactFeedback; result: T },
  ) => {
    if (!isArtifactId(id)) throw unknown(id)
    return withLock(id, async (assertLocked) => {
      const artifact = await get(id)
      if (artifact === null) throw unknown(id)
      const next = change(await readFeedback(id), artifact, now().toISOString())
      await writeJson(id, FEEDBACK_FILE, next.feedback, assertLocked)
      return next.result
    })
  }

  const comment = (id: string, input: CommentInput) =>
    updateFeedback(id, (current, artifact, timestamp) => {
      const body = input.body.trim()
      const message: CommentMessage | null =
        body === ""
          ? null
          : {
              id: shortId("m"),
              author: input.author,
              body,
              createdAt: timestamp,
              ...(input.undelivered && { undelivered: true }),
            }
      if (input.comment === undefined) {
        if (message === null) throw new ArtifactError("A comment needs a body.")
        return withComment(current, {
          id: shortId("c"),
          anchor: anchorOn(artifact, input.anchor ?? { kind: "artifact" }),
          resolved: input.resolve ?? false,
          messages: [message],
          createdAt: timestamp,
          updatedAt: timestamp,
        })
      }
      if (input.anchor !== undefined) {
        throw new ArtifactError("A reply keeps its comment's anchor. Pass either a comment to reply to or an anchor.")
      }
      const replied = findComment(current, artifact, input.comment)
      if (message === null && input.resolve === undefined) {
        throw new ArtifactError("A reply needs a body, unless it only resolves the comment.")
      }
      return withComment(current, {
        ...replied,
        resolved: input.resolve ?? (message === null ? replied.resolved : false),
        messages: message === null ? replied.messages : [...replied.messages, message],
        updatedAt: timestamp,
      })
    })

  const resolveComment = (id: string, commentId: string, resolved: boolean) =>
    updateFeedback(id, (current, artifact, timestamp) => {
      const { feedback: updated } = withComment(current, {
        ...findComment(current, artifact, commentId),
        resolved,
        updatedAt: timestamp,
      })
      return { feedback: updated, result: updated }
    })

  const markDelivered = (id: string, messageId: string) =>
    updateFeedback(id, (current) => {
      const delivered = (message: CommentMessage): CommentMessage => {
        if (message.id !== messageId) return message
        const { undelivered: _, ...rest } = message
        return rest
      }
      const comments = current.comments.map(({ messages: [first, ...rest], ...comment }) => ({
        ...comment,
        messages: [delivered(first), ...rest.map(delivered)] satisfies ArtifactComment["messages"],
      }))
      const feedback = { ...current, comments }
      return { feedback, result: feedback }
    })

  const dataOwner = async (id: string) => {
    const artifact = await get(id)
    if (artifact === null) throw unknown(id)
    if (artifact.kind !== "page") {
      throw new ArtifactError(`Artifact ${id} is a ${artifact.kind}. Only a page holds data.`)
    }
  }

  const loadData = async (id: string): Promise<ArtifactData> => {
    let text: string
    try {
      text = await readFile(join(root, id, DATA_FILE), "utf8")
    } catch (error) {
      if (isMissingFile(error)) return emptyData()
      throw error
    }
    const unreadable = new ArtifactError(`The data of artifact ${id} cannot be read.`)
    try {
      const parsed = ArtifactDataSchema.safeParse(JSON.parse(text))
      if (parsed.success) return parsed.data
    } catch (cause) {
      unreadable.cause = cause
    }
    throw unreadable
  }

  const readData = async (id: string, filter?: DataFilter) => {
    await dataOwner(id)
    return filterData(await loadData(id), filter)
  }

  const writeData = async (id: string, write: DataWrite) => {
    if (!isArtifactId(id)) throw unknown(id)
    return withLock(id, async (assertLocked) => {
      await dataOwner(id)
      const outcome = applyDataWrite(await loadData(id), write, now().toISOString())
      switch (outcome.type) {
        case "invalid":
          throw new ArtifactError(outcome.message)
        case "conflict":
          throw new ArtifactDataConflictError(outcome.current)
        case "unchanged":
          return outcome.record
        case "changed":
          await writeJson(id, DATA_FILE, outcome.data, assertLocked)
          return outcome.record
      }
    })
  }

  return {
    root,
    publish,
    get,
    list,
    file,
    remove,
    rename: renameArtifact,
    giveTo,
    addDocumentImage,
    feedback,
    comment,
    resolveComment,
    markDelivered,
    readData,
    writeData,
  }
}
