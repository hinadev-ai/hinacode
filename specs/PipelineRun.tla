------------------------------ MODULE PipelineRun ------------------------------
(* Durable multi-stage pipeline execution in src/main/services/pipelines/Pipelines.ts.

   Models a four-stage assembly line (0 = agent, 1 = gate, 2 = proof, 3 = checkpoint, 4 = done)
   persisted in SQLite across crashes, startup recovery, usage-limit waits (persisted reset
   deadline freshness "none" | "future" | "elapsed", time elapsing while down, and the in-memory
   autoResumedLimit guard), pinned checkpoint decisions, revision rewinds, cancellation, and
   pipeline deletion.

   Variant = "design" is the code, and every other value breaks one guard to prove its invariant
   or liveness property has teeth. *)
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
  hasGate,              \* pipeline definition includes a gate stage before checkpoint
  hasProof,             \* pipeline definition includes a proof stage before checkpoint
  gateFresh,            \* a passing gate ran after the latest agent edit
  proofClean,           \* the latest proof stage passed with captured baseTree and fresh passing gate
  policy,               \* checkpoint policy: "if_flagged" or "always"
  checkpointGen,        \* monotonic stageRunId counter for awaiting_decision pauses at stage 3
  stageRunning,         \* an open pipeline_stage_run row with status = 'running'
  crashes,              \* crash counter (bounded by MaxCrashes)
  limits,               \* usage-limit wait counter (bounded by MaxLimits)
  autoResumeUsed,       \* executeAgentStage local autoResumedLimit flag (in-memory; resets on restart/manual resume)
  limitDeadline,        \* persisted thread.usage_limit.reset.at freshness: "none", "future", or "elapsed"
  limitCanUseNow,       \* whether waitForLimitReset can auto-resume this wait in the current lifecycle
  limitTimerArmed,      \* waitForLimitReset timer is armed in the active fiber
  autoApproved,         \* run completed via checkpoint auto_approved
  staleDecisionApplied, \* a decision carrying a stale stageRunId modified the run
  pipelineDeleted       \* pipeline row was deleted via Pipelines.remove

vars == <<
  runStatus, stageIndex, fiberActive, baseTree, revisions, flagged, hasGate, hasProof,
  gateFresh, proofClean, policy, checkpointGen, stageRunning, crashes,
  limits, autoResumeUsed, limitDeadline, limitCanUseNow, limitTimerArmed,
  autoApproved, staleDecisionApplied, pipelineDeleted
>>

Statuses == {"queued", "running", "awaiting_decision", "waiting_limit", "completed", "failed", "cancelled"}
Terminal == {"completed", "failed", "cancelled"}
BaseTrees == {"none", "captured", "unavailable"}
Policies == {"if_flagged", "always"}
LimitDeadlines == {"none", "future", "elapsed"}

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
  /\ hasGate \in BOOLEAN
  /\ hasProof \in BOOLEAN
  /\ gateFresh = FALSE
  /\ proofClean = FALSE
  /\ policy \in Policies
  /\ checkpointGen = 0
  /\ stageRunning = FALSE
  /\ crashes = 0
  /\ limits = 0
  /\ autoResumeUsed = FALSE
  /\ limitDeadline = "none"
  /\ limitCanUseNow = FALSE
  /\ limitTimerArmed = FALSE
  /\ autoApproved = FALSE
  /\ staleDecisionApplied = FALSE
  /\ pipelineDeleted = FALSE

\* Pipelines.ts runLoop + ensureWorkspaceReady + captureBaseTree: queued -> running with CAS guard,
\* capturing the pre-stage baseline tree once before stage 0.
StartQueued ==
  /\ fiberActive /\ runStatus = "queued"
  /\ runStatus' = "running"
  /\ \E bt \in {"captured", "unavailable"} : baseTree' = IF baseTree = "none" THEN bt ELSE baseTree
  /\ UNCHANGED <<stageIndex, fiberActive, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoResumeUsed, limitDeadline,
                 limitCanUseNow, limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts startOrAdoptStageRun: atomically checks parent run status before opening a stage row.
BeginStage ==
  /\ fiberActive /\ runStatus = "running" /\ ~stageRunning /\ stageIndex < 4
  /\ stageRunning' = TRUE
  /\ \E bt \in {"captured", "unavailable"} :
       baseTree' = IF baseTree = "none" /\ stageIndex = 0 THEN bt
                   ELSE IF baseTree = "none" THEN "unavailable"
                   ELSE baseTree
  /\ UNCHANGED <<runStatus, stageIndex, fiberActive, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow,
                 limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Intentional bug variant: retrying baseline capture after stage 0 has already started shifts the baseline.
