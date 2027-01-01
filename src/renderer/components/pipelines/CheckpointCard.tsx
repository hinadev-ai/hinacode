import { AlertIcon, ArrowUpRightIcon, CheckIcon, CloseIcon, ShieldUserIcon } from "@hinacode/icons"
import { Link } from "@tanstack/react-router"
import { startTransition, useEffect, useId, useRef, useState } from "react"
import {
  type PipelineDecision,
  pipelineFlagKey,
  type PipelineRunDetail,
  type PipelineStageRun,
} from "../../../shared/pipeline.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { callPromise } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { Badge } from "../ui/badge.tsx"
import { Button } from "../ui/button.tsx"
import { Field, FieldError, FieldLabel } from "../ui/field.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { formatPipelineFlag, formatPipelineStageSummary } from "./pipelineCopy.ts"
import { ProofBundleView } from "./ProofBundleView.tsx"

interface CheckpointCardProps {
  readonly run: PipelineRunDetail
  readonly projectName: string
  readonly onUpdated: () => void
}

export function CheckpointCard({ run, projectName, onUpdated }: CheckpointCardProps) {
  const revisionInputId = useId()
  const revisionInputRef = useRef<HTMLTextAreaElement>(null)
  const reviseButtonRef = useRef<HTMLButtonElement>(null)
  const wasRevisingRef = useRef(false)
  const [revising, setRevising] = useState(false)
  const [note, setNote] = useState("")
  const [error, setError] = useState<string | null>(null)
  const waitingStage = run.stages.findLast((stage) => stage.status === "awaiting_decision")
  const latestByIndex = new Map<number, PipelineStageRun>()
  for (const stage of run.stages) {
    const current = latestByIndex.get(stage.stageIndex)
    if (current === undefined || stage.attempt >= current.attempt) latestByIndex.set(stage.stageIndex, stage)
  }
  const latestStages = [...latestByIndex.values()]
  const proofStageIndex = latestStages.findLast((stage) => stage.stageKind === "proof")?.stageIndex ?? -1
  const flaggedGates = latestStages.filter(
    (stage) =>
      stage.stageKind === "gate" &&
      (stage.status === "failed" || stage.status === "flagged" || stage.status === "awaiting_decision") &&
      (waitingStage === undefined || stage.stageIndex <= waitingStage.stageIndex) &&
      (run.proof === null || stage.stageIndex > proofStageIndex),
  )

  useEffect(() => {
    if (revising) {
      wasRevisingRef.current = true
      revisionInputRef.current?.focus()
    } else if (wasRevisingRef.current) {
      wasRevisingRef.current = false
      reviseButtonRef.current?.focus()
    }
  }, [revising])

  const sendDecision = (decision: PipelineDecision) => {
    if (waitingStage === undefined) return
    setError(null)
    return callPromise("pipelines.decide", { id: run.id, stageRunId: waitingStage.id, decision }).then(
      () => {
        startTransition(() => {
          setRevising(false)
          setNote("")
          onUpdated()
        })
      },
      (cause: unknown) => {
        startTransition(() => setError(errorMessage(cause)))
      },
    )
  }

  const submitRevision = () => {
    if (note.trim() === "") {
      setError(m.pipelines_revision_required())
      return
    }
    return sendDecision({ action: "revise", note: note.trim() })
  }

  return (
    <article className="flex flex-col gap-3 rounded-xl border border-attention/35 bg-background p-4 shadow-xs">
      <div className="flex flex-wrap items-start gap-2">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-attention/15 text-attention">
          <ShieldUserIcon aria-hidden className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-semibold">{run.pipelineName}</h3>
            <Badge variant="outline">{projectName}</Badge>
            {run.revisionCount > 0 && (
              <Badge variant="secondary" className="tabular-nums">
                {m.pipelines_revisions_count({ count: run.revisionCount })}
              </Badge>
            )}
          </div>
          {run.input !== "" && <p className="text-xs text-pretty text-muted-foreground">{run.input}</p>}
          {waitingStage?.summary !== null && waitingStage?.summary !== undefined && (
            <p className="text-sm text-pretty text-foreground">{formatPipelineStageSummary(waitingStage.summary)}</p>
          )}
        </div>
        {run.threadId !== null && (
          <Button
            variant="ghost"
            size="sm"
            nativeButton={false}
            render={<Link to="/thread/$threadId" params={{ threadId: run.threadId }} />}
          >
            {m.pipelines_open_thread()}
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
          </Button>
        )}
      </div>

      {run.proof !== null && <ProofBundleView proof={run.proof} flagReasons={run.flagReasons} />}
      {((run.proof === null && run.flagReasons.length > 0) || flaggedGates.length > 0) && (
        <div className="flex flex-col gap-2">
          {run.proof === null && run.flagReasons.length > 0 && (
            <div className="flex flex-col gap-1 rounded-md border border-attention/30 bg-attention/10 px-2.5 py-2 text-xs text-attention">
              <span className="font-medium">{m.pipelines_proof_flags()}</span>
              <ul className="list-disc space-y-0.5 ps-4">
                {run.flagReasons.map((flag) => (
                  <li key={pipelineFlagKey(flag)}>{formatPipelineFlag(flag)}</li>
                ))}
              </ul>
            </div>
          )}
          {flaggedGates.map((gate) => (
            <div key={gate.id} className="overflow-hidden rounded-md border border-border bg-muted/20">
              <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 text-xs">
                <AlertIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
                <span className="font-medium">{gate.stageName}</span>
                {gate.summary !== null && (
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">
                    {formatPipelineStageSummary(gate.summary)}
                  </span>
                )}
                {gate.exitCode !== null && gate.durationMs !== null && (
                  <span className="ms-auto font-mono text-[11px] text-muted-foreground tabular-nums">
                    {m.pipelines_gate_exit({
                      exitCode: String(gate.exitCode),
                      durationMs: String(gate.durationMs),
                    })}
                  </span>
                )}
              </div>
              {gate.output !== null && gate.output.trim() !== "" && (
                <pre className="max-h-40 scrollbar-gutter-stable overflow-auto border-t border-border bg-background p-2 font-mono text-[11px] whitespace-pre-wrap text-foreground">
                  {gate.output}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}

      {revising ? (
        <div className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor={revisionInputId}>{m.pipelines_revise()}</FieldLabel>
            <Textarea
              ref={revisionInputRef}
              id={revisionInputId}
              rows={3}
              value={note}
              onChange={(event) => {
                setNote(event.target.value)
                setError(null)
              }}
              placeholder={m.pipelines_revision_placeholder()}
            />
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={waitingStage === undefined} action={submitRevision}>
              {m.pipelines_revision_submit()}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                startTransition(() => {
                  setRevising(false)
                  setError(null)
                })
              }
            >
              {m.pipelines_revision_cancel()}
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={waitingStage === undefined} action={() => sendDecision({ action: "approve" })}>
            <CheckIcon aria-hidden className="size-3.5" />
            {m.pipelines_approve()}
          </Button>
          <Button
            ref={reviseButtonRef}
            variant="outline"
            size="sm"
            disabled={waitingStage === undefined}
            onClick={() =>
              startTransition(() => {
                setRevising(true)
                setError(null)
              })
            }
          >
            {m.pipelines_revise()}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={waitingStage === undefined}
            action={() => sendDecision({ action: "abort" })}
          >
            <CloseIcon aria-hidden className="size-3.5" />
            {m.pipelines_abort()}
          </Button>
        </div>
      )}

      {error !== null && <FieldError>{error}</FieldError>}
    </article>
  )
}
