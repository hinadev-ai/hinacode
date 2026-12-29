import { create } from "zustand"
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware"
import type { Attachment, LineComment, RaceContender, RunsOn } from "../../shared/domain.ts"
import { isLocalFile, unsentText } from "../../shared/outbox.ts"
import { formatReplyQuote, type ReplyQuote } from "../lib/replyQuote.ts"
import { storedEntries, storedThreadEntry, threadPartitionedStorage, withForeignEntries } from "../lib/threadStorage.ts"
import { windowRole } from "../lib/windowEntry.ts"
import { ownsThread } from "./threadWindows.ts"

export type { LineComment }

export interface Draft {
  readonly text: string
  readonly attachments: ReadonlyArray<Attachment>
  readonly workspace: { readonly mode: "local" | "worktree"; readonly ref: string } | null
  readonly comments: ReadonlyArray<LineComment>
  readonly quotes: ReadonlyArray<ReplyQuote>
  readonly raceContenders: ReadonlyArray<RaceContender>
  readonly runOn?: RunsOn | undefined
}

const notStored: StateStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined }

const DRAFT_SAVE_DEBOUNCE_MS = 250

function debouncedStorage(backing: StateStorage): StateStorage & { readonly flush: () => void } {
  const pending = new Map<string, string | null>()
  let timer: ReturnType<typeof setTimeout> | null = null

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    const entries = [...pending]
    pending.clear()
    for (const [key, value] of entries) {
      try {
        if (value === null) backing.removeItem(key)
        else backing.setItem(key, value)
      } catch {
        continue
      }
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", flush)
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") flush()
      })
    }
  }

  return {
    flush,
    getItem: (name) => (pending.has(name) ? (pending.get(name) ?? null) : backing.getItem(name)),
    setItem: (name, value) => {
      pending.set(name, value)
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(flush, DRAFT_SAVE_DEBOUNCE_MS)
    },
    removeItem: (name) => {
      pending.set(name, null)
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(flush, DRAFT_SAVE_DEBOUNCE_MS)
    },
  }
}

const STORAGE_KEY = "hinacode.drafts"

const storage =
  windowRole.kind === "pullRequest" || typeof window === "undefined"
    ? null
    : debouncedStorage(threadPartitionedStorage(window.localStorage, "byThreadId", ownsThread))

export const flushDrafts = () => storage?.flush()

export const emptyDraft: Draft = {
  text: "",
  attachments: [],
  workspace: null,
  comments: [],
  quotes: [],
  raceContenders: [],
}

const sameContender = (a: RaceContender, b: RaceContender) =>
  a.provider === b.provider && a.model === b.model && (a.accountId ?? null) === (b.accountId ?? null)

const MAX_RACE_CONTENDERS = 3

export const hasContent = (draft: Draft) =>
  draft.text.trim() !== "" || draft.attachments.length > 0 || draft.comments.length > 0 || draft.quotes.length > 0

interface DraftsState {
  readonly byThreadId: Readonly<Record<string, Draft>>
  readonly placing: Readonly<Record<string, Draft>>
  readonly setText: (threadId: string, text: string) => void
  readonly appendText: (threadId: string, text: string) => void
  readonly appendBlock: (threadId: string, block: string) => void
  readonly appendMention: (threadId: string, path: string) => void
  readonly addAttachments: (threadId: string, attachments: ReadonlyArray<Attachment>) => void
  readonly removeAttachment: (threadId: string, attachmentId: string) => void
  readonly replaceAttachment: (threadId: string, attachmentId: string, next: Attachment) => void
  readonly setWorkspace: (threadId: string, workspace: Draft["workspace"]) => void
  readonly setRunOn: (threadId: string, runOn: RunsOn | undefined) => void
  readonly addComment: (threadId: string, comment: LineComment) => void
  readonly updateComment: (threadId: string, commentId: string, body: string) => void
  readonly removeComment: (threadId: string, commentId: string) => void
  readonly addQuote: (threadId: string, text: string) => void
  readonly removeQuote: (threadId: string, quoteId: string) => void
  readonly toggleRaceContender: (threadId: string, contender: RaceContender) => void
  readonly removeRaceContender: (threadId: string, contender: RaceContender) => void
  readonly take: (threadId: string) => Draft
  readonly clearSent: (threadId: string, sent: Draft) => void
  readonly place: <T>(threadId: string, sent: Draft, work: () => Promise<T>) => Promise<T>
  readonly restore: (
    threadId: string,
    draft: Omit<Draft, "raceContenders"> & { readonly raceContenders?: Draft["raceContenders"] },
  ) => void
  readonly discard: (threadId: string) => void
}

const withDraft = (byThreadId: Readonly<Record<string, Draft>>, threadId: string, draft: Draft) => {
  const { [threadId]: _previous, ...rest } = byThreadId
  return draft.text === "" &&
    draft.attachments.length === 0 &&
    draft.workspace === null &&
    draft.comments.length === 0 &&
    draft.quotes.length === 0 &&
    draft.raceContenders.length === 0 &&
    draft.runOn === undefined
    ? rest
    : { ...rest, [threadId]: draft }
}