RetryBaselineBug ==
  /\ Variant = "retryBaseline"
  /\ fiberActive /\ runStatus = "running" /\ (stageIndex > 0 \/ stageRunning) /\ baseTree = "unavailable"
  /\ baseTree' = "captured"
  /\ UNCHANGED <<runStatus, stageIndex, fiberActive, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoResumeUsed, limitDeadline,
                 limitCanUseNow, limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeAgentStage -> commitStageTransition(advance): agent completes and invalidates prior gates/proof.
AgentSucceeds ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 0
  /\ stageRunning' = FALSE
  /\ stageIndex' = IF hasGate THEN 1 ELSE IF hasProof THEN 2 ELSE 3
  /\ gateFresh' = FALSE /\ proofClean' = FALSE
  /\ autoResumeUsed' = FALSE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, flagged, hasGate, hasProof, policy,
                 checkpointGen, crashes, limits, limitDeadline, limitCanUseNow, limitTimerArmed,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeAgentStage -> waitForLimitReset(allowImmediateRecovery = false):
\* on a live turn, waitForLimitReset arms a timer only when the provider supplied a "future" deadline
\* AND autoResumedLimit is still FALSE. An "elapsed" deadline, "none", or a second limit in the same
\* invocation parks cleanly (limitCanUseNow = FALSE) without spinning, while the persisted deadline
\* freshness stays on the thread row for startup recovery.
AgentHitsLimit ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 0 /\ limits < MaxLimits
  /\ \E dl \in LimitDeadlines :
       LET eligible == dl = "future" /\ ~autoResumeUsed
       IN /\ runStatus' = "waiting_limit"
          /\ limitDeadline' = dl
          /\ limitCanUseNow' = eligible
          /\ limitTimerArmed' = eligible
          /\ fiberActive' = eligible
          /\ limits' = limits + 1
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, autoResumeUsed,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeAgentStage -> commitStageTransition(fail): agent turn errored.
AgentFails ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 0
  /\ runStatus' = "failed" /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ autoResumeUsed' = FALSE /\ limitDeadline' = "none" /\ limitCanUseNow' = FALSE /\ limitTimerArmed' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeGateStage -> commitStageTransition(advance): deterministic gate exited 0.
GatePasses ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 1 /\ hasGate
  /\ stageRunning' = FALSE /\ stageIndex' = (IF hasProof THEN 2 ELSE 3) /\ gateFresh' = TRUE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, flagged, hasGate, hasProof, proofClean, policy,
                 checkpointGen, crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow,
                 limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeGateStage -> commitStageTransition(advance, flagged):
\* with a downstream checkpoint at stage 3, onFail = "checkpoint" flags the gate and advances to proof or checkpoint.
GateFailsEscalate ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 1 /\ hasGate
  /\ stageRunning' = FALSE /\ stageIndex' = (IF hasProof THEN 2 ELSE 3)
  /\ flagged' = TRUE /\ gateFresh' = FALSE /\ proofClean' = FALSE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, hasGate, hasProof, policy, checkpointGen,
                 crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow, limitTimerArmed,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeGateStage -> commitStageTransition(fail): gate failed with onFail = "fail".
GateFailsHard ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 1 /\ hasGate
  /\ runStatus' = "failed" /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ autoResumeUsed' = FALSE /\ limitDeadline' = "none" /\ limitCanUseNow' = FALSE /\ limitTimerArmed' = FALSE
  /\ gateFresh' = FALSE /\ proofClean' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, policy, checkpointGen,
                 crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeProofStage -> commitStageTransition(advance, passed):
\* requires a valid pre-stage baseline and a fresh passing gate after the latest agent turn.
ProofClean ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 2 /\ hasProof
  /\ baseTree = "captured" /\ gateFresh
  /\ stageRunning' = FALSE /\ stageIndex' = 3 /\ proofClean' = TRUE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, policy,
                 checkpointGen, crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow,
                 limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeProofStage -> commitStageTransition(advance, flagged):
\* missing/unavailable baseline, failed snapshot, custom capture command, failed gate, or file-limit violation flags the run.
ProofFlagged ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 2 /\ hasProof
  /\ stageRunning' = FALSE /\ stageIndex' = 3 /\ flagged' = TRUE /\ proofClean' = FALSE
  /\ UNCHANGED <<runStatus, fiberActive, baseTree, revisions, hasGate, hasProof, gateFresh, policy,
                 checkpointGen, crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow,
                 limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeCheckpointStage -> commitStageTransition(advance, auto_approved):
