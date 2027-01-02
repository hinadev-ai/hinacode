import type { Project, Thread } from "@shared/domain.ts"
import { router } from "expo-router"
import { StyleSheet, View } from "react-native"
import { ArtifactList } from "@/components/artifact-list"
import { Footnote, SettingsGroup, SettingsHeading, SettingsRow } from "@/components/settings-rows"
import { useActiveSignal, useThreadsActive } from "@/hooks/use-active"
import { copy } from "@/lib/copy"
import { projectNotes } from "@/lib/project-notes"
import { projectPlaces } from "@/lib/project-threads"
import { listedThreads } from "@/stores/threads"

export function ProjectContext({ project, conversation }: { project: Project; conversation: Thread }) {
  const signal = useActiveSignal()
  const projects = useThreadsActive((state) => state.projects, signal)
  const byId = useThreadsActive((state) => state.byId, signal)
  const places = projectPlaces(projects, listedThreads(byId))
  const workers = [...places].flatMap(([id, { id: projectId }]) => (projectId === project.id ? [id] : []))
  const folders = projects.filter(({ id }) => project.folderIds.includes(id))
  const openPanel = (show: "files" | "prs") =>
    router.push({ pathname: "/thread/[id]/panel", params: { id: conversation.id, show } })

  return (
    <ArtifactList threadId={conversation.id} among={new Set([conversation.id, ...workers])}>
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
          <SettingsRow icon="Folder" label={copy("mobile_thread_tab_files")} onPress={() => openPanel("files")} />
          <SettingsRow
            icon="RiGitPullRequestLine"
            label={copy("mobile_thread_tab_prs")}
            onPress={() => openPanel("prs")}
          />
        </SettingsGroup>
        {folders.length === 0 ? (
          <View style={styles.empty}>
            <SettingsHeading title={copy("bot_folders_label")} />
            <Footnote text={copy("mobile_project_no_folders")} />
          </View>
        ) : (
          <SettingsGroup title={copy("bot_folders_label")}>
            {folders.map(({ id, name }) => (
              <SettingsRow key={id} icon="FolderOpen" label={name} />
            ))}
          </SettingsGroup>
        )}
        <SettingsHeading title={copy("mobile_thread_tab_artifacts")} />
      </View>
    </ArtifactList>
  )
}

const styles = StyleSheet.create({ groups: { gap: 20, paddingBottom: 4 }, empty: { gap: 8 } })
