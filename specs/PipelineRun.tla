------------------------------ MODULE PipelineRun ------------------------------
(* Durable multi-stage pipeline execution in src/main/services/pipelines/Pipelines.ts.

   Models a four-stage assembly line (0 = agent, 1 = gate, 2 = proof, 3 = checkpoint, 4 = done)
   persisted in SQLite across crashes, startup recovery, usage-limit waits, checkpoint decisions,
   revision rewinds, cancellation, and pipeline deletion.

   Variant = "design" is the code, and every other value breaks one guard to prove its invariant
   has teeth. *)
EXTENDS Naturals

CONSTANTS
  Variant,
  MaxRevisions,
  MaxCrashes,
  MaxLimits

VARIABLES
  runStatus,            \* pipeline_run.status
  stageIndex,           \* pipeline_run.current_stage_index (0..4)
  fiberActive,          \* whether activeRuns holds a live runLoop fiber
  baseTree,             \* pipeline_run.base_tree: "none", "captured", or "unavailable"
  revisions,            \* pipeline_run.revision_count
  flagged,              \* pipeline_run.flagged
  gateFresh,            \* a passing gate ran after the latest agent edit
  proofClean,           \* the latest proof stage passed with captured baseTree and fresh passing gate
  policy,               \* checkpoint policy: "if_flagged" or "always"
  checkpointGen,        \* monotonic stageRunId counter for awaiting_decision pauses
  stageRunning,         \* an open pipeline_stage_run row with status = 'running'
  crashes,              \* crash counter (bounded by MaxCrashes)
  limits,               \* usage-limit wait counter (bounded by MaxLimits)
  autoApproved,         \* run completed via checkpoint auto_approved
  staleDecisionApplied, \* a decision carrying a stale stageRunId modified the run
  pipelineDeleted       \* pipeline row was deleted via Pipelines.remove

vars == <<
  runStatus, stageIndex, fiberActive, baseTree, revisions, flagged,
  gateFresh, proofClean, policy, checkpointGen, stageRunning, crashes,
  limits, autoApproved, staleDecisionApplied, pipelineDeleted
>>

Statuses == {"queued", "running", "awaiting_decision", "waiting_limit", "completed", "failed", "cancelled"}
Terminal == {"completed", "failed", "cancelled"}
BaseTrees == {"none", "captured", "unavailable"}
Policies == {"if_flagged", "always"}

\* The legal run status transition table. src/shared/pipeline.ts exports the same pairs,
\* and src/shared/pipeline.test.ts compares them against this set.
Transitions ==
  { <<"queued", "running">>, <<"queued", "failed">>, <<"queued", "cancelled">>,
    <<"running", "waiting_limit">>, <<"running", "awaiting_decision">>,
    <<"running", "completed">>, <<"running", "failed">>, <<"running", "cancelled">>,
    <<"waiting_limit", "running">>, <<"waiting_limit", "failed">>, <<"waiting_limit", "cancelled">>,
    <<"awaiting_decision", "running">>, <<"awaiting_decision", "completed">>, <<"awaiting_decision", "cancelled">> }

Init ==
  /\ runStatus = "queued"
  /\ stageIndex = 0
  /\ fiberActive = TRUE
  /\ baseTree = "none"
  /\ revisions = 0
  /\ flagged = FALSE
  /\ gateFresh = FALSE
  /\ proofClean = FALSE
  /\ policy \in Policies
  /\ checkpointGen = 0
  /\ stageRunning = FALSE
  /\ crashes = 0
  /\ limits = 0
  /\ autoApproved = FALSE
  /\ staleDecisionApplied = FALSE
  /\ pipelineDeleted = FALSE

\* Pipelines.ts runLoop + ensureWorkspaceReady + captureBaseTree: queued -> running with CAS guard,
\* capturing the pre-stage baseline tree once before stage 0.
StartQueued ==
  /\ fiberActive /\ runStatus = "queued"
  /\ runStatus' = "running"
  /\ \E bt \in {"captured", "unavailable"} : baseTree' = IF baseTree = "none" THEN bt ELSE baseTree
  /\ UNCHANGED <<stageIndex, fiberActive, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts startOrAdoptStageRun: opens or adopts an in-progress stage row for current_stage_index.
