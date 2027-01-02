import { useAtomSet, useAtomValue } from "@effect/atom-react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CloseIcon,
  CloudIcon,
  FolderIcon,
  LinkIcon,
  MoreIcon,
  PinIcon,
  PlusIcon,
  UnpinIcon,
} from "@hinacode/icons"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { type DragEvent, type ReactNode, useRef, useState } from "react"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import { type Artifact, artifactKindOf } from "../../../shared/artifact.ts"
import type { Project, Thread } from "../../../shared/domain.ts"
import { useArtifactPreview } from "../../lib/artifactPreview.ts"
import { splitDropped } from "../../lib/droppedFiles.ts"
import { environmentName, environmentOf, statusLabel, useClouds } from "../../lib/environments.ts"
import { errorMessage, toastError } from "../../lib/errorMessage.ts"
import { useProjectArtifacts } from "../../lib/projectThreads.ts"
import { artifactsAtom, callPromise, updateProjectAtom } from "../../lib/rpc.ts"
import { getLocale } from "../../paraglide/runtime.js"
import { m } from "../../paraglide/messages.js"
import { openArtifact } from "../../stores/artifacts.ts"
import { nameOf, parentOf } from "../../stores/explorer.ts"
import { type Pin, pinId, selectPins, useProjectPins } from "../../stores/projectPins.ts"
import { selectThread, useThreads } from "../../stores/threads.ts"
import { kindLabels } from "../ArtifactCard.tsx"
import { ArtifactPreviewThumb } from "../ArtifactPreviewThumb.tsx"
import { fileIcon } from "../fileIcon.ts"
import { OpenWithSubmenu } from "../OpenWith.tsx"
import { ActivityTime } from "../SidebarThreadList.tsx"
import { Button } from "../ui/button.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { artifactKey } from "./ArtifactsView.tsx"
import { Section } from "./Section.tsx"
import { openFileTab } from "./surfaces.ts"

const SHOWN = 30
const noArtifacts: ReadonlyArray<Artifact> = []

interface ProjectFilesProps {
  readonly bot: Project
  readonly host: Thread
  readonly folders: ReadonlyArray<Project>
}

export function ProjectFiles({ bot, host, folders }: ProjectFilesProps) {
  const artifacts = useProjectArtifacts(host)
  const linked = folders.filter(({ id }) => bot.folderIds.includes(id))
  return (
    <>
      <PinnedItems bot={bot} host={host} folders={linked} />
      <FileList bot={bot} host={host} folders={folders} linked={linked} artifacts={artifacts} />
    </>
  )
}

const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files")

const fileInRoot = (path: string, roots: ReadonlyArray<string>) => {
  const root = roots
    .filter((each) => path.startsWith(`${each}/`) || path.startsWith(`${each}\\`))
    .toSorted((a, b) => b.length - a.length)[0]
  return root === undefined ? null : { root, path: path.slice(root.length + 1).replaceAll("\\", "/") }
}

