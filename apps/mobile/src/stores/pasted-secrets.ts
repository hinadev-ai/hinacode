import { secretMention } from "@shared/mentions.ts"
import { type DetectedSecret, detectSecrets } from "@shared/secretDetection.ts"
import { create } from "zustand"
import { useShallow } from "zustand/react/shallow"
import { editedRange } from "@/lib/composer-text"
import { call } from "@/lib/connection"
import { useDrafts } from "@/stores/drafts"

const SHORTEST_SECRET = 8

interface PastedSecrets {
  readonly secrets: readonly DetectedSecret[]
  readonly saving: boolean
}

const nothingPasted: PastedSecrets = { secrets: [], saving: false }

const usePasted = create<{ readonly byThreadId: Readonly<Record<string, PastedSecrets>> }>()(() => ({ byThreadId: {} }))

const pastedIn = (threadId: string) => usePasted.getState().byThreadId[threadId] ?? nothingPasted

const update = (threadId: string, change: Partial<PastedSecrets>) =>
  usePasted.setState(({ byThreadId }) => {
    const { [threadId]: current = nothingPasted, ...rest } = byThreadId
    const next = { ...current, ...change }
    return { byThreadId: next.secrets.length === 0 && !next.saving ? rest : { ...rest, [threadId]: next } }
  })

export const pastedSecrets = (threadId: string) => pastedIn(threadId).secrets

export const isSavingSecrets = (threadId: string) => pastedIn(threadId).saving

export const useSavingSecrets = (threadId: string) =>
  usePasted((state) => (state.byThreadId[threadId] ?? nothingPasted).saving)

export function usePastedSecrets(threadId: string, text: string): readonly DetectedSecret[] {
  return usePasted(
    useShallow((state) =>
      (state.byThreadId[threadId] ?? nothingPasted).secrets.filter((secret) => text.includes(secret.match)),
    ),
  )
}

export function detectPastedSecrets(threadId: string, before: string, after: string) {
  const { start, end } = editedRange(before, after)
  if (end - start < SHORTEST_SECRET) return
  const { secrets } = pastedIn(threadId)
  const found = detectSecrets(after).filter(
    ({ match }) => !before.includes(match) && !secrets.some((other) => other.match === match),
  )
  if (found.length > 0) update(threadId, { secrets: [...secrets, ...found] })
}

export const forgetSecrets = (threadId: string, done: readonly DetectedSecret[]) =>
  update(threadId, {
    secrets: pastedIn(threadId).secrets.filter(({ match }) => !done.some((other) => other.match === match)),
  })

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

export function withSecretMentions(text: string, saved: readonly DetectedSecret[]) {
  if (saved.length === 0) return text
  const mentions = new Map(
    saved.flatMap(({ match, value, name }) => [match, value].map((found) => [found, secretMention(name)] as const)),
  )
  const longestFirst = [...mentions.keys()].sort((a, b) => b.length - a.length)
  const next = text.replace(new RegExp(longestFirst.map(escaped).join("|"), "g"), (found) => mentions.get(found) ?? found)
  return saved.some(({ name }) => next.endsWith(secretMention(name))) ? `${next} ` : next
}

export async function saveSecrets(threadId: string, named: readonly DetectedSecret[]) {
  update(threadId, { saving: true })
  try {
    const results = await Promise.allSettled(
      named.map(({ name, value }) => call("secrets.attach", { threadId, name, value })),
    )
    const saved = named.filter((_, index) => results[index]?.status === "fulfilled")
    const { byThreadId, setText } = useDrafts.getState()
    setText(threadId, withSecretMentions(byThreadId[threadId] ?? "", saved))
    forgetSecrets(threadId, saved)
    const failed = results.find((result) => result.status === "rejected")
    if (failed !== undefined) throw failed.reason
  } finally {
    update(threadId, { saving: false })
  }
}
