import { create } from "zustand"

export interface QuestionDraft {
  readonly picked: Readonly<Record<string, readonly string[]>>
  readonly typed: Readonly<Record<string, string>>
  readonly step: number
  readonly answered: boolean
}

const emptyDraft: QuestionDraft = { picked: {}, typed: {}, step: 0, answered: false }

const useStore = create<{ readonly byRequestId: Readonly<Record<string, QuestionDraft>> }>()(() => ({ byRequestId: {} }))

export const useQuestionDraft = (requestId: string) => useStore((state) => state.byRequestId[requestId]) ?? emptyDraft

export const updateQuestionDraft = (requestId: string, change: Partial<QuestionDraft>) =>
  useStore.setState(({ byRequestId }) => ({
    byRequestId: { ...byRequestId, [requestId]: { ...(byRequestId[requestId] ?? emptyDraft), ...change } },
  }))

export const forgetQuestionDraft = (requestId: string) =>
  useStore.setState(({ byRequestId: { [requestId]: _answered, ...byRequestId } }) => ({ byRequestId }))