function PinnedItems({ bot, host, folders }: ProjectFilesProps) {
  const pins = useProjectPins(useShallow(selectPins(bot.id)))
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const chooseRef = useRef<HTMLButtonElement>(null)
  const clouds = useClouds()
  const loaded = useAtomValue(artifactsAtom)
  const artifacts = AsyncResult.getOrElse(loaded, () => noArtifacts)
  const byKey = new Map(artifacts.map((artifact) => [artifactKey(artifact), artifact]))
  const roots = [bot, ...folders].filter((each) => environmentOf(each) === null).map(({ rootPath }) => rootPath)

  const pinFiles = (files: ReadonlyArray<File>, refused = 0) => {
    const paths = files.map((file) => window.hinacode.pathForFile(file)).filter((path) => path !== "")
    useProjectPins.getState().pin(
      bot.id,
      paths.map((path) => ({ kind: "file", path })),
    )
    if (paths.length < files.length + refused) toast.error(m.project_pinned_refused())
  }

  const openFile = (path: string) => {
    const file = fileInRoot(path, roots)
    if (file !== null) return openFileTab(host.id, { ...file, mode: "kept" })
    callPromise("shell.reveal", { path }).catch(toastError)
  }

  const row = (pin: Pin) => {
    const remove = (name: string) => (
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={m.project_pinned_remove({ name })}
        title={m.project_pinned_remove({ name })}
        onClick={() => {
          useProjectPins.getState().unpin(bot.id, pin)
          chooseRef.current?.focus()
        }}
      >
        <UnpinIcon aria-hidden />
      </Button>
    )
    if (pin.kind === "file") {
      const name = nameOf(pin.path.replaceAll("\\", "/"))
      const Icon = fileIcon(name)
      return (
        <PinnedRow
          key={pinId(pin)}
          icon={<Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
          name={name}
          title={pin.path}
          detail={parentOf(pin.path.replaceAll("\\", "/"))}
          onOpen={() => openFile(pin.path)}
          remove={remove(name)}
        />
      )
    }
    const artifact = byKey.get(pin.key)
    if (artifact === undefined) {
      if (!AsyncResult.isSuccess(loaded)) return null
      const name = m.project_pinned_gone()
      const cloud = clouds.find(({ id, status }) => status !== "connected" && pin.key.startsWith(`${id}:`))
      return (
        <PinnedRow
          key={pinId(pin)}
          icon={null}
          name={name}
          title={name}
          {...(cloud && { detail: `${cloud.name} · ${statusLabel[cloud.status]()}` })}
          remove={remove(name)}
        />
      )
    }
    return (
      <PinnedRow
        key={pinId(pin)}
        icon={<ArtifactThumb hostId={host.id} artifact={artifact} />}
        name={artifact.title}
        title={artifact.title}
        detail={kindLabels[artifactKindOf(artifact)]()}
        onOpen={() => openArtifact(host.id, artifact.id, artifact.threadId ?? null)}
        remove={remove(artifact.title)}
      />
    )
  }

  return (
    <Section title={m.project_pinned_title()}>
      <p className="text-xs text-muted-foreground">{m.project_pinned_note()}</p>
      <div
        data-pin-drop
        onDragOver={(event) => {
          if (!carriesFiles(event)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = "copy"
          setDragging(true)
        }}
        onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            setDragging(false)
        }}
        onDrop={(event) => {
          if (!carriesFiles(event)) return
          event.preventDefault()
          setDragging(false)
          const dropped = splitDropped(event.dataTransfer)
          pinFiles(dropped.files, dropped.folders.length)
        }}
        className={cn(
          "flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-lg border border-dashed px-3 py-3 text-center text-xs text-muted-foreground",
          dragging ? "border-working bg-muted" : "border-input",
        )}
      >
        <PinIcon aria-hidden className="size-3.5 shrink-0" />
        <span>{m.project_pinned_drop()}</span>
        <Button ref={chooseRef} variant="ghost" size="xs" onClick={() => inputRef.current?.click()}>
          {m.project_pinned_choose()}
        </Button>
        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            pinFiles([...(event.target.files ?? [])])
            event.target.value = ""
          }}
        />
      </div>
      {pins.length > 0 && <ul className="flex flex-col gap-0.5">{pins.map(row)}</ul>}
    </Section>
  )
}

const nameButton =
  "min-w-0 truncate rounded-sm text-start text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"

