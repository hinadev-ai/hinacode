import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import type { Attachment, LineComment } from "../../shared/domain.ts"
import { formatReplyQuote } from "../lib/replyQuote.ts"
import { windowEntry } from "../lib/windowEntry.ts"

export type { LineComment }

export interface Draft {
  readonly text: string
  readonly attachments: ReadonlyArray<Attachment>
  readonly workspace: { readonly mode: "local" | "worktree"; readonly ref: string } | null
  readonly comments: ReadonlyArray<LineComment>
}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

export const emptyDraft: Draft = { text: "", attachments: [], workspace: null, comments: [] }

export const hasContent = (draft: Draft) =>
  draft.text.trim() !== "" || draft.attachments.length > 0 || draft.comments.length > 0

interface DraftsState {
  readonly byThreadId: Readonly<Record<string, Draft>>
  readonly setText: (threadId: string, text: string) => void
  readonly appendText: (threadId: string, text: string) => void
  readonly appendBlock: (threadId: string, block: string) => void
  readonly appendQuote: (threadId: string, text: string) => void
  readonly appendMention: (threadId: string, path: string) => void
  readonly addAttachments: (threadId: string, attachments: ReadonlyArray<Attachment>) => void
  readonly removeAttachment: (threadId: string, attachmentId: string) => void
  readonly replaceAttachment: (threadId: string, attachmentId: string, next: Attachment) => void
  readonly setWorkspace: (threadId: string, workspace: Draft["workspace"]) => void
  readonly addComment: (threadId: string, comment: LineComment) => void
  readonly updateComment: (threadId: string, commentId: string, body: string) => void
  readonly removeComment: (threadId: string, commentId: string) => void
  readonly take: (threadId: string) => Draft
  readonly restore: (threadId: string, draft: Draft) => void
  readonly discard: (threadId: string) => void
}

const withDraft = (byThreadId: Readonly<Record<string, Draft>>, threadId: string, draft: Draft) => {
  const { [threadId]: _previous, ...rest } = byThreadId
  return draft.text === "" && draft.attachments.length === 0 && draft.workspace === null && draft.comments.length === 0
    ? rest
    : { ...rest, [threadId]: draft }
}

export const useDrafts = create<DraftsState>()(
  persist(
    (set, get) => {
      const update = (threadId: string, change: (draft: Draft) => Draft) =>
        set((state) => ({
          byThreadId: withDraft(state.byThreadId, threadId, change(state.byThreadId[threadId] ?? emptyDraft)),
        }))

      return {
        byThreadId: {},
        setText: (threadId, text) => update(threadId, (draft) => ({ ...draft, text })),
        appendText: (threadId, text) =>
          update(threadId, (draft) => ({
            ...draft,
            text: `${draft.text}${draft.text === "" || /\s$/.test(draft.text) ? "" : " "}${text} `,
          })),
        appendBlock: (threadId, block) =>
          update(threadId, (draft) => {
            const before = draft.text.trimEnd()
            return { ...draft, text: `${before}${before === "" ? "" : "\n"}${block}\n` }
          }),
        appendQuote: (threadId, text) => {
          const quote = formatReplyQuote(text)
          if (quote === "") return
          update(threadId, (draft) => {
            const before = draft.text.trimEnd()
            return { ...draft, text: `${before}${before === "" ? "" : "\n\n"}${quote}\n\n` }
          })
        },
        appendMention: (threadId, path) => get().appendText(threadId, `@${path}`),
        addAttachments: (threadId, attachments) =>
          update(threadId, (draft) => ({ ...draft, attachments: [...draft.attachments, ...attachments] })),
        removeAttachment: (threadId, attachmentId) =>
          update(threadId, (draft) => ({
            ...draft,
            attachments: draft.attachments.filter((attachment) => attachment.id !== attachmentId),
          })),
        replaceAttachment: (threadId, attachmentId, next) =>
          update(threadId, (draft) => ({
            ...draft,
            attachments: draft.attachments.map((attachment) => (attachment.id === attachmentId ? next : attachment)),
          })),
        setWorkspace: (threadId, workspace) => update(threadId, (draft) => ({ ...draft, workspace })),
        addComment: (threadId, comment) =>
          update(threadId, (draft) => ({ ...draft, comments: [...draft.comments, comment] })),
        updateComment: (threadId, commentId, body) =>
          update(threadId, (draft) => ({
            ...draft,
            comments: draft.comments.map((comment) => (comment.id === commentId ? { ...comment, body } : comment)),
          })),
        removeComment: (threadId, commentId) =>
          update(threadId, (draft) => ({
            ...draft,
            comments: draft.comments.filter((comment) => comment.id !== commentId),
          })),
        take: (threadId) => {
          const draft = get().byThreadId[threadId] ?? emptyDraft
          update(threadId, () => emptyDraft)
          return draft
        },
        restore: (threadId, sent) =>
          update(threadId, (draft) => ({
            text: [sent.text, draft.text].filter((text) => text !== "").join("\n"),
            attachments: [...sent.attachments, ...draft.attachments],
            workspace: draft.workspace ?? sent.workspace,
            comments: [...sent.comments, ...draft.comments],
          })),
        discard: (threadId) => update(threadId, () => emptyDraft),
      }
    },
    {
      name: "hinacode.drafts",
      storage: createJSONStorage(() => (windowEntry === null ? window.localStorage : notStored)),
      partialize: (state) => ({ byThreadId: state.byThreadId }),
    },
  ),
)
