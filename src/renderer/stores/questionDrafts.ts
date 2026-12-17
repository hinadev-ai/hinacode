import { create } from "zustand"

export interface AnswerDraft {
  readonly picked: ReadonlyArray<string>
  readonly text: string
}

interface QuestionDraft {
  readonly answers: Readonly<Record<string, AnswerDraft>>
  readonly step: number
}

const emptyDraft: QuestionDraft = { answers: {}, step: 0 }

const useStore = create<{ readonly byId: Readonly<Record<string, QuestionDraft>> }>()(() => ({ byId: {} }))

export const useQuestionDraft = (id: string) => useStore((state) => state.byId[id]) ?? emptyDraft

const update = (id: string, change: (draft: QuestionDraft) => QuestionDraft) =>
  useStore.setState(({ byId }) => ({ byId: { ...byId, [id]: change(byId[id] ?? emptyDraft) } }))

export const setQuestionStep = (id: string, step: number) => update(id, (draft) => ({ ...draft, step }))

export const setQuestionAnswer = (id: string, questionId: string, answer: AnswerDraft) =>
  update(id, (draft) => ({ ...draft, answers: { ...draft.answers, [questionId]: answer } }))

export const forgetQuestionDraft = (id: string) =>
  useStore.setState(({ byId: { [id]: _answered, ...byId } }) => ({ byId }))
