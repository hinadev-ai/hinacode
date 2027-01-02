import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { ArchiveIcon, TrashIcon, UnarchiveIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { useId, useRef, useState } from "react"
import { toast } from "sonner"
import {
  holdsPatch,
  isProjectArchived,
  isThreadBusy,
  type Project,
  type ProjectAccountsPatch,
  type ProjectThreadModel,
  type Thread,
} from "../../../shared/domain.ts"
import type { ProjectIconId } from "../../../shared/projectIcons.ts"
import { environmentOf, useCloud } from "../../lib/environments.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise, projectsAtom, updateProjectAtom } from "../../lib/rpc.ts"
import { useArchiveProject } from "../../lib/useArchiveProject.ts"
import { useProjectBusy } from "../../lib/useProjectBusy.ts"
import { m } from "../../paraglide/messages.js"
import { selectProjectChat, useThreads } from "../../stores/threads.ts"
import { returnFocus, useUi } from "../../stores/ui.ts"
import { DeleteProjectDialog } from "../DeleteProjectDialog.tsx"
import { ProjectAccountsField } from "../ProjectAccountsField.tsx"
import { Button } from "../ui/button.tsx"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog.tsx"
import { Field, FieldContent, FieldDescription, FieldLabel, FieldTitle } from "../ui/field.tsx"
import { Switch } from "../ui/switch.tsx"
import { ProjectIconPicker } from "./ProjectIconPicker.tsx"
import { ProjectModelField } from "./ProjectModelField.tsx"

export async function openProjectSettings(project: Project) {
  try {
    useThreads.getState().upsert(await callPromise("threads.draft", { projectId: project.id }))
    useUi.getState().setProjectSettingsId(project.id)
  } catch (cause) {
    toast.error(m.bot_settings_failed({ message: errorMessage(cause) }))
  }
}

const close = () => useUi.getState().setProjectSettingsId(null)

export function ProjectSettingsDialog() {
  const projectId = useUi((state) => state.projectSettingsId)
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), (): ReadonlyArray<Project> => [])
  const project = projects.find((candidate) => candidate.id === projectId)
  const [deleting, setDeleting] = useState<Project | null>(null)
  const mainRef = useRef<HTMLElement | null>(null)

  return (
    <>
      <Dialog open={project !== undefined} onOpenChange={(open) => (open ? undefined : close())}>
        <DialogContent className="max-w-lg" finalFocus={returnFocus}>
          {project && (
            <>
              <div className="flex items-center gap-3 pe-8">
                <SettingsIconPicker key={project.id} project={project} />
                <DialogHeader className="min-w-0 flex-1">
                  <DialogTitle>{m.bot_settings_title()}</DialogTitle>
                  <DialogDescription dir="auto" className="truncate">
                    {project.name}
                  </DialogDescription>
                </DialogHeader>
              </div>
              <ProjectSettings
                key={project.id}
                project={project}
                onDelete={() => {
                  close()
                  setDeleting(project)
                }}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
      {deleting && (
        <DeleteProjectDialog
          project={deleting}
          open
          onOpenChange={(open) => {
            if (!open) setDeleting(null)
          }}
          focusAfterDelete={mainRef}
        />
      )}
    </>
  )
}

function SettingsIconPicker({ project }: { project: Project }) {
  const cloud = useCloud(environmentOf(project))
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const save = async (icon: ProjectIconId | null) => {
    try {
      const saved = await updateProject({ id: project.id, icon })
      if (cloud && (saved.icon ?? null) !== icon) toast.error(m.environment_update_cloud({ name: cloud.name }))
    } catch (cause) {
      toast.error(m.bot_settings_failed({ message: errorMessage(cause) }))
    }
  }
  return <ProjectIconPicker icon={project.icon} onChange={(icon) => void save(icon)} className="size-10 shrink-0" />
}

function ProjectSettings({ project, onDelete }: { project: Project; onDelete: () => void }) {
  const environment = environmentOf(project)
  const chat = useThreads(selectProjectChat(project.id))
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const { archive, restore } = useArchiveProject()
  const busy = useProjectBusy(project.id)
  const archived = isProjectArchived(project)
  const cloud = useCloud(environment)
  const peerMessagesId = useId()

  const saveCoordinator = async (thread: Thread, next: ProjectThreadModel) => {
    const { provider, model, effort } = next
    try {
      useThreads.getState().upsert(
        await callPromise("threads.update", {
          id: thread.id,
          ...(provider === thread.provider ? {} : { provider }),
          model,
          effort,
        }),
      )
    } catch (cause) {
      toast.error(m.bot_settings_failed({ message: errorMessage(cause) }))
    }
  }

  const saveThreads = async (threadModel: ProjectThreadModel | null) => {
    try {
      await updateProject({ id: project.id, threadModel })
    } catch (cause) {
      toast.error(m.bot_settings_failed({ message: errorMessage(cause) }))
    }
  }

  const saveAccounts = async (defaultAccount: ProjectAccountsPatch) => {
    try {
      const saved = await updateProject({ id: project.id, defaultAccount })
      if (cloud && !holdsPatch(saved.defaultAccount ?? {}, defaultAccount))
        toast.error(m.environment_update_cloud({ name: cloud.name }))
    } catch (cause) {
      toast.error(m.bot_settings_failed({ message: errorMessage(cause) }))
    }
  }

  const savePeerMessages = async (peerMessages: boolean) => {
    try {
      const saved = await updateProject({ id: project.id, peerMessages })
      if (cloud && (saved.peerMessages ?? false) !== peerMessages)
        toast.error(m.environment_update_cloud({ name: cloud.name }))
    } catch (cause) {
      toast.error(m.bot_settings_failed({ message: errorMessage(cause) }))
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <section aria-label={m.bot_settings_models()} className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{m.bot_settings_models()}</h3>
        {chat && (
          <ProjectModelField
            label={m.bot_settings_coordinator()}
            environment={environment}
            value={{ provider: chat.provider, model: chat.model, effort: chat.effort }}
            ownAgentOnly={isThreadBusy(chat.status)}
            onChange={(next) => next !== null && void saveCoordinator(chat, next)}
          />
        )}
        <ProjectModelField
          label={m.bot_settings_threads()}
          environment={environment}
          value={project.threadModel ?? null}
          inheritLabel={m.bot_settings_same_as_coordinator()}
          onChange={(next) => void saveThreads(next)}
        />
      </section>
      <ProjectAccountsField
        environment={environment}
        value={project.defaultAccount ?? {}}
        onChange={(patch) => void saveAccounts(patch)}
      />
      <Field orientation="horizontal" className="border-t border-border pt-5">
        <FieldContent>
          <FieldLabel htmlFor={peerMessagesId}>{m.bot_settings_peer_messages()}</FieldLabel>
          <FieldDescription>{m.bot_settings_peer_messages_hint()}</FieldDescription>
        </FieldContent>
        <Switch
          id={peerMessagesId}
          checked={project.peerMessages ?? false}
          onCheckedChange={(checked) => void savePeerMessages(checked)}
        />
      </Field>
      <Field orientation="horizontal" className="border-t border-border pt-5">
        <FieldContent>
          <FieldTitle>{archived ? m.bot_restore() : m.bot_archive()}</FieldTitle>
          <FieldDescription>{m.bot_archive_hint()}</FieldDescription>
        </FieldContent>
        <Button
          variant="outline"
          size="sm"
          action={async () => {
            if (archived) return restore(project)
            close()
            await archive(project)
          }}
        >
          {archived ? <UnarchiveIcon aria-hidden /> : <ArchiveIcon aria-hidden />}
          {archived ? m.bot_restore_confirm() : m.sidebar_thread_archive()}
        </Button>
      </Field>
      <section aria-label={m.bot_settings_danger()} className="flex flex-col gap-3">
        <h3 className="text-sm font-medium">{m.bot_settings_danger()}</h3>
        <Field orientation="horizontal">
          <FieldContent>
            <FieldTitle>{m.bot_delete()}</FieldTitle>
            <FieldDescription>{m.bot_delete_hint()}</FieldDescription>
          </FieldContent>
          <Button variant="destructive" size="sm" disabled={busy} onClick={onDelete}>
            <TrashIcon aria-hidden />
            {m.project_delete_confirm()}
          </Button>
        </Field>
      </section>
    </div>
  )
}
