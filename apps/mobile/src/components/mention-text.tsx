import type { Artifact } from "@shared/artifact.ts"
import type { Mention } from "@shared/mentions.ts"
import { AsyncResult } from "effect/reactivity"
import { Text } from "react-native"
import { useMentionNames } from "@/hooks/use-mention-names"
import { useTheme } from "@/hooks/use-theme"
import { openArtifact } from "@/lib/artifact-kinds"
import { artifactsAtom } from "@/lib/artifacts"
import { mentionParts } from "@/lib/mentions"
import { openThread } from "@/lib/navigation"
import { registry } from "@/lib/remote"

export function openMention({ kind, id }: Mention, threadId: string) {
  if (kind === "thread") return openThread(id)
  if (kind !== "artifact") return
  const known = AsyncResult.getOrElse(registry.get(artifactsAtom(undefined)), (): readonly Artifact[] => [])
  const artifact = known.find((each) => each.id === id)
  if (artifact !== undefined)
    openArtifact(artifact.threadId ?? threadId, { id, kind: artifact.kind ?? "page", title: artifact.title })
}

export function MentionText({ text, threadId }: { text: string; threadId: string }) {
  const theme = useTheme()
  return mentionParts(text, useMentionNames(text)).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <Text
        key={index}
        accessibilityRole={part.opens ? "link" : undefined}
        onPress={part.opens ? () => openMention(part, threadId) : undefined}
        style={{ color: part.opens ? theme.link : theme.textMuted }}
      >
        {part.label}
      </Text>
    ),
  )
}
