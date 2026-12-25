import type { Attachment } from "@shared/domain.ts"
import { type OutboxFile, unsentText } from "@shared/outbox.ts"
import { create } from "zustand"
import { createJSONStorage, persist } from "zustand/middleware"
import { documentStorage } from "@/lib/storage"

export interface DraftImage {
  readonly attachment: Attachment
  readonly preview: string
  readonly file?: OutboxFile
}

export interface Draft {
  readonly text: string
  readonly images: readonly DraftImage[]
}

export interface Workspace {
  readonly mode: "local" | "worktree"
  readonly ref: string
}

interface DraftsState {
  readonly byThreadId: Readonly<Record<string, string>>
  readonly images: Readonly<Record<string, readonly DraftImage[]>>
  readonly workspaces: Readonly<Record<string, Workspace>>
  readonly setText: (threadId: string, text: string) => void
  readonly addImages: (threadId: string, images: readonly DraftImage[]) => void
  readonly removeImage: (threadId: string, id: string) => void
  readonly setWorkspace: (threadId: string, workspace: Workspace | null) => void
  readonly clearSent: (threadId: string, sent: Draft) => void
  readonly restore: (threadId: string, draft: Draft) => void
}

const withText = (byThreadId: Readonly<Record<string, string>>, threadId: string, text: string) => {
  const { [threadId]: _previous, ...rest } = byThreadId
  return text === "" ? rest : { ...rest, [threadId]: text }
}

const withImages = (
  byThreadId: Readonly<Record<string, readonly DraftImage[]>>,
  threadId: string,
  images: readonly DraftImage[],
) => {
  const { [threadId]: _previous, ...rest } = byThreadId
  return images.length === 0 ? rest : { ...rest, [threadId]: images }
}

export const useDrafts = create<DraftsState>()(
  persist(
    (set, get) => ({
      byThreadId: {},
      images: {},
      workspaces: {},
      setText: (threadId, text) => set((state) => ({ byThreadId: withText(state.byThreadId, threadId, text) })),
      addImages: (threadId, images) =>
        set((state) => ({
          images: withImages(state.images, threadId, [...(state.images[threadId] ?? []), ...images]),
        })),
      removeImage: (threadId, id) =>
        set((state) => ({
          images: withImages(
            state.images,
            threadId,
            (state.images[threadId] ?? []).filter((image) => image.attachment.id !== id),
          ),
        })),
      setWorkspace: (threadId, workspace) =>
        set((state) => {
          const { [threadId]: _previous, ...rest } = state.workspaces
          return { workspaces: workspace === null ? rest : { ...rest, [threadId]: workspace } }
        }),
      clearSent: (threadId, sent) =>
        set((state) => ({
          byThreadId: withText(state.byThreadId, threadId, unsentText(state.byThreadId[threadId] ?? "", sent.text)),
          images: withImages(
            state.images,
            threadId,
            (state.images[threadId] ?? []).filter((image) => !sent.images.includes(image)),
          ),
        })),
      restore: (threadId, sent) => {
        const typed = get().byThreadId[threadId] ?? ""
        get().setText(threadId, [sent.text, typed].filter((text) => text !== "").join("\n"))
        set((state) => ({
          images: withImages(state.images, threadId, [...sent.images, ...(state.images[threadId] ?? [])]),
        }))
      },
    }),
    {
      name: "hinacode.drafts",
      storage: createJSONStorage(() => documentStorage),
      partialize: ({ byThreadId }) => ({ byThreadId }),
    },
  ),
)
