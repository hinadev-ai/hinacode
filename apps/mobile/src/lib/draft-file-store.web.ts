import type { DraftFileKey } from "./draft-file-store"

export const keepsDraftFiles = false

const contents = new Map<string, string>()

export const saveDraftFile = async ({ id }: DraftFileKey, base64: string) => void contents.set(id, base64)

export async function readDraftFile({ id, name }: DraftFileKey) {
  const base64 = contents.get(id)
  if (base64 === undefined) throw new Error(`${name} is no longer in memory`)
  return base64
}

export const draftFileUri = ({ id }: DraftFileKey) => `data:;base64,${contents.get(id) ?? ""}`

export const deleteDraftFiles = (files: readonly DraftFileKey[]) => files.forEach(({ id }) => contents.delete(id))

export const keepOnlyDraftFiles = (_ids: ReadonlySet<string>) => {}