BeginStage ==
  /\ fiberActive /\ runStatus = "running" /\ ~stageRunning /\ stageIndex < 4
  /\ stageRunning' = TRUE
  /\ \E bt \in {"captured", "unavailable"} :
       baseTree' = IF baseTree = "none" /\ stageIndex = 0 THEN bt
                   ELSE IF baseTree = "none" THEN "unavailable"
                   ELSE baseTree
  /\ UNCHANGED <<runStatus, stageIndex, fiberActive, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Intentional bug variant: retrying baseline capture after stage 0 has already started shifts the baseline.
RetryBaselineBug ==
  /\ Variant = "retryBaseline"
  /\ fiberActive /\ runStatus = "running" /\ (stageIndex > 0 \/ stageRunning) /\ baseTree = "unavailable"
  /\ baseTree' = "captured"
  /\ UNCHANGED <<runStatus, stageIndex, fiberActive, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeAgentStage -> commitStageTransition(advance): agent completes and invalidates prior gates/proof.
AgentSucceeds ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 0
  /\ stageRunning' = FALSE /\ stageIndex' = 1 /\ gateFresh' = FALSE /\ proofClean' = FALSE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, flagged, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeAgentStage -> waitForLimitReset: provider hit usage limit, run parks in waiting_limit.
AgentHitsLimit ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 0 /\ limits < MaxLimits
  /\ runStatus' = "waiting_limit" /\ fiberActive' = FALSE /\ limits' = limits + 1
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeAgentStage -> commitStageTransition(fail): agent turn errored.
AgentFails ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 0
  /\ runStatus' = "failed" /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeGateStage -> commitStageTransition(advance): deterministic gate exited 0.
GatePasses ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 1
  /\ stageRunning' = FALSE /\ stageIndex' = 2 /\ gateFresh' = TRUE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, flagged, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeGateStage -> commitStageTransition(pause): gate failed with onFail = "checkpoint".
GateFailsEscalate ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 1
  /\ runStatus' = "awaiting_decision" /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ flagged' = TRUE /\ gateFresh' = FALSE /\ proofClean' = FALSE
  /\ checkpointGen' = checkpointGen + 1
  /\ UNCHANGED <<stageIndex, baseTree, revisions, policy, crashes, limits,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeGateStage -> commitStageTransition(fail): gate failed with onFail = "fail".
GateFailsHard ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 1
  /\ runStatus' = "failed" /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ gateFresh' = FALSE /\ proofClean' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, policy, checkpointGen,
                 crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeProofStage -> commitStageTransition(advance, passed):
\* requires a valid pre-stage baseline and a fresh passing gate after the latest agent turn.
ProofClean ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 2
  /\ baseTree = "captured" /\ gateFresh
  /\ stageRunning' = FALSE /\ stageIndex' = 3 /\ proofClean' = TRUE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, flagged, gateFresh, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeProofStage -> commitStageTransition(advance, flagged):
\* missing/unavailable baseline, failed snapshot, custom capture command, or file-limit violation flags the run.
ProofFlagged ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 2
  /\ stageRunning' = FALSE /\ stageIndex' = 3 /\ flagged' = TRUE /\ proofClean' = FALSE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, gateFresh, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeCheckpointStage -> commitStageTransition(advance, auto_approved):
\* completes autonomously only when policy is if_flagged and no flags exist.
CheckpointAutoApprove ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 3
  /\ policy = "if_flagged"
  /\ (Variant = "skipFlagCheck" \/ ~flagged)
  /\ runStatus' = "completed" /\ stageIndex' = 4 /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ autoApproved' = TRUE
  /\ UNCHANGED <<baseTree, revisions, flagged, gateFresh, proofClean, policy, checkpointGen,
                 crashes, limits, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeCheckpointStage -> commitStageTransition(pause, awaiting_decision):