\* completes autonomously only when policy is if_flagged, baseline is captured, gate is fresh,
\* proof is clean, and no flags exist.
CheckpointAutoApprove ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 3
  /\ policy = "if_flagged"
  /\ (Variant = "skipFlagCheck" \/ (baseTree = "captured" /\ gateFresh /\ proofClean /\ ~flagged))
  /\ runStatus' = "completed" /\ stageIndex' = 4 /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ autoApproved' = TRUE
  /\ UNCHANGED <<baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy, checkpointGen,
                 crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow, limitTimerArmed,
                 staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts executeCheckpointStage -> commitStageTransition(pause, awaiting_decision):
\* pauses for operator decision when policy is always, run is flagged, or required evidence is missing.
CheckpointPause ==
  /\ fiberActive /\ runStatus = "running" /\ stageRunning /\ stageIndex = 3
  /\ (policy = "always" \/ flagged \/ baseTree /= "captured" \/ ~gateFresh \/ ~proofClean)
  /\ runStatus' = "awaiting_decision" /\ stageRunning' = FALSE /\ fiberActive' = FALSE
  /\ checkpointGen' = checkpointGen + 1
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow, limitTimerArmed,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide(approve) pinned to current stageRunId at checkpoint stage 3: completes the run.
DecideApprove ==
  /\ runStatus = "awaiting_decision" /\ stageIndex = 3 /\ checkpointGen > 0
  /\ runStatus' = "completed" /\ stageIndex' = 4 /\ fiberActive' = FALSE
  /\ UNCHANGED <<baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy, checkpointGen,
                 stageRunning, crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow,
                 limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide(revise) pinned to current stageRunId: rewinds to stage 0 (agent) and clears downstream state.
DecideRevise ==
  /\ runStatus = "awaiting_decision" /\ stageIndex = 3 /\ checkpointGen > 0 /\ revisions < MaxRevisions
  /\ runStatus' = "running" /\ stageIndex' = 0 /\ revisions' = revisions + 1
  /\ flagged' = FALSE /\ gateFresh' = FALSE /\ proofClean' = FALSE /\ fiberActive' = TRUE
  /\ autoResumeUsed' = FALSE
  /\ UNCHANGED <<baseTree, hasGate, hasProof, policy, checkpointGen, stageRunning, crashes, limits, limitDeadline,
                 limitCanUseNow, limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide(abort) pinned to current stageRunId: cancels the paused run.
DecideAbort ==
  /\ runStatus = "awaiting_decision" /\ stageIndex = 3 /\ checkpointGen > 0
  /\ runStatus' = "cancelled" /\ fiberActive' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoResumeUsed, limitDeadline,
                 limitCanUseNow, limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts decide with a stale stageRunId from an earlier checkpoint: rejected in design; succeeds in unpinnedDecision.
StaleDecisionBug ==
  /\ Variant = "unpinnedDecision"
  /\ runStatus = "awaiting_decision" /\ checkpointGen > 1
  /\ staleDecisionApplied' = TRUE
  /\ runStatus' = "completed" /\ stageIndex' = 4 /\ fiberActive' = FALSE
  /\ UNCHANGED <<baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy, checkpointGen,
                 stageRunning, crashes, limits, autoResumeUsed, limitDeadline, limitCanUseNow,
                 limitTimerArmed, autoApproved, pipelineDeleted>>

\* Wall-clock time passes while the process is down (or before timer rearm), turning a "future" deadline into "elapsed".
DeadlineElapses ==
  /\ runStatus = "waiting_limit" /\ limitDeadline = "future" /\ ~limitTimerArmed
  /\ limitDeadline' = "elapsed"
  /\ UNCHANGED <<runStatus, stageIndex, fiberActive, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoResumeUsed, limitCanUseNow, limitTimerArmed,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts waitForLimitReset on startup recovery when the persisted reset deadline is still "future":
