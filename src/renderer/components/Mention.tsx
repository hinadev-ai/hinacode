import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { type ReactElement, use } from "react"
import { MENTION, parseMention } from "../../shared/mentions.ts"
import { artifactsAtom } from "../lib/rpc.ts"
import { terminalLabel } from "../lib/terminalLabel.ts"
import { m } from "../paraglide/messages.js"
import { openArtifact } from "../stores/artifacts.ts"
import { useTerminals } from "../stores/terminals.ts"
import { useThreads } from "../stores/threads.ts"
import { leaveFloating } from "../stores/ui.ts"
import { Highlighted } from "./FindHighlight.tsx"
import { MentionThread } from "./MentionThread.ts"
import { ThreadPeekLink } from "./ThreadPeek.tsx"
import { ChatIcon, KeyIcon } from "@hinacode/icons"

const mentionClass = "text-syntax-token underline-offset-2 hover:underline"

function ThreadMention({ id, token }: { id: string; token: string }) {
  const thread = useThreads((state) => state.byId[id])
  if (thread === undefined) return <Highlighted text={token} />
  return (
    <ThreadPeekLink thread={thread} className={mentionClass}>
      <ChatIcon aria-hidden className="me-1 inline size-3.5 align-[-0.15em]" />
      <Highlighted text={thread.title} />
    </ThreadPeekLink>
  )
}

function TerminalMention({ id }: { id: string }) {
  const threadId = use(MentionThread)
  const sessions = useTerminals((state) => (threadId === null ? undefined : state.byThreadId[threadId]?.sessions))
  const index = sessions?.findIndex((session) => session.id === id) ?? -1
  const session = sessions?.[index]
  if (threadId === null || session === undefined)
    return <span className="text-muted-foreground">{m.terminal_mention_closed()}</span>
  const show = () => {
    leaveFloating(threadId)
    useTerminals.getState().show(threadId, id)
  }
  return (
    <button type="button" onClick={show} className={mentionClass}>
      <Highlighted text={`@${terminalLabel(session, index)}`} />
    </button>
  )
}

function ArtifactMention({ id, token }: { id: string; token: string }) {
  const threadId = use(MentionThread)
  const artifacts = useAtomValue(artifactsAtom)
  const artifact = AsyncResult.getOrElse(artifacts, () => []).find((each) => each.id === id)
  if (threadId === null || artifact === undefined) return <Highlighted text={token} />
  return (
    <button
      type="button"
      onClick={() => openArtifact(threadId, id, artifact.threadId ?? null)}
      className={mentionClass}
    >
      <Highlighted text={`@${artifact.title}`} />
    </button>
  )
}

function SecretMention({ name }: { name: string }) {
  return (
    <span className="inline-flex items-baseline gap-1 text-syntax-token">
      <KeyIcon aria-hidden className="size-3.5 shrink-0 self-center" />
      <Highlighted text={name} />
    </span>
  )
}

export function Mention({ token }: { token: string }) {
  const mention = parseMention(token)
  if (mention === null) return <Highlighted text={token} />
  if (mention.kind === "secret") return <SecretMention name={mention.id} />
  if (mention.kind === "thread") return <ThreadMention id={mention.id} token={token} />
  if (mention.kind === "artifact") return <ArtifactMention id={mention.id} token={token} />
  return <TerminalMention id={mention.id} />
}

export function WithMentions({ text }: { text: string }) {
  const nodes: Array<ReactElement> = []
  let end = 0
  for (const match of text.matchAll(MENTION)) {
    nodes.push(<Highlighted key={`text-${end}`} text={text.slice(end, match.index)} />)
    nodes.push(<Mention key={`mention-${match.index}`} token={match[0]} />)
    end = match.index + match[0].length
  }
  nodes.push(<Highlighted key={`text-${end}`} text={text.slice(end)} />)
  return nodes
}