\* pauses for operator decision when policy is always or run is flagged.
CheckpointPause ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 3
  /\ (policy = "always" \/ flagged)
  /\ runStatus' = "awaiting_decision" /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ checkpointGen' = checkpointGen + 1
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide(approve) pinned to current stageRunId: advances past the paused stage.
DecideApprove ==
  /\ runStatus = "awaiting_decision" /\ checkpointGen > 0
  /\ IF stageIndex = 3
       THEN runStatus' = "completed" /\ stageIndex' = 4 /\ fiberActive' = FALSE
       ELSE runStatus' = "running" /\ stageIndex' = stageIndex + 1 /\ fiberActive' = TRUE
  /\ UNCHANGED <<baseTree, revisions, flagged, gateFresh, proofClean, policy, checkpointGen,
                 stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide(revise) pinned to current stageRunId: rewinds to stage 0 (agent) and clears downstream state.
DecideRevise ==
  /\ runStatus = "awaiting_decision" /\ checkpointGen > 0 /\ revisions < MaxRevisions
  /\ runStatus' = "running" /\ stageIndex' = 0 /\ revisions' = revisions + 1
  /\ flagged' = FALSE /\ gateFresh' = FALSE /\ proofClean' = FALSE /\ fiberActive' = TRUE
  /\ UNCHANGED <<baseTree, policy, checkpointGen, stageRunning, crashes, limits,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide(abort) pinned to current stageRunId: cancels the paused run.
DecideAbort ==
  /\ runStatus = "awaiting_decision" /\ checkpointGen > 0
  /\ runStatus' = "cancelled" /\ fiberActive' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide with a stale stageRunId from an earlier checkpoint: rejected in design; succeeds in unpinnedDecision.
StaleDecisionBug ==
  /\ Variant = "unpinnedDecision"
  /\ runStatus = "awaiting_decision" /\ checkpointGen > 1
  /\ staleDecisionApplied' = TRUE
  /\ runStatus' = "completed" /\ stageIndex' = 4 /\ fiberActive' = FALSE
  /\ UNCHANGED <<baseTree, revisions, flagged, gateFresh, proofClean, policy, checkpointGen,
                 stageRunning, crashes, limits, autoApproved, pipelineDeleted>>

\* Pipelines.ts waitForLimitReset / resumeRun: transitions waiting_limit -> running and relaunches fiber.
LimitResume ==
  /\ runStatus = "waiting_limit" /\ ~pipelineDeleted
  /\ runStatus' = "running" /\ fiberActive' = TRUE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts cancelRun: cancels any non-terminal run and stops its active fiber.
CancelRun ==
  /\ runStatus \notin Terminal
  /\ runStatus' = "cancelled" /\ fiberActive' = FALSE /\ stageRunning' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts remove under lifecycleLock: cancels active runs and removes fibers before deleting the pipeline.
DeletePipeline ==
  /\ ~pipelineDeleted
  /\ pipelineDeleted' = TRUE
  /\ IF Variant = "deleteLeavesRunning" \/ runStatus \in Terminal
       THEN UNCHANGED <<runStatus, fiberActive, stageRunning>>
       ELSE runStatus' = "cancelled" /\ fiberActive' = FALSE /\ stageRunning' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied>>

\* Process crash or restart at any step: active fiber dies, SQLite row survives intact.
Crash ==
  /\ crashes < MaxCrashes /\ ~pipelineDeleted /\ runStatus \notin Terminal /\ fiberActive
  /\ crashes' = crashes + 1 /\ fiberActive' = FALSE
  /\ UNCHANGED <<runStatus, stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts resumeActiveRuns on startup: relaunches queued or running rows without active fibers.