const joined = (
  sent: Omit<Draft, "raceContenders"> & { readonly raceContenders?: Draft["raceContenders"] },
  draft: Draft,
): Draft => ({
  text: [sent.text, draft.text].filter((text) => text !== "").join("\n"),
  attachments: [...sent.attachments, ...draft.attachments],
  workspace: draft.workspace ?? sent.workspace,
  comments: [...sent.comments, ...draft.comments],
  quotes: [...sent.quotes, ...draft.quotes],
  raceContenders: [...(sent.raceContenders ?? []), ...draft.raceContenders],
  ...((draft.runOn ?? sent.runOn) && { runOn: draft.runOn ?? sent.runOn }),
})

const withPlacing = ({ byThreadId, placing }: Pick<DraftsState, "byThreadId" | "placing">) =>
  Object.entries(placing).reduce(
    (drafts, [threadId, sent]) => withDraft(drafts, threadId, joined(sent, drafts[threadId] ?? emptyDraft)),
    byThreadId,
  )

const restoredDrafts = (persisted: unknown): Record<string, Draft> => {
  const stored: unknown = (persisted as { byThreadId?: unknown } | undefined)?.byThreadId
  if (typeof stored !== "object" || stored === null) return {}
  return Object.fromEntries(
    Object.entries(stored).map(([threadId, stored]: [string, unknown]) => {
      const draft = { ...emptyDraft, ...(stored as Partial<Draft>) }
      return [threadId, { ...draft, attachments: draft.attachments.filter((file) => !isLocalFile(file)) }]
    }),
  )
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
        placing: {},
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
        setRunOn: (threadId, runOn) => update(threadId, (draft) => ({ ...draft, runOn })),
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
        addQuote: (threadId, text) => {
          if (formatReplyQuote(text) === "") return
          update(threadId, (draft) => ({ ...draft, quotes: [...draft.quotes, { id: crypto.randomUUID(), text }] }))
        },
        removeQuote: (threadId, quoteId) =>
          update(threadId, (draft) => ({ ...draft, quotes: draft.quotes.filter((quote) => quote.id !== quoteId) })),
        toggleRaceContender: (threadId, contender) =>
          update(threadId, (draft) => {
            const exists = draft.raceContenders.some((existing) => sameContender(existing, contender))
            if (exists) {
              return {
                ...draft,
                raceContenders: draft.raceContenders.filter((existing) => !sameContender(existing, contender)),
              }
            }
            if (draft.raceContenders.length >= MAX_RACE_CONTENDERS) return draft
            return { ...draft, raceContenders: [...draft.raceContenders, contender] }
          }),
        removeRaceContender: (threadId, contender) =>
          update(threadId, (draft) => ({
            ...draft,
            raceContenders: draft.raceContenders.filter((existing) => !sameContender(existing, contender)),
          })),
        take: (threadId) => {
          const draft = get().byThreadId[threadId] ?? emptyDraft
          update(threadId, () => emptyDraft)
          return draft
        },
        clearSent: (threadId, sent) =>
          update(threadId, (draft) => ({
            ...emptyDraft,
            text: unsentText(draft.text, sent.text),
            attachments: draft.attachments.filter(({ id }) => !sent.attachments.some((other) => other.id === id)),
            comments: draft.comments.filter(({ id }) => !sent.comments.some((other) => other.id === id)),
            quotes: draft.quotes.filter(({ id }) => !sent.quotes.some((other) => other.id === id)),
          })),
        place: async (threadId, sent, work) => {
          set(({ placing }) => ({ placing: { ...placing, [threadId]: sent } }))
          try {
            return await work()
          } finally {
            set(({ placing: { [threadId]: _placed, ...placing } }) => ({ placing }))
          }
        },
        restore: (threadId, sent) => update(threadId, (draft) => joined(sent, draft)),
        discard: (threadId) => update(threadId, () => emptyDraft),
      }
    },
    {
      name: STORAGE_KEY,
      storage: createJSONStorage(() => storage ?? notStored),
      partialize: (state) => ({ byThreadId: withPlacing(state) }),
      merge: (persisted, current) => ({ ...current, byThreadId: restoredDrafts(persisted) }),
    },
  ),
)

export const reloadThreadDraft = (threadId: string) => {
  const stored = restoredDrafts({
    byThreadId: { [threadId]: storedThreadEntry(localStorage, STORAGE_KEY, "byThreadId", threadId) },
  })
  useDrafts.setState((state) => ({ byThreadId: withDraft(state.byThreadId, threadId, stored[threadId] ?? emptyDraft) }))
}

if (storage !== null)
  window.addEventListener("storage", ({ key, newValue }) => {
    if (key !== STORAGE_KEY) return
    const stored = restoredDrafts({ byThreadId: storedEntries(newValue, "byThreadId") })
    useDrafts.setState((state) => ({ byThreadId: withForeignEntries(state.byThreadId, stored, ownsThread) }))
  })
