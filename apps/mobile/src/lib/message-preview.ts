import { coordinatorSnippet, parseCoordinatorEvent, type WorkerEvent, type WorkerStop } from "@shared/coordinatorEvents.ts"
import type { PeerMessage } from "@shared/peerMessage.ts"
import type { ThreadSearchHit } from "@shared/domain.ts"
import { copy } from "./copy"
import { type MentionNames, plainMentions } from "./mentions"

const stopLabels: Record<WorkerStop, string> = {
  finished: copy("bot_event_worker_finished"),
  waiting: copy("bot_event_worker_waiting"),
  limited: copy("bot_event_worker_limited"),
  failed: copy("bot_event_worker_failed"),
  interrupted: copy("bot_event_worker_interrupted"),
}

export const workerStopLabel = ({ stop, words }: Pick<WorkerEvent, "stop" | "words">) =>
  stop === null ? words : stopLabels[stop]

export const peerMessageLabel = ({ fromProject, question }: Pick<PeerMessage, "fromProject" | "question">) =>
  copy(question === null ? "bot_event_peer_message" : "bot_event_peer_answer", { project: fromProject })

export function messagePreview(messageId: string, text: string, names: MentionNames) {
  const event = parseCoordinatorEvent(messageId, text)
  if (event?.kind === "workers")
    return event.workers
      .map((worker) => `${names.threads[worker.threadId] || worker.title || copy("mobile_home_untitled")} · ${workerStopLabel(worker)}`)
      .join("\n")
  if (event?.kind === "peer") return `${peerMessageLabel(event.peer)}: ${plainMentions(event.peer.body, names)}`
  return plainMentions(text, names)
}

export const hitPreview = ({ messageId, snippet }: Pick<ThreadSearchHit, "messageId" | "snippet">, names: MentionNames) =>
  plainMentions(
    coordinatorSnippet(messageId, snippet) ??
      copy("bot_event_peer_message", { project: copy("bot_event_peer_unknown") }),
    names,
  )
