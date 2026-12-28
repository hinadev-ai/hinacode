import { safeFileName } from "@shared/fileTransfer.ts"
import { Directory, File, Paths } from "expo-file-system"

export interface DraftFileKey {
  readonly id: string
  readonly name: string
}

export const keepsDraftFiles = true

const root = () => new Directory(Paths.document, "draft-files")
const folderOf = (id: string) => new Directory(root(), id)
const fileOf = ({ id, name }: DraftFileKey) => new File(folderOf(id), safeFileName(name))

export async function saveDraftFile(key: DraftFileKey, base64: string) {
  folderOf(key.id).create({ intermediates: true, idempotent: true })
  await fileOf(key).write(base64, { encoding: "base64" })
}

export const readDraftFile = (key: DraftFileKey) => fileOf(key).base64()

export const draftFileUri = (key: DraftFileKey) => fileOf(key).uri

export function deleteDraftFiles(files: readonly DraftFileKey[]) {
  for (const { id } of files) {
    const folder = folderOf(id)
    if (folder.exists) folder.delete()
  }
}

export function keepOnlyDraftFiles(ids: ReadonlySet<string>) {
  if (!root().exists) return
  for (const entry of root().list()) if (!ids.has(entry.name)) entry.delete()
}
