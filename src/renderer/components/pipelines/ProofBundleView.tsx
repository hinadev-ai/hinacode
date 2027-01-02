import {
  AlertIcon,
  CheckCircleFillIcon,
  ChevronDownIcon,
  FileDiffIcon,
  FileTextIcon,
  TerminalIcon,
} from "@hinacode/icons"
import { cn } from "cn"
import { useState } from "react"
import { type PipelineFlag, pipelineFlagKey, type ProofBundle, type ProofGateEntry } from "../../../shared/pipeline.ts"
import { m } from "../../paraglide/messages.js"
import { Badge } from "../ui/badge.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { formatPipelineFlag } from "./pipelineCopy.ts"

interface ProofBundleViewProps {
  readonly proof: ProofBundle
  readonly flagReasons?: ReadonlyArray<PipelineFlag>
  readonly className?: string
}

export function ProofBundleView({ proof, flagReasons = [], className }: ProofBundleViewProps) {
  const seenFlags = new Set<string>()
  const allFlags: Array<PipelineFlag> = []
  for (const flag of [...flagReasons, ...proof.flags]) {
    const key = pipelineFlagKey(flag)
    if (seenFlags.has(key)) continue
    seenFlags.add(key)
    allFlags.push(flag)
  }
  const passedGates = proof.gates.filter((gate) => gate.passed).length

  return (
    <div className={cn("flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3", className)}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-muted-foreground">{m.pipelines_proof_heading()}</span>
        <Badge variant="outline" className="gap-1 tabular-nums">
          <FileDiffIcon aria-hidden className="size-3" />
          {proof.diff.fileCount === 0
            ? m.pipelines_proof_diff_empty()
            : m.pipelines_proof_diff({ files: proof.diff.fileCount })}
        </Badge>
        {proof.gates.length > 0 && (
          <Badge
            variant={passedGates === proof.gates.length ? "secondary" : "destructive"}
            className="gap-1 tabular-nums"
          >
            <TerminalIcon aria-hidden className="size-3" />
            {m.pipelines_proof_gates({ passed: String(passedGates), total: String(proof.gates.length) })}
          </Badge>
        )}
        {proof.artifacts.length > 0 && (
          <Badge variant="outline" className="gap-1 tabular-nums">
            <FileTextIcon aria-hidden className="size-3" />
            {m.pipelines_proof_artifacts({ count: proof.artifacts.length })}
          </Badge>
        )}
      </div>

      {allFlags.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-attention/30 bg-attention/10 px-2.5 py-2 text-xs text-attention">
          <span className="font-medium">{m.pipelines_proof_flags()}</span>
          <ul className="list-disc space-y-0.5 ps-4">
            {allFlags.map((flag) => (
              <li key={pipelineFlagKey(flag)}>{formatPipelineFlag(flag)}</li>
            ))}
          </ul>
        </div>
      )}

      {proof.gates.length > 0 && (
        <div className="flex flex-col gap-1.5">
          {proof.gates.map((gate) => (
            <GateProofRow key={gate.stageId} gate={gate} />
          ))}
        </div>
      )}

      {proof.diff.files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {proof.diff.files.map((file) => (
            <code
              key={`${file.status}:${file.path}`}
              className="rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
            >
              {`${file.status[0]?.toUpperCase() ?? "M"} ${file.path}`}
            </code>
          ))}
        </div>
      )}

      {proof.artifacts.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {proof.artifacts.map((artifact) => (
            <Badge key={artifact.id} variant="secondary" className="gap-1">
              <FileTextIcon aria-hidden className="size-3" />
              <span>{artifact.title}</span>
            </Badge>
          ))}
        </div>
      )}

      {proof.captureOutput !== null && proof.captureOutput.trim() !== "" && (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            {proof.captureCommand ?? m.pipelines_proof_capture()}
          </span>
          <pre className="max-h-36 scrollbar-gutter-stable overflow-auto rounded-md border border-border bg-background p-2 font-mono text-[11px] whitespace-pre-wrap text-foreground">
            {proof.captureOutput}
          </pre>
        </div>
      )}
    </div>
  )
}

function GateProofRow({ gate }: { readonly gate: ProofGateEntry }) {
  const [open, setOpen] = useState(!gate.passed && gate.outputTail.trim() !== "")
  const hasOutput = gate.outputTail.trim() !== ""

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-md border border-border bg-background">
      <div className="flex items-center gap-2 px-2.5 py-1.5 text-xs">
        {gate.passed ? (
          <CheckCircleFillIcon aria-hidden className="size-3.5 shrink-0 text-success" />
        ) : (
          <AlertIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
        )}
        <span className="min-w-0 truncate font-medium">{gate.stageName}</span>
        <code className="hidden min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground @sm:block">
          {gate.command}
        </code>
        <span className="ms-auto shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
          {m.pipelines_gate_exit({ exitCode: String(gate.exitCode), durationMs: String(gate.durationMs) })}
        </span>
        {hasOutput && (
          <CollapsibleTrigger
            aria-label={m.pipelines_proof_output_toggle()}
            className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-muted"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3.5 transition-transform motion-reduce:transition-none", open && "rotate-180")}
            />
          </CollapsibleTrigger>
        )}
      </div>
      {hasOutput && (
        <CollapsibleContent>
          <pre className="max-h-40 scrollbar-gutter-stable overflow-auto border-t border-border bg-muted/20 p-2 font-mono text-[11px] whitespace-pre-wrap text-foreground">
            {gate.outputTail}
          </pre>
        </CollapsibleContent>
      )}
    </Collapsible>
  )
}
