import type { Project } from "@shared/domain.ts"
import { router } from "expo-router"
import { useHeaderHeight } from "expo-router/react-navigation"
import { useState } from "react"
import { KeyboardAvoidingView, ScrollView, StyleSheet, Text, View } from "react-native"
import { ServerSelect } from "@/components/server-select"
import { SettingsGroup, SwitchRow } from "@/components/settings-rows"
import { TextField } from "@/components/text-field"
import { Button, Notice } from "@/components/ui"
import { useRemovedWhenCovered } from "@/hooks/use-removed-when-covered"
import { useTheme } from "@/hooks/use-theme"
import { call, useConnection } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { errorText } from "@/lib/error-text"
import { createThread } from "@/lib/start-thread"
import { useThreads } from "@/stores/threads"

const NAME_LIMIT = 64

export default function CreateProjectScreen() {
  const theme = useTheme()
  useRemovedWhenCovered()
  // FIXME: KeyboardAvoidingView measures itself against its parent, which starts below the stack header.
  const headerHeight = useHeaderHeight()
  const servers = useConnection((state) => state.servers)
  const [chosen, setChosen] = useState<string | null>(null)
  const server =
    servers.find((entry) => entry.id === chosen) ?? servers.find((entry) => entry.status === "connected") ?? servers[0]
  const projects = useThreads((state) => state.projects)
  const folders = projects.filter(({ kind, environmentId }) => kind === "folder" && environmentId === server?.id)
  const [name, setName] = useState("")
  const [purpose, setPurpose] = useState("")
  const [folderIds, setFolderIds] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<Project | null>(null)
  const locked = busy || created !== null
  const ready = name.trim() !== "" && server?.status === "connected"

  const submit = async () => {
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    const pending =
      created ??
      call(
        "projects.createBot",
        { name: name.trim(), purpose: purpose.trim(), folderIds },
        { server: server.id },
      )
    try {
      const project = await pending
      setCreated(project)
      useThreads.getState().addProject(project)
      const conversation = await createThread(project)
      router.replace({ pathname: "/thread/[id]", params: { id: conversation.id } })
    } catch (cause) {
      setError(errorText(cause))
    }
    setBusy(false)
  }

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: theme.background }]}
      behavior="padding"
      keyboardVerticalOffset={headerHeight}
    >
      <ScrollView contentContainerStyle={styles.form} keyboardShouldPersistTaps="handled">
        <Text style={[styles.intro, { color: theme.textMuted }]}>{copy("bot_dialog_description")}</Text>
        {servers.length > 1 && server !== undefined && (
          <View style={styles.field}>
            <Text style={[styles.label, { color: theme.text }]}>{copy("mobile_project_server")}</Text>
            <ServerSelect
              testID="create-project-server"
              label={copy("mobile_project_server")}
              servers={servers}
              onlyConnected
              value={server}
              onChange={(id) => {
                setChosen(id)
                setFolderIds([])
                setError(null)
                setCreated(null)
              }}
            />
          </View>
        )}
        <TextField
          id="create-project-name"
          label={copy("bot_name_label")}
          value={name}
          onChangeText={setName}
          placeholder={copy("bot_name_placeholder")}
          maxLength={NAME_LIMIT}
          autoFocus
          editable={!locked}
          returnKeyType="next"
        />
        <TextField
          id="create-project-purpose"
          label={copy("bot_purpose_label")}
          optional
          value={purpose}
          onChangeText={setPurpose}
          placeholder={copy("bot_purpose_placeholder")}
          multiline
          editable={!locked}
        />
        {folders.length > 0 && (
          <SettingsGroup title={copy("bot_folders_label")}>
            {folders.map((folder) => (
              <SwitchRow
                key={folder.id}
                icon="Folder"
                label={folder.name}
                value={folderIds.includes(folder.id)}
                disabled={locked}
                onChange={(on) =>
                  setFolderIds(on ? [...folderIds, folder.id] : folderIds.filter((id) => id !== folder.id))
                }
              />
            ))}
          </SettingsGroup>
        )}
        {error !== null && <Notice text={error} tone="danger" />}
        <Button
          testID="create-project-submit"
          label={copy("bot_submit")}
          variant="primary"
          busy={busy}
          disabled={!ready}
          onPress={() => void submit()}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  form: { gap: 16, padding: 20 },
  intro: { fontSize: 15, lineHeight: 21 },
  field: { gap: 8 },
  label: { fontSize: 14, fontWeight: "600" },
})