\* matches status IN ('running', 'waiting_limit') and rearms the sleep timer.
\* Broken variant misses waiting_limit rows and parks the fiber.
RearmLimitTimer ==
  /\ fiberActive /\ runStatus = "waiting_limit" /\ limitCanUseNow /\ limitDeadline = "future" /\ ~limitTimerArmed
  /\ IF Variant = "breakLimitRecovery"
       THEN fiberActive' = FALSE /\ UNCHANGED limitTimerArmed
       ELSE limitTimerArmed' = TRUE /\ UNCHANGED fiberActive
  /\ UNCHANGED <<runStatus, stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoResumeUsed, limitDeadline,
                 limitCanUseNow, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts waitForLimitReset on startup recovery when the persisted reset deadline is "elapsed":
\* allowImmediateRecovery = TRUE immediately claims waiting_limit -> running and marks autoResumeUsed = TRUE.
RecoverElapsedLimit ==
  /\ Variant /= "breakLimitRecovery"
  /\ fiberActive /\ runStatus = "waiting_limit" /\ limitCanUseNow /\ limitDeadline = "elapsed"
  /\ ~limitTimerArmed /\ ~pipelineDeleted
  /\ runStatus' = "running" /\ limitDeadline' = "none" /\ limitCanUseNow' = FALSE /\ autoResumeUsed' = TRUE
  /\ UNCHANGED <<stageIndex, fiberActive, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, limitTimerArmed,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts waitForLimitReset when the wait is not eligible for automatic resume in this lifecycle:
\* fiber parks cleanly without spinning until the operator calls resumeRun or cancelRun (or a restart recovers it).
ParkManualLimit ==
  /\ fiberActive /\ runStatus = "waiting_limit" /\ ~limitCanUseNow /\ ~limitTimerArmed
  /\ fiberActive' = FALSE
  /\ UNCHANGED <<runStatus, stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoResumeUsed, limitDeadline,
                 limitCanUseNow, limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts waitForLimitReset timer fires: transitions waiting_limit -> running and marks autoResumeUsed = TRUE.
LimitTimerFires ==
  /\ fiberActive /\ runStatus = "waiting_limit" /\ limitTimerArmed /\ ~pipelineDeleted
  /\ runStatus' = "running" /\ limitDeadline' = "none" /\ limitCanUseNow' = FALSE
  /\ limitTimerArmed' = FALSE /\ autoResumeUsed' = TRUE
  /\ UNCHANGED <<stageIndex, fiberActive, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts resumeRun: operator manually resumes a waiting_limit run (fresh executeAgentStage resets autoResumeUsed).
ManualResume ==
  /\ ~pipelineDeleted /\ runStatus = "waiting_limit"
  /\ runStatus' = "running" /\ fiberActive' = TRUE
  /\ autoResumeUsed' = FALSE /\ limitDeadline' = "none" /\ limitCanUseNow' = FALSE /\ limitTimerArmed' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts cancelRun: cancels any non-terminal run, closes open stage rows, and disarms thread limit reset
\* in the same transaction.
CancelRun ==
  /\ runStatus \notin Terminal
  /\ runStatus' = "cancelled" /\ fiberActive' = FALSE /\ stageRunning' = FALSE
  /\ autoResumeUsed' = FALSE /\ limitDeadline' = "none" /\ limitCanUseNow' = FALSE /\ limitTimerArmed' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts remove under lifecycleLock: cancels active runs, closes open stage rows, disarms resets, and stops fibers.
DeletePipeline ==
  /\ ~pipelineDeleted
  /\ pipelineDeleted' = TRUE
  /\ IF Variant = "deleteLeavesRunning" \/ runStatus \in Terminal
       THEN UNCHANGED <<runStatus, fiberActive, stageRunning, autoResumeUsed,
                        limitDeadline, limitCanUseNow, limitTimerArmed>>
       ELSE /\ runStatus' = "cancelled" /\ fiberActive' = FALSE /\ stageRunning' = FALSE
            /\ autoResumeUsed' = FALSE /\ limitDeadline' = "none"
            /\ limitCanUseNow' = FALSE /\ limitTimerArmed' = FALSE
  /\ UNCHANGED <<stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, crashes, limits, autoApproved, staleDecisionApplied>>

\* Process crash or restart at any step: active fiber, in-memory timers, and local autoResumeUsed reset;
\* SQLite row and persisted thread reset deadline freshness survive, and startup recovery can use any persisted deadline.
Crash ==
  /\ crashes < MaxCrashes /\ ~pipelineDeleted /\ runStatus \notin Terminal
  /\ (fiberActive \/ (runStatus = "waiting_limit" /\ limitDeadline /= "none" /\ ~limitCanUseNow))
  /\ crashes' = crashes + 1 /\ fiberActive' = FALSE /\ limitTimerArmed' = FALSE /\ autoResumeUsed' = FALSE
  /\ limitCanUseNow' = (runStatus = "waiting_limit" /\ limitDeadline /= "none")
  /\ UNCHANGED <<runStatus, stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, limits, limitDeadline,
                 autoApproved, staleDecisionApplied, pipelineDeleted>>

