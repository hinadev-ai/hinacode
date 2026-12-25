import type { Artifact } from "@shared/artifact.ts"
import type { Mention } from "@shared/mentions.ts"
import { AsyncResult } from "effect/reactivity"
import { Text } from "react-native"
import { useMentionNames } from "@/hooks/use-mention-names"
import { useTheme } from "@/hooks/use-theme"
import { openArtifact } from "@/lib/artifact-kinds"
import { artifactsAtom, threadShowing } from "@/lib/artifacts"
import { mentionParts } from "@/lib/mentions"
import { openThread } from "@/lib/navigation"
import { registry } from "@/lib/remote"
import { useThreads } from "@/stores/threads"

export function openMention({ kind, id }: Mention, threadId: string) {
  if (kind === "thread") return openThread(id)
  if (kind !== "artifact") return
  const known = AsyncResult.getOrElse(registry.get(artifactsAtom(undefined)), (): readonly Artifact[] => [])
  const artifact = known.find((each) => each.id === id)
  const shownIn = artifact === undefined ? undefined : threadShowing(useThreads.getState(), artifact, threadId)
  if (artifact !== undefined && shownIn !== undefined)
    openArtifact(shownIn, { id, kind: artifact.kind ?? "page", title: artifact.title })
}

export function MentionText({
  text,
  threadId,
  onLongPress,
}: {
  text: string
  threadId: string
  onLongPress?: () => void
}) {
  const theme = useTheme()
  return mentionParts(text, useMentionNames(text, threadId)).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      <Text
        key={index}
        accessibilityRole={part.opens ? "link" : undefined}
        onPress={
          part.opens
            ? (event) => {
                event.stopPropagation()
                openMention(part, threadId)
              }
            : undefined
        }
        onLongPress={onLongPress}
        style={{ color: part.opens ? theme.link : theme.textMuted }}
      >
        {part.label}
      </Text>
    ),
  )
}
