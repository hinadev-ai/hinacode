import { type ReactNode, use } from "react"
import { publishedArtifact } from "../../shared/agent.ts"
import { type Message, type MessagePart, publishesArtifact } from "../../shared/domain.ts"
import { shownVersions } from "../../shared/publishedVersions.ts"
import { ownParts } from "../lib/assistantPresentation.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { InFloatingPanel } from "../lib/paneThread.ts"
import { useProjectPanels } from "../stores/projectPanels.ts"
import { openArtifact } from "../stores/artifacts.ts"
import { ArtifactCard } from "./ArtifactCard.tsx"
import { FindPartContext } from "./FindHighlight.tsx"
import { PartMessage } from "./MessagePart.tsx"
import { isTooLargeShare, SharedFileCard, sharedFileOf, TooLargeFileCard } from "./SharedFileCard.tsx"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

export const isDelivered = (part: MessagePart) =>
  sharedFileOf(part) !== null || (part.type === "tool_call" && publishesArtifact(part))

function DeliveredArtifact({ call, result }: { call: ToolCall; result: string | null }) {
  const { threadId } = use(PartMessage)
  const id = result === null ? null : (publishedArtifact(result)?.id ?? null)
  const floats = useProjectPanels((state) => id !== null && state.floating?.artifactId === id)
  const current = use(InFloatingPanel) && floats
  return (
    <ArtifactCard
      call={call}
      result={result}
      current={current}
      environment={useThreadEnvironment(threadId)}
      onOpen={(id) => openArtifact(threadId, id)}
    />
  )
}

function cardOf(message: Message, part: MessagePart, versions: ReturnType<typeof shownVersions>): ReactNode {
  if (part.type !== "tool_call") return null
  if (publishesArtifact(part)) {
    const result = versions.get(part)
    return result === undefined ? null : <DeliveredArtifact call={part} result={result} />
  }
  if (isTooLargeShare(part)) return <TooLargeFileCard call={part} />
  const file = sharedFileOf(part)
  return file === null ? null : <SharedFileCard message={message} call={part} file={file} />
}

export function DeliveredCards({ message }: { message: Message }) {
  const own = ownParts(message)
  const versions = shownVersions(own.map(({ part }) => part))
  const cards = own.flatMap(({ part, index }) => {
    const card = cardOf(message, part, versions)
    return card === null ? [] : [{ card, index }]
  })
  if (cards.length === 0) return null
  return (
    <PartMessage value={message}>
      <div data-slot="delivered-cards" className="my-2 flex flex-wrap gap-2">
        {cards.map(({ card, index }) => (
          <FindPartContext key={index} value={index}>
            {card}
          </FindPartContext>
        ))}
      </div>
    </PartMessage>
  )
}
