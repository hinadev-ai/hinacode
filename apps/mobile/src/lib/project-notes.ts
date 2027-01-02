import { INSTRUCTIONS_FILE, MEMORY_FILE, MEMORY_LINE_CAP, memoryLineCount } from "@shared/domain.ts"
import type { RpcRequest } from "@shared/contract.ts"
import { copy } from "@/lib/copy"

export const projectNotes = [
  { file: INSTRUCTIONS_FILE, title: copy("bot_instructions_title"), empty: copy("bot_instructions_empty"), icon: "Book" },
  { file: MEMORY_FILE, title: copy("bot_memory_title"), empty: copy("bot_memory_empty"), icon: "Brain" },
] as const

export type ProjectNote = (typeof projectNotes)[number]

const NEAR_CAP = MEMORY_LINE_CAP - 20

export const memoryLines = (file: string, text: string) => {
  const count = file === MEMORY_FILE ? memoryLineCount(text) : 0
  return count < NEAR_CAP ? null : copy("bot_memory_lines", { count: String(count), cap: String(MEMORY_LINE_CAP) })
}

export const withoutTitle = (text: string) => text.replace(/^# .*(\n|$)/, "")

export interface NoteCalls {
  readonly create: (payload: RpcRequest<"fs.create">) => Promise<unknown>
  readonly write: (payload: RpcRequest<"fs.write">) => Promise<unknown>
}

export async function saveNote(
  { create, write }: NoteCalls,
  note: { readonly root: string; readonly path: string },
  { base, text }: { readonly base: string | null; readonly text: string },
) {
  // FIXME: fs.write refuses a missing file, so create it empty and write over "".
  if (base === null) await create({ ...note, kind: "file" }).catch(() => undefined)
  await write({ ...note, content: text, expected: base ?? "" })
}
