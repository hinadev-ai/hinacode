import type { Attachment } from "@shared/domain.ts"
import { unsentText } from "@shared/outbox.ts"
import { create } from "zustand"
import { createJSONStorage, persist } from "zustand/middleware"
import { deleteDraftFiles, keepsDraftFiles } from "@/lib/draft-file-store"
import { documentStorage } from "@/lib/storage"

export interface DraftFile {
  readonly id: string
  readonly name: string
  readonly mime: string
  readonly bytes: number
  readonly saved: boolean
  readonly attachment: Attachment | null
  readonly upload: "uploading" | "failed" | null
}

export interface Draft {
  readonly text: string
  readonly files: readonly DraftFile[]
}

export interface Workspace {
  readonly mode: "local" | "worktree"
  readonly ref: string
}

interface DraftsState {
  readonly byThreadId: Readonly<Record<string, string>>
  readonly files: Readonly<Record<string, readonly DraftFile[]>>
  readonly workspaces: Readonly<Record<string, Workspace>>
  readonly setText: (threadId: string, text: string) => void
  readonly addFiles: (threadId: string, files: readonly DraftFile[]) => void
  readonly changeFile: (threadId: string, id: string, change: Partial<Pick<DraftFile, "attachment" | "upload">>) => void
  readonly removeFile: (threadId: string, id: string) => void
  readonly setWorkspace: (threadId: string, workspace: Workspace | null) => void
  readonly clearSent: (threadId: string, sent: Draft) => void
  readonly restore: (threadId: string, draft: Draft) => void
}

const withText = (byThreadId: Readonly<Record<string, string>>, threadId: string, text: string) => {
  const { [threadId]: _previous, ...rest } = byThreadId
  return text === "" ? rest : { ...rest, [threadId]: text }
}

const withFiles = (
  byThreadId: Readonly<Record<string, readonly DraftFile[]>>,
  threadId: string,
  files: readonly DraftFile[],
) => {
  const { [threadId]: _previous, ...rest } = byThreadId
  return files.length === 0 ? rest : { ...rest, [threadId]: files }
}

const withoutUploads = (byThreadId: Readonly<Record<string, readonly DraftFile[]>>) =>
  Object.fromEntries(
    Object.entries(byThreadId).map(([threadId, files]) => [
      threadId,
      files.map((file) => (file.upload === "uploading" ? { ...file, upload: null } : file)),
    ]),
  )

export const useDrafts = create<DraftsState>()(
  persist(
    (set, get) => ({
      byThreadId: {},
      files: {},
      workspaces: {},
      setText: (threadId, text) => set((state) => ({ byThreadId: withText(state.byThreadId, threadId, text) })),
      addFiles: (threadId, files) =>
        set((state) => ({ files: withFiles(state.files, threadId, [...(state.files[threadId] ?? []), ...files]) })),
      changeFile: (threadId, id, change) =>
        set((state) => ({
          files: withFiles(
            state.files,
            threadId,
            (state.files[threadId] ?? []).map((file) => (file.id === id ? { ...file, ...change } : file)),
          ),
        })),
      removeFile: (threadId, id) => {
        const files = get().files[threadId] ?? []
        set((state) => ({
          files: withFiles(
            state.files,
            threadId,
            files.filter((file) => file.id !== id),
          ),
        }))
        deleteDraftFiles(files.filter((file) => file.id === id))
      },
      setWorkspace: (threadId, workspace) =>
        set((state) => {
          const { [threadId]: _previous, ...rest } = state.workspaces
          return { workspaces: workspace === null ? rest : { ...rest, [threadId]: workspace } }
        }),
      clearSent: (threadId, sent) => {
        const ids = new Set(sent.files.map(({ id }) => id))
        set((state) => ({
          byThreadId: withText(state.byThreadId, threadId, unsentText(state.byThreadId[threadId] ?? "", sent.text)),
          files: withFiles(
            state.files,
            threadId,
            (state.files[threadId] ?? []).filter(({ id }) => !ids.has(id)),
          ),
        }))
        deleteDraftFiles(sent.files)
      },
      restore: (threadId, sent) => {
        const typed = get().byThreadId[threadId] ?? ""
        get().setText(threadId, [sent.text, typed].filter((text) => text !== "").join("\n"))
        set((state) => ({
          files: withFiles(state.files, threadId, [...sent.files, ...(state.files[threadId] ?? [])]),
        }))
      },
    }),
    {
      name: "hinacode.drafts",
      storage: createJSONStorage(() => documentStorage),
      partialize: ({ byThreadId, files }) => ({ byThreadId, files: keepsDraftFiles ? withoutUploads(files) : {} }),
    },
  ),
)
