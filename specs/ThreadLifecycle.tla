------------------------------ MODULE ThreadLifecycle ------------------------------
(* One thread's place in the Inbox: Draft, Working, Ready, Snoozed, Settled, Archived, Deleted. The phase is derived from the row, as the sidebar does with selectSnoozedThreads in
   src/renderer/stores/threads.ts and inboxGroup in src/shared/threadStatus.ts. The actors are the developer, the
   agent and the sweep in src/main/services/Settle.ts. Each of the sweep's passes is one step here, and
   SettleRelease.tla models them step by step against sends, wakes and AgentRunner.release.

   stop and asked are thread.last_stop, written by Threads.ts and src/shared/threadLifecycle.ts. ThreadReports.tla
   checks that delivery to a project's coordinator takes only the steps of this module. *)
EXTENDS Naturals

VARIABLES
  status,  \* thread.status; running and awaiting_approval are busy per domain.ts isThreadBusy
  settled, \* thread.settled_at is set
  snoozed, \* thread.snoozed_until is in the future
  pinned,  \* thread.pinned_at is set
  stop,    \* why the last turn stopped or paused, or "none" while it runs or when there is nothing to say
  asked    \* Stop was pressed on the last turn; saved before the agent is told, and kept until the next turn starts

vars == <<status, settled, snoozed, pinned, stop, asked>>

Statuses == {"draft", "idle", "running", "awaiting_approval", "interrupted", "limited", "archived", "deleted"}
Stops == {"none", "finished", "failed", "limited", "interrupted", "stopped", "waiting"}
Phases == {"draft", "working", "ready", "snoozed", "settled", "archived", "deleted"}

Busy == status \in {"running", "awaiting_approval"}

\* Sidebar.tsx lists drafts and snoozed threads in their own sections, and inboxGroup splits the rest by rowState
\* and settled_at. A working row stays in Ready, dimmed, and the chart calls it Working.
Phase ==
  CASE status = "deleted" -> "deleted"
    [] status = "archived" -> "archived"
    [] status = "draft" -> "draft"
    [] status = "awaiting_approval" -> "ready"
    [] snoozed -> "snoozed"
    [] status = "running" -> "working"
    [] settled -> "settled"
    [] OTHER -> "ready"

\* The diagram. FlowIsLegal checks that no step leaves this set.
Edges ==
  { <<"draft", "working">>, <<"draft", "ready">>, <<"draft", "deleted">>,
    <<"working", "ready">>, <<"working", "snoozed">>,
    <<"ready", "working">>, <<"ready", "snoozed">>, <<"ready", "settled">>, <<"ready", "archived">>,
    <<"ready", "deleted">>,
    <<"snoozed", "ready">>, <<"snoozed", "working">>, <<"snoozed", "settled">>, <<"snoozed", "archived">>,
    <<"snoozed", "deleted">>,
    <<"settled", "ready">>, <<"settled", "working">>, <<"settled", "archived">>, <<"settled", "deleted">>,
    <<"archived", "ready">>, <<"archived", "working">>, <<"archived", "deleted">> }

\* The lifecycle state, derived from the status and the stored reason. Settled is beside it, not in it: a finished, failed,
\* limited or interrupted thread can each be settled or not.
State ==
  CASE status \in {"idle", "limited"} /\ stop # "none" -> stop
    [] status = "awaiting_approval" -> "waiting"
    [] OTHER -> status

\* The transition table. src/shared/threadLifecycle.ts holds the same pairs, and its test reads them from here.
\* TransitionsAreLegal checks that no step leaves this set.
Transitions ==
  { <<"draft", "idle">>, <<"draft", "running">>, <<"draft", "deleted">>,
    <<"running", "waiting">>, <<"running", "finished">>, <<"running", "failed">>, <<"running", "limited">>,
    <<"running", "stopped">>, <<"running", "interrupted">>,
    <<"waiting", "running">>, <<"waiting", "finished">>, <<"waiting", "failed">>, <<"waiting", "limited">>,
    <<"waiting", "stopped">>, <<"waiting", "interrupted">>,
    <<"idle", "running">>, <<"idle", "archived">>, <<"idle", "deleted">>,
    <<"finished", "running">>, <<"finished", "failed">>, <<"finished", "idle">>, <<"finished", "archived">>,
    <<"finished", "deleted">>,
    <<"failed", "running">>, <<"failed", "idle">>, <<"failed", "archived">>, <<"failed", "deleted">>,
    <<"stopped", "running">>, <<"stopped", "idle">>, <<"stopped", "archived">>, <<"stopped", "deleted">>,
    <<"limited", "running">>, <<"limited", "idle">>, <<"limited", "archived">>, <<"limited", "deleted">>,
    <<"interrupted", "running">>, <<"interrupted", "idle">>, <<"interrupted", "archived">>,
    <<"interrupted", "deleted">>,
    <<"archived", "running">>, <<"archived", "idle">>, <<"archived", "deleted">> }

Init ==
  /\ status = "draft" /\ settled = FALSE /\ snoozed = FALSE /\ pinned = FALSE
  /\ stop = "none" /\ asked = FALSE

\* AgentRunner.ts startTurn through Threads.ts write: startsWork clears settled_at, and the status change clears
\* snoozed_until.
StartWork(from) ==
  /\ status \in from
  /\ status' = "running" /\ settled' = FALSE /\ snoozed' = FALSE
  /\ stop' = "none" /\ asked' = FALSE
  /\ UNCHANGED pinned

\* Threads.ts promoteDraft, for a scheduled message and before the first turn's worktree is ready.
PromoteDraft ==
  /\ status = "draft"
  /\ status' = "idle"
  /\ UNCHANGED <<settled, snoozed, pinned, stop, asked>>

Send == StartWork({"draft", "idle", "interrupted", "limited"})

\* AgentRunner.ts startWake: the agent opens a turn by itself, for example when a background shell ends. The user did
\* not write, so a pressed Stop stays.
StartsItself ==
  /\ status \in {"idle", "interrupted", "limited"}
  /\ status' = "running" /\ settled' = FALSE /\ snoozed' = FALSE
  /\ stop' = "none"
  /\ UNCHANGED <<pinned, asked>>

\* rpc.ts threads.send unarchives an archived thread first.
SendToArchived == StartWork({"archived"})

\* Threads.ts remove. A running thread refuses from the row menu; a draft is discarded.
Delete ==
  /\ ~Busy /\ status # "deleted"
  /\ status' = "deleted"
  /\ UNCHANGED <<settled, snoozed, pinned, stop, asked>>

\* The row's Stop, threads.interrupt. The press is saved before provider.interrupt, which can take seconds.
PressStop ==
  /\ Busy /\ ~asked
  /\ asked' = TRUE
  /\ UNCHANGED <<status, settled, snoozed, pinned, stop>>

\* AgentRunner.ts liftStop: the user writes into a turn that the agent opened after Stop, also while that turn closes and
\* the row already rests. The code refuses this once Stop is pressed on that turn itself; the model allows it in any turn.
LiftStop ==
  /\ (Busy \/ (status \in {"idle", "limited"} /\ stop = "stopped")) /\ asked
  /\ asked' = FALSE
  /\ UNCHANGED <<status, settled, snoozed, pinned, stop>>

\* AgentRunner.ts startClaimed: Stop on a send whose turn never started. The next turn clears it. The turn before has
\* ended by then, so it cannot fail late.
StopBeforeStart ==
  /\ status \in {"draft", "idle", "interrupted", "limited"} /\ ~asked
  /\ asked' = TRUE
  /\ UNCHANGED <<status, settled, snoozed, pinned, stop>>

\* A turn that ends, however it ends, after Stop was pressed was stopped by hand.
Rest(to, why) ==
  /\ status' = to /\ snoozed' = FALSE
  /\ stop' = (IF asked THEN "stopped" ELSE why)
  /\ UNCHANGED <<settled, pinned, asked>>

\* turnState.ts step on turn_completed. A question from a background sub-agent can still be open.
TurnEnds == Busy /\ Rest("idle", "finished")

\* turnState.ts step on turn_failed. The agent can die while it waits for an answer.
TurnFails == Busy /\ Rest("idle", "failed")

\* The agent reports a failure after it completed the turn.
FailsLate == ~asked /\ status = "idle" /\ stop = "finished" /\ Rest("idle", "failed")

TurnLimited == Busy /\ Rest("limited", "limited")

\* A quit or crash cuts the turn: the turn's finish in AgentRunner.ts, or Threads.ts resetInterrupted at the next start.
Interrupted == Busy /\ Rest(IF asked THEN "idle" ELSE "interrupted", "interrupted")

\* AgentRunner.ts rewind, and moveToAccount for a limited thread.
BackToIdle ==
  /\ status \in {"idle", "limited", "interrupted"} /\ stop # "none"
  /\ status' = "idle" /\ stop' = "none" /\ snoozed' = FALSE
  /\ UNCHANGED <<settled, pinned, asked>>

AskApproval ==
  /\ status = "running"
  /\ status' = "awaiting_approval" /\ snoozed' = FALSE
  /\ stop' = "waiting"
  /\ UNCHANGED <<settled, pinned, asked>>

ResolveApproval ==
  /\ status = "awaiting_approval"
  /\ status' = "running" /\ stop' = "none"
  /\ UNCHANGED <<settled, snoozed, pinned, asked>>

\* Settle.ts settle through Threads.ts settle, which refuses a busy thread. Writing settled: true also clears the
\* pin and the snooze.
SettleByHand ==
  /\ status \in {"idle", "interrupted", "limited"} /\ ~settled
  /\ settled' = TRUE /\ snoozed' = FALSE /\ pinned' = FALSE
  /\ UNCHANGED <<status, stop, asked>>

\* Settle.ts settleIfDone (Threads.ts settleMerged) and settleIfIdle (Threads.ts settleIf) need canAutoSettle.
SweepSettles ==
  /\ status \in {"idle", "interrupted", "limited"} /\ ~settled /\ ~pinned
  /\ settled' = TRUE /\ snoozed' = FALSE
  /\ UNCHANGED <<status, pinned, stop, asked>>

\* Threads.ts unsettle.
Reopen ==
  /\ Phase = "settled"
  /\ settled' = FALSE
  /\ UNCHANGED <<status, snoozed, pinned, stop, asked>>

\* Threads.ts archiveIf, for the row's Archive and Settle.ts archiveIfSettledLong. A busy thread refuses with
\* ThreadBusyError.
Archive ==
  /\ status \in {"idle", "interrupted", "limited"}
  /\ status' = "archived" /\ stop' = "none"
  /\ UNCHANGED <<settled, snoozed, pinned, asked>>

\* Threads.ts unarchive clears settled_at and snoozed_until.
Unarchive ==
  /\ status = "archived"
  /\ status' = "idle" /\ settled' = FALSE /\ snoozed' = FALSE
  /\ stop' = "none"
  /\ UNCHANGED <<pinned, asked>>

\* The row's Snooze stays enabled during a turn. Threads.ts write clears snoozed_until on the next status change.
Snooze ==
  /\ Phase \in {"ready", "working"} /\ status \in {"idle", "interrupted", "limited", "running"}
  /\ snoozed' = TRUE
  /\ UNCHANGED <<status, settled, pinned, stop, asked>>

\* The snooze time passes, or the developer unsnoozes.
Wake ==
  /\ snoozed
  /\ snoozed' = FALSE
  /\ UNCHANGED <<status, settled, pinned, stop, asked>>

\* Threads.ts write: pinning a settled thread brings it back.
Pin ==
  /\ status \in {"idle", "interrupted", "limited", "running", "awaiting_approval"} /\ ~pinned
  /\ pinned' = TRUE /\ settled' = FALSE
  /\ UNCHANGED <<status, snoozed, stop, asked>>

Unpin ==
  /\ pinned
  /\ pinned' = FALSE
  /\ UNCHANGED <<status, settled, snoozed, stop, asked>>

Next ==
  \/ PromoteDraft \/ Send \/ StartsItself \/ SendToArchived \/ Delete
  \/ PressStop \/ LiftStop \/ StopBeforeStart \/ TurnEnds \/ TurnFails \/ FailsLate \/ TurnLimited \/ Interrupted
  \/ BackToIdle \/ AskApproval \/ ResolveApproval
  \/ SettleByHand \/ SweepSettles \/ Reopen \/ Archive \/ Unarchive
  \/ Snooze \/ Wake \/ Pin \/ Unpin

Spec == Init /\ [][Next]_vars

LiveSpec ==
  /\ Spec
  /\ WF_vars(TurnEnds)
  /\ WF_vars(ResolveApproval)

TypeOK ==
  /\ status \in Statuses
  /\ {settled, snoozed, pinned, asked} \subseteq BOOLEAN
  /\ stop \in Stops
  /\ Phase \in Phases

\* A working thread is never Settled, and a question ends any snooze.
BusyIsNeverParked == (Busy => ~settled) /\ (status = "awaiting_approval" => ~snoozed)

\* A question and a usage limit stay in Ready unless the developer settled the limited thread by hand.
QuestionsStayVisible == status = "awaiting_approval" => Phase = "ready"

\* Pinning means keep this here: nothing settles a pinned thread, and settling by hand removes the pin.
PinnedIsNeverSettled == pinned => ~settled

\* A draft has no turn to rest from.
DraftsHaveNoHistory == status = "draft" => ~settled /\ ~snoozed

\* The stop reason never contradicts the status, so no reader has to choose between them.
StopFitsStatus ==
  CASE status \in {"draft", "running", "archived"} -> stop = "none"
    [] status = "awaiting_approval" -> stop = "waiting"
    [] status = "interrupted" -> stop = "interrupted"
    [] status = "limited" -> stop \in {"limited", "stopped"}
    [] status = "idle" -> stop \in {"none", "finished", "failed", "stopped"}
    [] OTHER -> TRUE

TransitionsAreLegal == [][(<<State, State'>> \in Transitions) \/ (State = State')]_vars

\* A turn on which Stop was pressed never rests as anything but stopped, across a crash too.
StopSticks == [][Busy /\ asked /\ ~Busy' => stop' = "stopped"]_vars

\* Every Phase change is an edge of the diagram.
FlowIsLegal == [][(<<Phase, Phase'>> \in Edges) \/ (Phase = Phase')]_vars

DeletedIsFinal == [][status = "deleted" => status' = "deleted"]_vars

\* Every turn hands back to the developer, whatever the sweep and the other actors do.
TurnsHandBack == Busy ~> ~Busy

=============================================================================
