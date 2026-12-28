import { create } from "zustand"
import type { Changes, ChangesScope } from "../../shared/domain.ts"
import type { LineSelection } from "../lib/patchLines.ts"
import { useDrafts } from "./drafts.ts"

export type DiffStyle = "unified" | "split"

const DIFF_STYLE_KEY = "hinacode.changesDiffStyle"
const AUTO_OPEN_FILES = 5
const AUTO_OPEN_LINES = 300

export type ChangedFile = Changes["files"][number]

interface EditTarget {
  readonly kind: "edit"
  readonly commentId: string
  readonly savedBody: string
}

export interface CommentForm {
  readonly id: string
  readonly target: ({ readonly kind: "new" } & LineSelection) | EditTarget
  readonly held: { readonly file: ChangedFile; readonly patch: string }
}

type CommentForms = Readonly<Record<string, CommentForm>>

const NO_FORMS: CommentForms = {}

type OpenPaths = Readonly<Record<string, boolean>>

const NONE_DECIDED: OpenPaths = {}

const diffKey = (threadId: string, scope: ChangesScope) => `${threadId}\n${scope}`

export const opensByDefault = (files: number, changedLines: number) =>
  files <= AUTO_OPEN_FILES && changedLines <= AUTO_OPEN_LINES

interface ChangesState {
  readonly openPaths: Readonly<Record<string, OpenPaths>>
  readonly commentForms: Readonly<Record<string, CommentForms>>
  readonly typedComments: Readonly<Record<string, string>>
  readonly diffStyle: DiffStyle
  readonly revealRequest: { readonly threadId: string; readonly path: string } | null
  readonly setOpen: (threadId: string, scope: ChangesScope, paths: ReadonlyArray<string>, open: boolean) => void
  readonly openUndecided: (threadId: string, scope: ChangesScope, paths: ReadonlyArray<string>) => void
  readonly openCommentForm: (threadId: string, scope: ChangesScope, form: CommentForm) => void
  readonly closeCommentForm: (threadId: string, scope: ChangesScope, path: string) => void
  readonly typeComment: (formId: string, body: string) => void
  readonly setDiffStyle: (diffStyle: DiffStyle) => void
  readonly reveal: (threadId: string, path: string) => void
  readonly clearRevealRequest: () => void
}

export const useChanges = create<ChangesState>()((set, get) => ({
  openPaths: {},
  commentForms: {},
  typedComments: {},
  diffStyle: localStorage.getItem(DIFF_STYLE_KEY) === "split" ? "split" : "unified",
  revealRequest: null,
  setOpen: (threadId, scope, paths, open) =>
    set(({ openPaths }) => {
      const key = diffKey(threadId, scope)
      return {
        openPaths: {
          ...openPaths,
          [key]: { ...openPaths[key], ...Object.fromEntries(paths.map((path) => [path, open])) },
        },
      }
    }),
  openUndecided: (threadId, scope, paths) => {
    const decided = selectOpenPaths(threadId, scope)(get())
    const undecided = paths.filter((path) => decided[path] === undefined)
    if (undecided.length > 0) get().setOpen(threadId, scope, undecided, true)
  },
  openCommentForm: (threadId, scope, form) =>
    set(({ commentForms }) => {
      const key = diffKey(threadId, scope)
      return { commentForms: { ...commentForms, [key]: { ...commentForms[key], [form.held.file.path]: form } } }
    }),
  closeCommentForm: (threadId, scope, path) =>
    set(({ commentForms, typedComments }) => {
      const key = diffKey(threadId, scope)
      const { [path]: closed, ...forms } = commentForms[key] ?? NO_FORMS
      if (closed === undefined) return {}
      const { [closed.id]: _typed, ...typed } = typedComments
      return { commentForms: { ...commentForms, [key]: forms }, typedComments: typed }
    }),
  typeComment: (formId, body) =>
    set(({ typedComments: { [formId]: _previous, ...others } }) => ({ typedComments: { ...others, [formId]: body } })),
  setDiffStyle: (diffStyle) => {
    localStorage.setItem(DIFF_STYLE_KEY, diffStyle)
    set({ diffStyle })
  },
  reveal: (threadId, path) => {
    get().setOpen(threadId, "worktree", [path], true)
    set({ revealRequest: { threadId, path } })
  },
  clearRevealRequest: () => set({ revealRequest: null }),
}))

export const selectOpenPaths = (threadId: string, scope: ChangesScope) => (state: Pick<ChangesState, "openPaths">) =>
  state.openPaths[diffKey(threadId, scope)] ?? NONE_DECIDED

export const selectCommentForms =
  (threadId: string, scope: ChangesScope) => (state: Pick<ChangesState, "commentForms">) =>
    state.commentForms[diffKey(threadId, scope)] ?? NO_FORMS

const SCOPES: ReadonlyArray<ChangesScope> = ["worktree", "turn"]

export const saveOpenEdits = (threadId: string) => {
  const { typedComments, closeCommentForm } = useChanges.getState()
  const { byThreadId, updateComment } = useDrafts.getState()
  const comments = byThreadId[threadId]?.comments ?? []
  const edits = new Map<string, EditTarget>()
  for (const scope of SCOPES) {
    for (const { id, target, held } of Object.values(selectCommentForms(threadId, scope)(useChanges.getState()))) {
      if (target.kind !== "edit") continue
      edits.set(id, target)
      closeCommentForm(threadId, scope, held.file.path)
    }
  }
  for (const [formId, typed] of Object.entries(typedComments)) {
    const edit = edits.get(formId)
    const body = typed.trim()
    if (!edit || body === "") continue
    const current = comments.find((comment) => comment.id === edit.commentId)
    if (current?.body === edit.savedBody) updateComment(threadId, edit.commentId, body)
  }
}
