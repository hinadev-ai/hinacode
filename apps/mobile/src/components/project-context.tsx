import type { Project, Thread } from "@shared/domain.ts"
import { router } from "expo-router"
import { StyleSheet, View } from "react-native"
import { ArtifactList } from "@/components/artifact-list"
import { SettingsGroup, SettingsHeading, SettingsRow } from "@/components/settings-rows"
import { useActiveSignal, useThreadsActive } from "@/hooks/use-active"
import { copy } from "@/lib/copy"
import { projectNotes } from "@/lib/project-notes"
import { projectPlaces } from "@/lib/project-threads"
import type { ThreadTab } from "@/lib/thread-tabs"
import { listedThreads } from "@/stores/threads"

export function ProjectContext({
  project,
  conversation,
  onSelect,
}: {
  project: Project
  conversation: Thread
  onSelect: (tab: ThreadTab) => void
}) {
  const signal = useActiveSignal()
  const projects = useThreadsActive((state) => state.projects, signal)
  const byId = useThreadsActive((state) => state.byId, signal)
  const places = projectPlaces(projects, listedThreads(byId))
  const members = new Set([...places].flatMap(([id, { id: projectId }]) => (projectId === project.id ? [id] : [])))
  const folders = projects.filter(({ id }) => project.folderIds.includes(id))

  return (
    <ArtifactList threadId={conversation.id} among={members}>
      <View style={styles.groups}>
        <SettingsGroup>
          {projectNotes.map(({ file, title, icon }) => (
            <SettingsRow
              key={file}
              icon={icon}
              label={title}
              onPress={() => router.push({ pathname: "/thread/[id]/note", params: { id: conversation.id, file } })}
            />
          ))}
          <SettingsRow icon="Folder" label={copy("mobile_thread_tab_files")} onPress={() => onSelect("files")} />
          <SettingsRow
            icon="RiGitPullRequestLine"
            label={copy("mobile_thread_tab_prs")}
            onPress={() => onSelect("prs")}
          />
        </SettingsGroup>
        <SettingsGroup
          title={copy("bot_folders_label")}
          footnote={folders.length === 0 ? copy("mobile_project_no_folders") : undefined}
        >
          {folders.map(({ id, name }) => (
            <SettingsRow key={id} icon="FolderOpen" label={name} />
          ))}
        </SettingsGroup>
        <SettingsHeading title={copy("mobile_thread_tab_artifacts")} />
      </View>
    </ArtifactList>
  )
}

const styles = StyleSheet.create({ groups: { gap: 20, paddingBottom: 4 } })
