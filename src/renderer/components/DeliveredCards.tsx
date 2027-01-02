import { type ReactNode, use } from "react"
import { outputText, publishedArtifactId } from "../../shared/agent.ts"
import { type Message, type MessagePart, publishesArtifact } from "../../shared/domain.ts"
import { type IndexedMessagePart, ownParts } from "../lib/assistantPresentation.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { openArtifact } from "../stores/artifacts.ts"
import { ArtifactCard } from "./ArtifactCard.tsx"
import { FindPartContext } from "./FindHighlight.tsx"
import { PartMessage } from "./MessagePart.tsx"
import { isTooLargeShare, SharedFileCard, sharedFileOf, TooLargeFileCard } from "./SharedFileCard.tsx"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

export const isDelivered = (part: MessagePart) =>
  sharedFileOf(part) !== null || (part.type === "tool_call" && publishesArtifact(part))

const resultOf = (call: ToolCall) => (call.output === undefined ? null : outputText(call.output))

const artifactIdOf = (part: MessagePart) => {
  if (part.type !== "tool_call" || !publishesArtifact(part)) return null
  const result = resultOf(part)
  return result === null ? null : publishedArtifactId(result)
}

const withoutReplacedVersions = (parts: ReadonlyArray<IndexedMessagePart>) => {
  const latest = new Map(parts.map((item) => [artifactIdOf(item.part), item.index]))
  return parts.filter(({ part, index }) => {
    const id = artifactIdOf(part)
    return id === null || latest.get(id) === index
  })
}

function DeliveredArtifact({ call }: { call: ToolCall }) {
  const { threadId } = use(PartMessage)
  return (
    <ArtifactCard
      call={call}
      result={resultOf(call)}
      environment={useThreadEnvironment(threadId)}
      onOpen={(id) => openArtifact(threadId, id)}
    />
  )
}

function cardOf(message: Message, part: MessagePart): ReactNode {
  if (part.type !== "tool_call") return null
  if (publishesArtifact(part)) return <DeliveredArtifact call={part} />
  if (isTooLargeShare(part)) return <TooLargeFileCard call={part} />
  const file = sharedFileOf(part)
  return file === null ? null : <SharedFileCard message={message} call={part} file={file} />
}

export function DeliveredCards({ message }: { message: Message }) {
  const cards = withoutReplacedVersions(ownParts(message)).flatMap(({ part, index }) => {
    const card = cardOf(message, part)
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
