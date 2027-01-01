import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import {
  ArrowUpRightIcon,
  BranchIcon,
  CheckCircleFillIcon,
  ChevronDownIcon,
  FlowIcon,
  HourglassIcon,
  MoreIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  QuestionFillIcon,
  ShieldIcon,
  SpinnerIcon,
  StopCircleIcon,
  TerminalIcon,
  TrashIcon,
} from "@hinacode/icons"
import { Link } from "@tanstack/react-router"
import { cn } from "cn"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { type FormEvent, startTransition, useState } from "react"
import { isProjectArchived, type Project } from "../../../shared/domain.ts"
import {
  isRunActive,
  PIPELINE_TEMPLATES,
  type Pipeline,
  type PipelineRunDetail,
  type PipelineRunStatus,
  type PipelineRunSummary,
  type PipelineStageKind,
  type PipelineStageStatus,
  type PipelineTemplate,
} from "../../../shared/pipeline.ts"
import { errorMessage, toastError } from "../../lib/errorMessage.ts"
import { projectName } from "../../lib/projectName.ts"
import { callPromise, pipelineAttentionRunsAtom, pipelineRunsAtom, pipelinesAtom, projectsAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { useThreads } from "../../stores/threads.ts"
import { ErrorNotice } from "../ErrorNotice.tsx"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../ui/alert-dialog.tsx"
import { Badge } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog.tsx"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu.tsx"
import { Field, FieldError, FieldLabel } from "../ui/field.tsx"
import { ScrollArea } from "../ui/scroll-area.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { CheckpointCard } from "./CheckpointCard.tsx"
import { formatPipelineRunError, formatPipelineStageSummary } from "./pipelineCopy.ts"
import { PipelineDialog, type PipelineDialogState } from "./PipelineForm.tsx"
import { ProofBundleView } from "./ProofBundleView.tsx"

const noProjects: ReadonlyArray<Project> = []
const noRuns: ReadonlyArray<PipelineRunDetail> = []

const templateCopy = (id: string) => {
  switch (id) {
    case "bugfix-proof":
      return { name: m.pipelines_template_bugfix_name(), description: m.pipelines_template_bugfix_desc() }
    case "pr-hardening":
      return { name: m.pipelines_template_hardening_name(), description: m.pipelines_template_hardening_desc() }
    default:
      return { name: m.pipelines_template_refactor_name(), description: m.pipelines_template_refactor_desc() }
  }
}

const stageKindLabel = (kind: PipelineStageKind) => {
  switch (kind) {
    case "agent":
      return m.pipelines_stage_agent()
    case "gate":
      return m.pipelines_stage_gate()
    case "proof":
      return m.pipelines_stage_proof()
    case "checkpoint":
      return m.pipelines_stage_checkpoint()
  }
}

const runStatusLabel = (status: PipelineRunStatus) => {
  switch (status) {
    case "queued":
      return m.pipelines_status_queued()
    case "running":
      return m.pipelines_status_running()
    case "awaiting_decision":
      return m.pipelines_status_awaiting_decision()
    case "waiting_limit":
      return m.pipelines_status_waiting_limit()
    case "completed":
      return m.pipelines_status_completed()
    case "failed":
      return m.pipelines_status_failed()
    case "cancelled":
      return m.pipelines_status_cancelled()
  }
}

const stageStatusLabel = (status: PipelineStageStatus) => {
  switch (status) {
    case "pending":
      return m.pipelines_stage_status_pending()
    case "running":
      return m.pipelines_stage_status_running()
    case "passed":
      return m.pipelines_stage_status_passed()
    case "flagged":
      return m.pipelines_stage_status_flagged()
    case "auto_approved":
      return m.pipelines_stage_status_auto_approved()
    case "awaiting_decision":
      return m.pipelines_stage_status_awaiting_decision()
    case "approved":
      return m.pipelines_stage_status_approved()
    case "revision_requested":
      return m.pipelines_stage_status_revision_requested()
    case "failed":
      return m.pipelines_stage_status_failed()
    case "skipped":
      return m.pipelines_stage_status_skipped()
  }
}

const runStatusVariant = (status: PipelineRunStatus): "default" | "secondary" | "destructive" | "outline" => {
  switch (status) {
    case "completed":
      return "secondary"
    case "failed":
      return "destructive"
    case "awaiting_decision":
      return "default"
    default:
      return "outline"
  }
}

const useAgentWaits = ({ status, threadId }: Pick<PipelineRunSummary, "status" | "threadId">) =>
  useThreads(
    (state) => status === "running" && threadId !== null && state.byId[threadId]?.status === "awaiting_approval",
  )

function RunStatusBadge({ run }: { readonly run: PipelineRunSummary }) {
  const agentWaits = useAgentWaits(run)
  return (
    <Badge variant={agentWaits ? "default" : runStatusVariant(run.status)}>
      {agentWaits ? m.project_threads_needs_you() : runStatusLabel(run.status)}
    </Badge>
  )
}

export function PipelinesPage() {
  const pipelinesResult = useAtomValue(pipelinesAtom)
  const runsResult = useAtomValue(pipelineRunsAtom)
  const attentionResult = useAtomValue(pipelineAttentionRunsAtom)
  const projects = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => noProjects)
  const folderProjects = projects.filter((project) => project.kind === "folder" && !isProjectArchived(project))
  const refreshPipelines = useAtomRefresh(pipelinesAtom)
  const refreshRuns = useAtomRefresh(pipelineRunsAtom)
  const refreshAttention = useAtomRefresh(pipelineAttentionRunsAtom)
  const [dialog, setDialog] = useState<PipelineDialogState | null>(null)
  const [runTarget, setRunTarget] = useState<Pipeline | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Pipeline | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const awaitingRuns = AsyncResult.getOrElse(attentionResult, () => noRuns)
  const projectById = new Map(projects.map((project) => [project.id, project]))
  const nameOfProject = (projectId: string) => {
    const found = projectById.get(projectId)
    return found === undefined ? projectId : projectName(found)
  }

  const refreshAll = () => {
    refreshPipelines()
    refreshRuns()
    refreshAttention()
  }

  const openTemplate = (template: PipelineTemplate) => {
    const copy = templateCopy(template.id)
    startTransition(() =>
      setDialog({
        mode: "create",
        template,
        presetName: copy.name,
        presetDescription: copy.description,
      }),
    )
  }

  return (
    <ScrollArea className="@container min-h-0 min-w-0 flex-1">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 pt-8 pb-12 @sm:px-6">
        <header className="flex flex-wrap items-start gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex items-center gap-2">
              <FlowIcon aria-hidden className="size-5 text-muted-foreground" />
              <h1 className="truncate text-2xl font-semibold">{m.pipelines_title()}</h1>
            </div>
            <p className="text-sm text-pretty text-muted-foreground">{m.pipelines_subtitle()}</p>
          </div>
          <Button
            disabled={folderProjects.length === 0}
            onClick={() => startTransition(() => setDialog({ mode: "create" }))}
          >
            <PlusIcon aria-hidden />
            {m.pipelines_new()}
          </Button>
        </header>

        <section className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold">{m.pipelines_attention_heading()}</h2>
            {awaitingRuns.length > 0 && (
              <Badge variant="default" className="tabular-nums">
                {m.pipelines_attention_badge({ count: String(awaitingRuns.length) })}
              </Badge>
            )}
          </div>
          {AsyncResult.builder(attentionResult)
            .onInitial(() => <SkeletonList label={m.sidebar_loading()} rowClassName="h-20" rows={1} />)
            .onFailure((cause) => (
              <div className="flex flex-col items-start gap-2">
                <ErrorNotice
                  cause={Cause.squash(cause)}
                  describe={(message) => m.pipelines_attention_load_failed({ message })}
                />
                <Button variant="outline" size="sm" onClick={refreshAll}>
                  {m.common_retry()}
                </Button>
              </div>
            ))
            .onSuccess((items) =>
              items.length === 0 ? (
                <p className="rounded-xl border border-border bg-muted/25 px-4 py-3 text-sm text-muted-foreground">
                  {m.pipelines_attention_empty()}
                </p>
              ) : (
                <div className="flex flex-col gap-3">
                  {items.map((run) => (
                    <CheckpointCard
                      key={run.id}
                      run={run}
                      projectName={nameOfProject(run.projectId)}
                      onUpdated={refreshAll}
                    />
                  ))}
                </div>
              ),
            )
            .orNull()}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">{m.pipelines_configured_heading()}</h2>
          {AsyncResult.builder(pipelinesResult)
            .onInitial(() => <SkeletonList label={m.sidebar_loading()} rowClassName="h-16" />)
            .onFailure((cause) => (
              <div className="flex flex-col items-start gap-2">
                <ErrorNotice cause={Cause.squash(cause)} describe={(message) => m.pipelines_load_failed({ message })} />
                <Button variant="outline" size="sm" onClick={refreshAll}>
                  {m.common_retry()}
                </Button>
              </div>
            ))
            .onSuccess((pipelines) =>
              pipelines.length === 0 ? (
                <div className="flex flex-col gap-2 rounded-xl border border-dashed border-border bg-muted/20 p-5">
                  <p className="text-sm font-medium">{m.pipelines_empty_title()}</p>
                  <p className="text-sm text-pretty text-muted-foreground">
                    {folderProjects.length === 0 ? m.pipelines_need_project() : m.pipelines_empty_hint()}
                  </p>
                </div>
              ) : (
                <ul className="flex flex-col gap-2">
                  {pipelines.map((pipeline) => (
                    <PipelineRow
                      key={pipeline.id}
                      pipeline={pipeline}
                      projectLabel={nameOfProject(pipeline.projectId)}
                      onRun={() => startTransition(() => setRunTarget(pipeline))}
                      onEdit={() => startTransition(() => setDialog({ mode: "edit", pipeline }))}
                      onDelete={() =>
                        startTransition(() => {
                          setDeleteError(null)
                          setDeleteTarget(pipeline)
                        })
                      }
                    />
                  ))}
                </ul>
              ),
            )
            .orNull()}
        </section>

        {folderProjects.length > 0 && (
          <section className="flex flex-col gap-3">
            <h2 className="text-sm font-semibold">{m.pipelines_templates_heading()}</h2>
            <div className="grid grid-cols-1 gap-2.5 @sm:grid-cols-3">
              {PIPELINE_TEMPLATES.map((template) => {
                const copy = templateCopy(template.id)
                return (
                  <div
                    key={template.id}
                    className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-background p-3.5"
                  >
                    <div className="flex flex-col gap-1">
                      <h3 className="text-sm font-medium">{copy.name}</h3>
                      <p className="text-xs text-pretty text-muted-foreground">{copy.description}</p>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-muted-foreground">
                        {template.stages.map((stage) => stageKindLabel(stage.kind)).join(" → ")}
                      </span>
                      <Button variant="outline" size="xs" onClick={() => openTemplate(template)}>
                        {m.pipelines_template_use()}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        )}

        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold">{m.pipelines_recent_runs_heading()}</h2>
          {AsyncResult.builder(runsResult)
            .onInitial(() => <SkeletonList label={m.sidebar_loading()} rowClassName="h-14" rows={2} />)
            .onFailure((cause) => (
              <div className="flex flex-col items-start gap-2">
                <ErrorNotice
                  cause={Cause.squash(cause)}
                  describe={(message) => m.pipelines_runs_load_failed({ message })}
                />
                <Button variant="outline" size="sm" onClick={refreshAll}>
                  {m.common_retry()}
                </Button>
              </div>
            ))
            .onSuccess((runs) =>
              runs.length === 0 ? (
                <p className="text-sm text-muted-foreground">{m.pipelines_no_runs()}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {runs.map((run) => (
                    <RunHistoryRow
                      key={run.id}
                      run={run}
                      projectLabel={nameOfProject(run.projectId)}
                      onUpdated={refreshAll}
                    />
                  ))}
                </ul>
              ),
            )
            .orNull()}
        </section>
      </div>

      {dialog !== null && (
        <PipelineDialog
          state={dialog}
          projects={dialog.mode === "create" ? folderProjects : projects}
          onClose={() => startTransition(() => setDialog(null))}
        />
      )}

      {runTarget !== null && (
        <RunPipelineDialog
          pipeline={runTarget}
          onClose={() => startTransition(() => setRunTarget(null))}
          onStarted={refreshAll}
        />
      )}

      {deleteTarget !== null && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) {
              startTransition(() => {
                setDeleteTarget(null)
                setDeleteError(null)
              })
            }
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{m.pipelines_delete_title({ name: deleteTarget.name })}</AlertDialogTitle>
              <AlertDialogDescription>{m.pipelines_delete_description()}</AlertDialogDescription>
            </AlertDialogHeader>
            {deleteError !== null && <FieldError>{deleteError}</FieldError>}
            <AlertDialogFooter>
              <AlertDialogCancel>{m.pipelines_cancel()}</AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                action={() => {
                  const id = deleteTarget.id
                  setDeleteError(null)
                  return callPromise("pipelines.delete", { id }).then(
                    () =>
                      startTransition(() => {
                        setDeleteTarget(null)
                        setDeleteError(null)
                        refreshAll()
                      }),
                    (cause: unknown) => {
                      startTransition(() => setDeleteError(errorMessage(cause)))
                    },
                  )
                }}
              >
                {m.pipelines_delete()}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </ScrollArea>
  )
}

function PipelineRow({
  pipeline,
  projectLabel,
  onRun,
  onEdit,
  onDelete,
}: {
  readonly pipeline: Pipeline
  readonly projectLabel: string
  readonly onRun: () => void
  readonly onEdit: () => void
  readonly onDelete: () => void
}) {
  return (
    <li className="flex flex-col gap-2.5 rounded-xl border border-border bg-background p-3.5">
      <div className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-semibold">{pipeline.name}</h3>
            <Badge variant="outline">{projectLabel}</Badge>
            <Badge variant="secondary" className="gap-1">
              <BranchIcon aria-hidden className="size-3" />
              {pipeline.workspace === "worktree" ? m.pipelines_workspace_worktree() : m.pipelines_workspace_local()}
            </Badge>
            {pipeline.lastRun !== null && <RunStatusBadge run={pipeline.lastRun} />}
          </div>
          {pipeline.description !== "" && (
            <p className="text-xs text-pretty text-muted-foreground">{pipeline.description}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button size="sm" variant="outline" aria-label={m.pipelines_run_for({ name: pipeline.name })} onClick={onRun}>
            <PlayIcon aria-hidden className="size-3.5" />
            {m.pipelines_run_action()}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button variant="ghost" size="icon-sm" aria-label={m.pipelines_actions_for({ name: pipeline.name })} />
              }
            >
              <MoreIcon aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onEdit}>
                <PencilIcon aria-hidden />
                {m.pipelines_edit()}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <TrashIcon aria-hidden />
                {m.pipelines_delete()}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {pipeline.stages.map((stage, index) => (
          <Badge key={stage.id} variant="outline" className="gap-1 text-[11px] font-normal">
            <span className="text-muted-foreground tabular-nums">{`${index + 1}.`}</span>
            <span>{stage.name}</span>
          </Badge>
        ))}
      </div>
    </li>
  )
}

function RunPipelineDialog({
  pipeline,
  onClose,
  onStarted,
}: {
  readonly pipeline: Pipeline
  readonly onClose: () => void
  readonly onStarted: () => void
}) {
  const [input, setInput] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    startTransition(() => {
      setPending(true)
      setError(null)
    })
    void callPromise("pipelines.run", { id: pipeline.id, input }).then(
      () => {
        startTransition(() => {
          setPending(false)
          onStarted()
          onClose()
        })
      },
      (cause: unknown) => {
        startTransition(() => {
          setPending(false)
          setError(errorMessage(cause))
        })
      },
    )
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{m.pipelines_run_dialog_title({ name: pipeline.name })}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <Field>
            <FieldLabel htmlFor="pipeline-run-input">{m.pipelines_run_input_label()}</FieldLabel>
            <Textarea
              id="pipeline-run-input"
              rows={4}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder={m.pipelines_run_input_placeholder()}
            />
          </Field>
          {error !== null && <FieldError>{error}</FieldError>}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" />}>{m.pipelines_cancel()}</DialogClose>
            <Button type="submit" disabled={pending}>
              <PlayIcon aria-hidden className="size-3.5" />
              {m.pipelines_run_start()}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function RunHistoryRow({
  run,
  projectLabel,
  onUpdated,
}: {
  readonly run: PipelineRunDetail
  readonly projectLabel: string
  readonly onUpdated: () => void
}) {
  const [open, setOpen] = useState(false)

  const cancel = () =>
    callPromise("pipelines.cancelRun", { id: run.id }).then(() => {
      startTransition(onUpdated)
    }, toastError)

  const resume = () =>
    callPromise("pipelines.resumeRun", { id: run.id }).then(() => {
      startTransition(onUpdated)
    }, toastError)

  return (
    <li className="rounded-xl border border-border bg-background">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex flex-wrap items-center gap-2 px-3.5 py-2.5">
          <RunStatusIcon run={run} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="truncate text-sm font-medium">{run.pipelineName}</span>
              <Badge variant="outline">{projectLabel}</Badge>
              <RunStatusBadge run={run} />
              {run.revisionCount > 0 && (
                <Badge variant="secondary" className="tabular-nums">
                  {m.pipelines_revisions_count({ count: run.revisionCount })}
                </Badge>
              )}
            </div>
            {run.input !== "" && <p className="truncate text-xs text-muted-foreground">{run.input}</p>}
            {run.error !== null && <p className="text-xs text-destructive">{formatPipelineRunError(run.error)}</p>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {run.threadId !== null && (
              <Button
                variant="ghost"
                size="xs"
                nativeButton={false}
                render={<Link to="/thread/$threadId" params={{ threadId: run.threadId }} />}
              >
                {m.pipelines_open_thread()}
                <ArrowUpRightIcon aria-hidden className="size-3" />
              </Button>
            )}
            {run.status === "waiting_limit" && (
              <Button variant="outline" size="xs" action={resume}>
                {m.pipelines_resume()}
              </Button>
            )}
            {isRunActive(run.status) && (
              <Button variant="ghost" size="xs" action={cancel}>
                {m.pipelines_cancel()}
              </Button>
            )}
            <CollapsibleTrigger
              aria-label={m.pipelines_run_details_toggle({ name: run.pipelineName })}
              className="flex size-7 items-center justify-center rounded-md hover:bg-muted"
            >
              <ChevronDownIcon
                aria-hidden
                className={cn("size-4 transition-transform motion-reduce:transition-none", open && "rotate-180")}
              />
            </CollapsibleTrigger>
          </div>
        </div>
        <CollapsibleContent className="flex flex-col gap-3 border-t border-border px-3.5 py-3">
          {run.stages.length > 0 && (
            <ol className="flex flex-col gap-1.5">
              {run.stages.map((stage) => (
                <li
                  key={stage.id}
                  className="flex flex-col overflow-hidden rounded-md border border-border bg-muted/20 text-xs"
                >
                  <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5">
                    <Badge variant="outline" className="text-[11px] font-normal">
                      {stageKindLabel(stage.stageKind)}
                    </Badge>
                    <span className="font-medium">{stage.stageName}</span>
                    <Badge variant="secondary" className="text-[11px] font-normal">
                      {stageStatusLabel(stage.status)}
                    </Badge>
                    {stage.summary !== null && (
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {formatPipelineStageSummary(stage.summary)}
                      </span>
                    )}
                    {stage.exitCode !== null && stage.durationMs !== null && (
                      <span className="ms-auto font-mono text-[11px] text-muted-foreground tabular-nums">
                        {m.pipelines_gate_exit({
                          exitCode: String(stage.exitCode),
                          durationMs: String(stage.durationMs),
                        })}
                      </span>
                    )}
                  </div>
                  {stage.output !== null && stage.output.trim() !== "" && (
                    <pre className="max-h-40 scrollbar-gutter-stable overflow-auto border-t border-border bg-background p-2 font-mono text-[11px] whitespace-pre-wrap text-foreground">
                      {stage.output}
                    </pre>
                  )}
                </li>
              ))}
            </ol>
          )}
          {run.proof !== null && <ProofBundleView proof={run.proof} flagReasons={run.flagReasons} />}
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

function RunStatusIcon({ run }: { readonly run: PipelineRunSummary }) {
  const { status } = run
  if (useAgentWaits(run)) return <QuestionFillIcon aria-hidden className="size-4 shrink-0 text-attention" />
  switch (status) {
    case "completed":
      return <CheckCircleFillIcon aria-hidden className="size-4 shrink-0 text-success" />
    case "failed":
    case "cancelled":
      return <StopCircleIcon aria-hidden className="size-4 shrink-0 text-destructive" />
    case "awaiting_decision":
      return <ShieldIcon aria-hidden className="size-4 shrink-0 text-attention" />
    case "waiting_limit":
      return <HourglassIcon aria-hidden className="size-4 shrink-0 text-attention" />
    case "running":
    case "queued":
      return (
        <SpinnerIcon
          aria-hidden
          className="size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
        />
      )
    default: {
      const _exhaustive: never = status
      return <TerminalIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" data-never={_exhaustive} />
    }
  }
}