\* Pipelines.ts resumeActiveRuns on startup: relaunches queued, running, and eligible waiting_limit rows.
StartupResume ==
  /\ ~pipelineDeleted /\ ~fiberActive /\ runStatus \in {"queued", "running", "waiting_limit"}
  /\ (runStatus /= "waiting_limit" \/ limitCanUseNow)
  /\ fiberActive' = TRUE
  /\ UNCHANGED <<runStatus, stageIndex, baseTree, revisions, flagged, hasGate, hasProof, gateFresh, proofClean, policy,
                 checkpointGen, stageRunning, crashes, limits, autoResumeUsed, limitDeadline,
                 limitCanUseNow, limitTimerArmed, autoApproved, staleDecisionApplied, pipelineDeleted>>

Next ==
  \/ StartQueued \/ BeginStage \/ RetryBaselineBug
  \/ AgentSucceeds \/ AgentHitsLimit \/ AgentFails
  \/ GatePasses \/ GateFailsEscalate \/ GateFailsHard
  \/ ProofClean \/ ProofFlagged
  \/ CheckpointAutoApprove \/ CheckpointPause
  \/ DecideApprove \/ DecideRevise \/ DecideAbort \/ StaleDecisionBug
  \/ DeadlineElapses \/ RearmLimitTimer \/ RecoverElapsedLimit \/ ParkManualLimit \/ LimitTimerFires \/ ManualResume
  \/ CancelRun \/ DeletePipeline \/ Crash \/ StartupResume

Spec == Init /\ [][Next]_vars

\* Fairness for liveness: durable runner recovers after crashes and rearms/fires eligible limit timers
\* WITHOUT relying on ManualResume, stages finish, and operator eventually decides paused checkpoints.
ProgressActions ==
  \/ StartQueued \/ BeginStage
  \/ AgentSucceeds \/ AgentFails
  \/ GatePasses \/ GateFailsEscalate \/ GateFailsHard
  \/ ProofClean \/ ProofFlagged
  \/ CheckpointAutoApprove \/ CheckpointPause
  \/ DecideApprove \/ DecideAbort
  \/ RearmLimitTimer \/ RecoverElapsedLimit \/ LimitTimerFires \/ StartupResume

LiveSpec == Spec /\ WF_vars(ProgressActions)

-------------------------------------------------------------------------------
TypeOK ==
  /\ runStatus \in Statuses
  /\ stageIndex \in 0..4
  /\ baseTree \in BaseTrees
  /\ revisions \in 0..MaxRevisions
  /\ policy \in Policies
  /\ checkpointGen \in 0..(MaxRevisions + 1)
  /\ crashes \in 0..MaxCrashes
  /\ limits \in 0..MaxLimits
  /\ limitDeadline \in LimitDeadlines
  /\ {fiberActive, flagged, hasGate, hasProof, gateFresh, proofClean, stageRunning,
      autoResumeUsed, limitCanUseNow, limitTimerArmed,
      autoApproved, staleDecisionApplied, pipelineDeleted} \subseteq BOOLEAN

\* Every run status change is in the exported transition table.
TransitionsAreLegal == [][(<<runStatus, runStatus'>> \in Transitions) \/ (runStatus = runStatus')]_vars

\* Terminal runs never change status and leave no active fiber, open stage, or timer behind.
TerminalIsFinal == [][(runStatus \in Terminal) => runStatus' = runStatus]_vars
TerminalIsQuiet == runStatus \in Terminal => (~fiberActive /\ ~stageRunning /\ ~limitTimerArmed)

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

\* Liveness: every run eventually reaches a terminal state or parks on a manual-only usage limit.
RunEventuallyRests == <>(runStatus \in Terminal \/ (runStatus = "waiting_limit" /\ ~limitCanUseNow))

\* Stronger liveness: EVERY eligible waiting_limit state eventually exits waiting_limit, even after
\* an earlier manual wait was resumed by the operator or recovered after restart.
EligibleLimitAlwaysProgresses ==
  (runStatus = "waiting_limit" /\ limitCanUseNow) ~> (runStatus /= "waiting_limit")

===============================================================================