StartupResume ==
  /\ ~pipelineDeleted /\ ~fiberActive /\ runStatus \in {"queued", "running"}
  /\ fiberActive' = TRUE
  /\ UNCHANGED <<runStatus, stageIndex, baseTree, revisions, flagged, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

Next ==
  \/ StartQueued \/ BeginStage \/ RetryBaselineBug
  \/ AgentSucceeds \/ AgentHitsLimit \/ AgentFails
  \/ GatePasses \/ GateFailsEscalate \/ GateFailsHard
  \/ ProofClean \/ ProofFlagged
  \/ CheckpointAutoApprove \/ CheckpointPause
  \/ DecideApprove \/ DecideRevise \/ DecideAbort \/ StaleDecisionBug
  \/ LimitResume \/ CancelRun \/ DeletePipeline \/ Crash \/ StartupResume

Spec == Init /\ [][Next]_vars

\* Fairness for liveness: durable runner resumes after crashes and limit waits, stages finish,
\* and the operator eventually acts on paused checkpoints (approve, revise, or abort).
ProgressActions ==
  \/ StartQueued \/ BeginStage
  \/ AgentSucceeds \/ AgentFails
  \/ GatePasses \/ GateFailsEscalate \/ GateFailsHard
  \/ ProofClean \/ ProofFlagged
  \/ CheckpointAutoApprove \/ CheckpointPause
  \/ DecideApprove \/ DecideAbort
  \/ LimitResume \/ StartupResume

LiveSpec == Spec /\ WF_vars(ProgressActions)

-------------------------------------------------------------------------------
TypeOK ==
  /\ runStatus \in Statuses
  /\ stageIndex \in 0..4
  /\ baseTree \in BaseTrees
  /\ revisions \in 0..MaxRevisions
  /\ policy \in Policies
  /\ checkpointGen \in 0..(2 * (MaxRevisions + 1))
  /\ crashes \in 0..MaxCrashes
  /\ limits \in 0..MaxLimits
  /\ {fiberActive, flagged, gateFresh, proofClean, stageRunning,
      autoApproved, staleDecisionApplied, pipelineDeleted} \subseteq BOOLEAN

\* Every run status change is in the exported transition table.
TransitionsAreLegal == [][(<<runStatus, runStatus'>> \in Transitions) \/ (runStatus = runStatus')]_vars

\* Terminal runs never change status and leave no active fiber or open stage behind.
TerminalIsFinal == [][(runStatus \in Terminal) => runStatus' = runStatus]_vars
TerminalIsQuiet == runStatus \in Terminal => (~fiberActive /\ ~stageRunning)

\* Core thesis: autonomous checkpoint completion requires if_flagged policy, captured baseline,
\* fresh passing gate, clean proof, and zero unresolved flags.
AutoApproveRequiresCleanProof ==
  autoApproved => (policy = "if_flagged" /\ baseTree = "captured" /\ gateFresh /\ proofClean /\ ~flagged)

\* Once stage 0 starts or advances, an unavailable baseline can never silently shift to captured.
BaselineNeverShiftsAfterStageZero ==
  [][(stageIndex > 0 \/ stageRunning) /\ baseTree /= "captured" => baseTree' /= "captured"]_vars

\* Requesting revision at a checkpoint always rewinds to stage 0 (before gate and proof)
\* and clears prior gate/proof verification.
RevisionRewindsThroughGates ==
  [][(revisions' > revisions) => (stageIndex' = 0 /\ ~gateFresh' /\ ~proofClean')]_vars

\* Stale checkpoint decisions never take effect.
NoStaleDecisionApplied == ~staleDecisionApplied

\* Deleting a pipeline never leaves an active run or live fiber behind.
DeletedPipelineHasNoActiveRun ==
  pipelineDeleted => (runStatus \in Terminal /\ ~fiberActive)

RevisionsWithinLimit == revisions <= MaxRevisions

\* Liveness: every run eventually reaches a terminal state despite crashes, limits, and revisions.
RunEventuallyRests == <>(runStatus \in Terminal)

===============================================================================
