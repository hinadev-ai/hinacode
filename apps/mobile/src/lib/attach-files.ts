import type { Attachment } from "@shared/domain.ts"
import { fileBytes, OUTBOX_MAX_FILE_BYTES, type OutboxFile, type OutboxMessage } from "@shared/outbox.ts"
import { getDocumentAsync } from "expo-document-picker"
import { File } from "expo-file-system"
import { getPendingResultAsync } from "expo-image-picker"
import { Platform } from "react-native"
import { call, RpcError } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { deleteDraftFiles, readDraftFile, saveDraftFile } from "@/lib/draft-file-store"
import { errorText } from "@/lib/error-text"
import { ATTACHMENT_LIMIT_BYTES, fileKind, isWebPage, previewMime } from "@/lib/file-kinds"
import { formatBytes } from "@/lib/format-bytes"
import { imageDataUrl, pickImages, type StageableImage } from "@/lib/stage-images"
import { documentStorage, flushDocumentStorage } from "@/lib/storage"
import { newServerId } from "@/lib/stored-target"
import { useBanner } from "@/stores/banner"
import { type DraftFile, useDrafts } from "@/stores/drafts"

export interface PickedFile {
  readonly uri: string
  readonly name: string
  readonly size?: number
  readonly mimeType?: string
}

type Picked = PickedFile | (StageableImage & { readonly name?: undefined })

const UNKNOWN_TYPE = "application/octet-stream"

export function uploadMime(name: string, reported: string | undefined) {
  const type = previewMime(name, reported) ?? UNKNOWN_TYPE
  const valid = /^[\w.+-]+\/[\w.+-]+$/.test(type) ? type : UNKNOWN_TYPE
  const kind = fileKind(name, valid)
  if (kind === "markdown") return "text/markdown"
  if (kind === "svg") return "image/svg+xml"
  if (kind === "text" && !isWebPage(name, valid) && /^(image|audio|video)\//.test(valid)) return "text/plain"
  return valid
}

async function readPicked(picked: Picked): Promise<OutboxFile> {
  if (picked.name === undefined) return imageDataUrl(picked)
  const { uri, name, size, mimeType } = picked
  if (fileKind(name, mimeType) === "image") return imageDataUrl({ uri, fileName: name })
  const file = new File(uri)
  const tooLarge = () =>
    new Error(copy("mobile_files_too_large", { name, limit: formatBytes(ATTACHMENT_LIMIT_BYTES) }))
  if ((size ?? file.size) > ATTACHMENT_LIMIT_BYTES) throw tooLarge()
  const base64 = await file.base64().catch(() => {
    throw new Error(copy("mobile_composer_image_unreadable", { name }))
  })
  const dataUrl = `data:${uploadMime(name, mimeType)};base64,${base64}`
  if (fileBytes(dataUrl) > ATTACHMENT_LIMIT_BYTES) throw tooLarge()
  return { name, dataUrl }
}

export async function saveAsDraft({ name, dataUrl }: OutboxFile): Promise<DraftFile> {
  const comma = dataUrl.indexOf(",")
  const mime = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? UNKNOWN_TYPE
  const file: DraftFile = {
    id: newServerId(),
    name,
    mime,
    bytes: fileBytes(dataUrl),
    saved: true,
    attachment: null,
    upload: null,
  }
  await saveDraftFile(file, dataUrl.slice(comma + 1))
  return file
}

const contentOf = async (file: DraftFile): Promise<OutboxFile> => ({
  name: file.name,
  dataUrl: `data:${file.mime};base64,${await readDraftFile(file)}`,
})

const lostConnection = (cause: unknown) =>
  cause instanceof RpcError && (cause.tag === "Offline" || cause.tag === "Timeout")

export async function uploadFile(threadId: string, file: DraftFile) {
  const { changeFile } = useDrafts.getState()
  changeFile(threadId, file.id, { upload: "uploading" })
  try {
    const attachment = await call("attachments.stage", { threadId, source: await contentOf(file) })
    changeFile(threadId, file.id, { attachment, upload: null })
  } catch (cause) {
    changeFile(threadId, file.id, { upload: lostConnection(cause) ? null : "failed" })
  }
  flushDocumentStorage()
}

const heldBytes = (threadId: string) =>
  (useDrafts.getState().files[threadId] ?? [])
    .filter(({ attachment }) => attachment === null)
    .reduce((sum, { bytes }) => sum + bytes, 0)

export async function attachFiles(threadId: string, picked: readonly Picked[], held: boolean): Promise<string | null> {
  const problems: string[] = []
  const added: DraftFile[] = []
  for (const each of picked) {
    try {
      const content = await readPicked(each)
      if (held && heldBytes(threadId) + fileBytes(content.dataUrl) > OUTBOX_MAX_FILE_BYTES)
        throw new Error(copy("outbox_files_too_large"))
      const file = await saveAsDraft(content)
      useDrafts.getState().addFiles(threadId, [held ? file : { ...file, upload: "uploading" }])
      added.push(file)
    } catch (cause) {
      problems.push(errorText(cause))
    }
  }
  flushDocumentStorage()
  if (!held) await Promise.all(added.map((file) => uploadFile(threadId, file)))
  return problems.length === 0 ? null : problems.join("\n")
}

export async function messageFiles(files: readonly DraftFile[]): Promise<Pick<OutboxMessage, "attachments" | "files">> {
  return {
    attachments: files.flatMap(({ attachment }) => attachment ?? []),
    files: await Promise.all(files.filter(({ attachment }) => attachment === null).map(contentOf)),
  }
}

const sentAsIs = (attachment: Attachment): DraftFile => {
  const { id, name, mime, bytes } = attachment
  return { id, name, mime, bytes, saved: false, attachment, upload: null }
}

export async function draftOf({ attachments, files }: Pick<OutboxMessage, "attachments" | "files">) {
  const held: DraftFile[] = []
  try {
    for (const file of files) held.push(await saveAsDraft(file))
  } catch (cause) {
    deleteDraftFiles(held)
    throw cause
  }
  return [...attachments.map(sentAsIs), ...held]
}

export async function pickFiles(): Promise<readonly PickedFile[]> {
  const picked = await getDocumentAsync({ multiple: true, copyToCacheDirectory: false })
  return picked.canceled ? [] : picked.assets
}

const PICKING_KEY = "hinacode.picking"

export async function pickPhotos(threadId: string) {
  documentStorage.setItem(PICKING_KEY, threadId)
  flushDocumentStorage()
  return pickImages().finally(() => documentStorage.removeItem(PICKING_KEY))
}

// FIXME: Android can stop the app while the photo picker is open. The picker keeps the photos for the next start, but not the thread they were for.
export async function recoverPickedPhotos() {
  if (Platform.OS !== "android") return
  const threadId = await documentStorage.getItem(PICKING_KEY)
  if (threadId === null) return
  documentStorage.removeItem(PICKING_KEY)
  const pending = await getPendingResultAsync()
  if (pending === null || !("assets" in pending) || pending.assets === null) return
  const problem = await attachFiles(threadId, pending.assets, true)
  if (problem !== null)
    useBanner.getState().show({ kind: "failed", title: copy("mobile_composer_attach_failed"), body: problem })
}