function PinnedRow({
  icon,
  name,
  title,
  detail,
  onOpen,
  remove,
}: {
  icon: ReactNode
  name: string
  title: string
  detail?: string
  onOpen?: () => void
  remove: ReactNode
}) {
  return (
    <li className="flex min-w-0 items-center gap-2 py-1">
      <span className="flex w-12.5 shrink-0 justify-center">{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col items-start">
        {onOpen === undefined ? (
          <span className="text-sm text-muted-foreground">{name}</span>
        ) : (
          <button type="button" dir="auto" title={title} onClick={onOpen} className={cn(nameButton, "max-w-full")}>
            {name}
          </button>
        )}
        {detail !== undefined && (
          <span dir="auto" className="max-w-full truncate text-xs text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
      {remove}
    </li>
  )
}

function ArtifactThumb({ hostId, artifact }: { hostId: string; artifact: Artifact }) {
  const preview = useArtifactPreview(hostId, artifact)
  return (
    <span className="flex [zoom:0.5]">
      <ArtifactPreviewThumb
        kind={artifactKindOf(artifact)}
        variant="compact"
        preview={AsyncResult.getOrElse(preview, () => null)}
        loading={AsyncResult.isInitial(preview)}
      />
    </span>
  )
}

type Entry =
  | { readonly kind: "folder"; readonly name: string; readonly editedAt: string; readonly folder: Project }
  | { readonly kind: "artifact"; readonly name: string; readonly editedAt: string; readonly artifact: Artifact }

type Column = "name" | "edited"

const compare: Record<Column, (a: Entry, b: Entry) => number> = {
  name: (a, b) => a.name.localeCompare(b.name, getLocale(), { numeric: true }),
  edited: (a, b) => a.editedAt.localeCompare(b.editedAt),
}

const entryKey = (entry: Entry) =>
  entry.kind === "folder" ? `folder:${entry.folder.id}` : `artifact:${artifactKey(entry.artifact)}`

const selectLastActivityIn = (folders: ReadonlyArray<Project>) => (state: { byId: Readonly<Record<string, Thread>> }) =>
  folders.map(
    (folder) =>
      Object.values(state.byId)
        .filter((thread) => thread.projectId === folder.id)
        .reduce<string | null>(
          (latest, { updatedAt }) => (latest === null || updatedAt > latest ? updatedAt : latest),
          null,
        ) ?? folder.updatedAt,
  )

function FileList({
  bot,
  host,
  folders,
  linked,
  artifacts,
}: ProjectFilesProps & { readonly linked: ReadonlyArray<Project>; readonly artifacts: ReadonlyArray<Artifact> }) {
  const updateProject = useAtomSet(updateProjectAtom, { mode: "promise" })
  const edited = useThreads(useShallow(selectLastActivityIn(linked)))
  const [sort, setSort] = useState<{ readonly by: Column; readonly descending: boolean }>({
    by: "edited",
    descending: true,
  })
  const [all, setAll] = useState(false)

  const link = async (folderIds: ReadonlyArray<string>) => {
    try {
      await updateProject({ id: bot.id, folderIds, seenFolderIds: bot.folderIds })
    } catch (cause) {
      toast.error(m.bot_folders_failed({ message: errorMessage(cause) }))
    }
  }

  const entries: ReadonlyArray<Entry> = [
    ...linked.map((folder, index): Entry => ({
      kind: "folder",
      name: folder.name,
      editedAt: edited[index] ?? folder.updatedAt,
      folder,
    })),
    ...artifacts.map((artifact): Entry => ({
      kind: "artifact",
      name: artifact.title,
      editedAt: artifact.updatedAt,
      artifact,
    })),
  ]
  const sorted = entries.toSorted((a, b) => (sort.descending ? -1 : 1) * compare[sort.by](a, b))
  const shown = all ? sorted : sorted.slice(0, SHOWN)
  const sortBy = (by: Column) =>
    setSort((current) => ({ by, descending: current.by === by ? !current.descending : by === "edited" }))
  const column = (by: Column, label: string, className: string) => (
    <th
      scope="col"
      aria-sort={sort.by === by ? (sort.descending ? "descending" : "ascending") : "none"}
      className={cn("pb-1 text-start font-normal", className)}
    >
      <button
        type="button"
        onClick={() => sortBy(by)}
        className="inline-flex max-w-full items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate">{label}</span>
        {sort.by === by &&
          (sort.descending ? (
            <ArrowDownIcon aria-hidden className="size-3 shrink-0" />
          ) : (
            <ArrowUpIcon aria-hidden className="size-3 shrink-0" />
          ))}
      </button>
    </th>
  )

  return (
    <Section
      title={m.project_files_title()}
      action={<AddFolder folders={folders.filter(({ id }) => !bot.folderIds.includes(id))} bot={bot} link={link} />}
    >
      {linked.length === 0 && <p className="text-sm text-muted-foreground">{m.bot_folders_empty()}</p>}
      {entries.length > 0 && (
        <table className="w-full table-fixed border-collapse">
          <thead>
            <tr className="border-b border-border">
              {column("name", m.project_files_name(), "")}
              {column("edited", m.project_files_edited(), "w-24")}
              <th scope="col" className="w-8">
                <span className="sr-only">{m.project_files_actions()}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((entry) =>
              entry.kind === "folder" ? (
                <FolderRow
                  key={entryKey(entry)}
                  folder={entry.folder}
                  editedAt={entry.editedAt}
                  onRemove={() => void link(bot.folderIds.filter((id) => id !== entry.folder.id))}
                />
              ) : (
                <ArtifactRow key={entryKey(entry)} projectId={bot.id} hostId={host.id} artifact={entry.artifact} />
              ),
            )}
          </tbody>
        </table>
      )}
      {shown.length < sorted.length && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>
          {m.project_artifacts_all({ count: sorted.length })}
        </Button>
      )}
    </Section>
  )
}

function AddFolder({
  bot,
  folders,
  link,
}: {
  bot: Project
  folders: ReadonlyArray<Project>
  link: (folderIds: ReadonlyArray<string>) => Promise<void>
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={m.bot_folders_add()} title={m.bot_folders_add()} />}
        disabled={folders.length === 0}
      >
        <PlusIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {folders.map((folder) => (
          <DropdownMenuItem key={folder.id} onClick={() => void link([...bot.folderIds, folder.id])}>
            <FolderIcon aria-hidden />
            <span className="truncate">{folder.name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function FileRow({
  label,
  icon,
  name,
  detail,
  editedAt,
  menu,
}: {
  label: string
  icon: ReactNode
  name: ReactNode
  detail: ReactNode
  editedAt: string
  menu: ReactNode
}) {
  return (
    <tr className="border-b border-border last:border-0">
      <th scope="row" aria-label={label} className="py-2 pe-2 text-start font-normal">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex w-12.5 shrink-0 justify-center">{icon}</span>
          <div className="flex min-w-0 flex-1 flex-col items-start">
            <span className="flex max-w-full min-w-0">{name}</span>
            <span className="flex max-w-full min-w-0 items-center gap-1 text-xs text-muted-foreground">{detail}</span>
          </div>
        </div>
      </th>
      <td className="py-2 text-xs text-muted-foreground">
        <ActivityTime updatedAt={editedAt} snoozedUntil={null} />
      </td>
      <td className="py-2 text-end">{menu}</td>
    </tr>
  )
}

function RowMenu({ name, children }: { name: string; children: ReactNode }) {
  const label = m.floating_artifact_actions({ title: name })
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-xs" aria-label={label} title={label} />}>
        <MoreIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  )
}

function FolderRow({ folder, editedAt, onRemove }: { folder: Project; editedAt: string; onRemove: () => void }) {
  const clouds = useClouds()
  return (
    <FileRow
      label={folder.name}
      icon={
        <span className="relative">
          <FolderIcon aria-hidden className="size-5 text-muted-foreground" />
          <LinkIcon
            aria-hidden
            className="absolute -inset-e-1.5 -bottom-1 size-3 rounded-full bg-background text-foreground"
          />
        </span>
      }
      name={
        <span dir="auto" title={folder.rootPath} className="max-w-full truncate text-sm font-medium">
          {folder.name}
        </span>
      }
      detail={
        <>
          <span className="truncate">
            {m.project_files_folder({ machine: environmentName(environmentOf(folder), clouds) })}
          </span>
          {folder.repository !== undefined && (
            <span title={m.bot_folder_cloud_ready()} className="shrink-0">
              <CloudIcon aria-hidden className="size-3.5" />
              <span className="sr-only">{m.bot_folder_cloud_ready()}</span>
            </span>
          )}
        </>
      }
      editedAt={editedAt}
      menu={
        <RowMenu name={folder.name}>
          <OpenWithSubmenu target={{ path: folder.rootPath, kind: "folder", environmentId: environmentOf(folder) }} />
          <DropdownMenuItem onClick={onRemove}>
            <CloseIcon aria-hidden />
            {m.bot_folders_remove({ folder: folder.name })}
          </DropdownMenuItem>
        </RowMenu>
      }
    />
  )
}

function ArtifactRow({ projectId, hostId, artifact }: { projectId: string; hostId: string; artifact: Artifact }) {
  const pin: Pin = { kind: "artifact", key: artifactKey(artifact) }
  const pinned = useProjectPins((state) => selectPins(projectId)(state).some((each) => pinId(each) === pinId(pin)))
  const author = useThreads((state) =>
    artifact.threadId === undefined ? undefined : selectThread(artifact.threadId)(state)?.title,
  )
  const kind = kindLabels[artifactKindOf(artifact)]()
  const togglePin = () => {
    const pins = useProjectPins.getState()
    if (pinned) pins.unpin(projectId, pin)
    else pins.pin(projectId, [pin])
  }
  return (
    <FileRow
      label={artifact.title}
      icon={<ArtifactThumb hostId={hostId} artifact={artifact} />}
      name={
        <button
          type="button"
          dir="auto"
          title={artifact.title}
          onClick={() => openArtifact(hostId, artifact.id, artifact.threadId ?? null)}
          className={cn(nameButton, "max-w-full")}
        >
          {artifact.title}
        </button>
      }
      detail={
        <span dir="auto" className="truncate" title={author}>
          {author === undefined ? kind : m.project_files_artifact({ kind, author })}
        </span>
      }
      editedAt={artifact.updatedAt}
      menu={
        <RowMenu name={artifact.title}>
          <DropdownMenuItem onClick={togglePin}>
            {pinned ? <UnpinIcon aria-hidden /> : <PinIcon aria-hidden />}
            {pinned ? m.sidebar_thread_unpin() : m.sidebar_thread_pin()}
          </DropdownMenuItem>
        </RowMenu>
      }
    />
  )
}
