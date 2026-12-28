import { useState } from "react"
import { StyleSheet, Text } from "react-native"
import { type AccessBehavior, accessBehavior } from "@shared/access.ts"
import { trackAccessChange } from "@shared/accessChanges.ts"
import type { ModelInfo, ProviderId } from "@shared/agent.ts"
import { AccessMode, type Thread } from "@shared/domain.ts"
import type { IconName } from "@/components/icon"
import { OptionRow, Section } from "@/components/sheet"
import { serverName, useThreadServer } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { updateThread } from "@/stores/threads"

export const accessModes: Record<AccessMode, { icon: IconName }> = {
  supervised: { icon: "ShieldUser" },
  auto: { icon: "Shield" },
  full: { icon: "Unlock" },
}

const behaviorCopy: Record<AccessBehavior, { label: string; hint: string }> = {
  askEditsAndCommands: { label: copy("access_supervised"), hint: copy("access_hint_askEditsAndCommands") },
  askUnlessReadOnly: { label: copy("access_supervised"), hint: copy("access_hint_askUnlessReadOnly") },
  askProtectedWrites: { label: copy("access_supervised_muse"), hint: copy("access_hint_askProtectedWrites") },
  askEveryTool: { label: copy("access_supervised"), hint: copy("access_hint_askEveryTool") },
  autoApprovesSafeActions: { label: copy("access_auto"), hint: copy("access_hint_autoApprovesSafeActions") },
  acceptEdits: { label: copy("access_accept_edits"), hint: copy("access_hint_acceptEdits") },
  sandboxed: { label: copy("access_auto"), hint: copy("access_hint_sandboxed") },
  aiReview: { label: copy("access_auto_muse"), hint: copy("access_hint_aiReview") },
  bypass: { label: copy("access_full"), hint: copy("access_hint_bypass") },
  unrestricted: { label: copy("access_full_muse"), hint: copy("access_hint_unrestricted") },
}

export const accessLabel = (provider: ProviderId, mode: AccessMode, model?: ModelInfo) =>
  behaviorCopy[accessBehavior(provider, mode, model)].label

export function AccessModeSection({
  thread,
  model,
  onError,
}: {
  thread: Thread
  model: ModelInfo | undefined
  onError: (message: string) => void
}) {
  const theme = useTheme()
  const server = useThreadServer(thread.id)
  const [refusedBy, setRefusedBy] = useState<string | null>(null)
  const change = (accessMode: AccessMode) => {
    if (server !== undefined && server.status !== "connected") return setRefusedBy(serverName(server))
    setRefusedBy(null)
    void trackAccessChange(thread.id, accessMode, () => updateThread({ id: thread.id, accessMode }, onError))
  }
  return (
    <>
    <Section title={copy("mobile_composer_access")}>
      {AccessMode.literals.map((option) => {
        const { label, hint } = behaviorCopy[accessBehavior(thread.provider, option, model)]
        return (
          <OptionRow
            key={option}
            label={label}
            icon={accessModes[option].icon}
            hint={hint}
            color={option === "full" ? theme.danger : undefined}
            selected={option === thread.accessMode}
            onPress={() =>
              option !== thread.accessMode && change(option)
            }
          />
        )
      })}
    </Section>
      {refusedBy !== null && (
        <Text accessibilityRole="alert" style={[styles.refused, { color: theme.danger }]}>
          {copy("access_not_changed_offline", { name: refusedBy })}
        </Text>
      )}
    </>
  )
}

const styles = StyleSheet.create({
  refused: { fontSize: 13, lineHeight: 18, paddingHorizontal: 16 },
})
