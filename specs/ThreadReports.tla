------------------------------- MODULE ThreadReports -------------------------------
(* How a project's coordinator hears that its threads stopped. The design is in
   docs/features/2026-12-25-thread-lifecycle.md. The thread's row is the only record of a stop: its status, the reason
   and a number that grows with every stop. An announcement only says "look again", so losing one loses nothing.
   ProjectWorkers.ts looks at the rows, saves which stops it is about to report under one message id, sends the
   message, and marks it sent.

   Variant = "design" is the code. Every other value breaks one rule of it, to prove that the property guarding it can
   fail. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Workers,      \* threads the coordinator started
  Remote,       \* the ones that run on another machine
  Variant,
  MaxTurns,     \* turns, questions and messages that lift a Stop, per worker
  MaxRestarts,  \* quits and crashes, on either machine
  MaxHolds,     \* times the user archives the project
  MaxDrops,     \* times the link to the other machine drops
  MaxChats      \* messages the user sends the coordinator, or limits it hits

VARIABLES
  row,       \* the thread's row on the machine that runs it
  turns,
  up,        \* this machine's app runs
  restarts,
  poke,      \* in memory: something changed, look at the rows
  phase,     \* in memory: where the sweep is; a crash forgets it
  coord,     \* the coordinator's conversation; "limited" also stands for one that waits for the user
  chats,
  archived,
  holds,
  told,      \* stored: the number of the last stop claimed for a report, per thread
  batch,     \* stored: the claimed report that is not marked sent
  sent,      \* stored: the transcript holds the message of this claimed report
  heard,     \* for the properties: the number of the last stop the transcript reports, per thread
  cuts,      \* for the properties: the restarts whose threads the transcript lists
  broken,    \* for the properties: the rules that a sent message broke
  link,      \* connected to the other machine
  drops,
  kept,      \* the last list the other machine answered with
  older      \* an earlier one

thread == <<row, turns>>
app == <<up, restarts>>
chat == <<coord, chats>>
hold == <<archived, holds>>
msgs == <<sent, heard, cuts, broken>>
net == <<link, drops, kept, older>>
vars == <<row, turns, up, restarts, poke, phase, coord, chats, archived, holds, told, batch, sent, heard, cuts,
          broken, link, drops, kept, older>>

Local == Workers \ Remote
NoBatch == {}

\* byUser and cut are for the properties only: Stop was pressed on that turn, and which restart cut it.
Rows == [status: {"idle", "running", "awaiting_approval", "limited", "interrupted"},
         stop: {"none", "finished", "failed", "limited", "interrupted", "stopped", "waiting"},
         asked: BOOLEAN, settled: BOOLEAN, seq: Nat, byUser: BOOLEAN, cut: Nat]

Fresh == [status |-> "idle", stop |-> "none", asked |-> FALSE, settled |-> FALSE, seq |-> 0, byUser |-> FALSE,
          cut |-> 0]

Init ==
  /\ row = [w \in Workers |-> Fresh] /\ turns = [w \in Workers |-> 0]
  /\ up = TRUE /\ restarts = 0 /\ poke = FALSE /\ phase = "rest"
  /\ coord = "idle" /\ chats = 0 /\ archived = FALSE /\ holds = 0
  /\ told = [w \in Workers |-> 0] /\ batch = NoBatch /\ sent = NoBatch
  /\ heard = [w \in Workers |-> 0] /\ cuts = {} /\ broken = {}
  /\ link = TRUE /\ drops = 0
  /\ kept = [w \in Workers |-> Fresh] /\ older = [w \in Workers |-> Fresh]

Lifecycle(w) == INSTANCE ThreadLifecycle
  WITH status <- row[w].status, settled <- row[w].settled, snoozed <- FALSE, pinned <- FALSE,
       stop <- row[w].stop, asked <- row[w].asked

Busy(r) == r.status \in {"running", "awaiting_approval"}
Runs(w) == w \in Remote \/ up

-----------------------------------------------------------------------------
(* The threads. Threads.ts write: one UPDATE stores the status, the reason and the next number, then announces. *)

Announce(w) == poke' = (poke \/ (up /\ (w \in Local \/ link)))

Put(w, r) ==
  /\ row' = [row EXCEPT ![w] = r]
  /\ Announce(w)

Stopped(r, status, why, cut, step) ==
  [r EXCEPT !.status = status, !.stop = IF r.asked THEN "stopped" ELSE why, !.seq = r.seq + step, !.cut = cut]

\* threadLifecycle.ts nextStop: a turn the agent opened under an old Stop keeps that Stop's number.
Steps(r) == IF r.asked THEN {0, 1} ELSE {1}

ThreadOnly == UNCHANGED <<app, phase, chat, hold, told, batch, msgs, net>>

\* AgentRunner.ts startTurn.
StartTurn(w) ==
  /\ Runs(w) /\ ~Busy(row[w]) /\ turns[w] < MaxTurns
  /\ turns' = [turns EXCEPT ![w] = @ + 1]
  /\ Put(w, [row[w] EXCEPT !.status = "running", !.stop = "none", !.asked = FALSE, !.settled = FALSE,
                           !.byUser = FALSE, !.cut = 0])
  /\ ThreadOnly

\* AgentRunner.ts startWake.
StartsItself(w) ==
  /\ Runs(w) /\ ~Busy(row[w]) /\ turns[w] < MaxTurns
  /\ turns' = [turns EXCEPT ![w] = @ + 1]
  /\ \E step \in IF row[w].asked THEN {0, 1} ELSE {0} :
       Put(w, [row[w] EXCEPT !.status = "running", !.stop = "none", !.settled = FALSE, !.cut = 0, !.seq = @ + step])
  /\ ThreadOnly

Finish(w) ==
  /\ Runs(w) /\ Busy(row[w])
  /\ \E step \in Steps(row[w]) : Put(w, Stopped(row[w], "idle", "finished", 0, step))
  /\ UNCHANGED turns /\ ThreadOnly

Fail(w) ==
  /\ Runs(w) /\ Busy(row[w])
  /\ \E step \in Steps(row[w]) : Put(w, Stopped(row[w], "idle", "failed", 0, step))
  /\ UNCHANGED turns /\ ThreadOnly

HitLimit(w) ==
  /\ Runs(w) /\ Busy(row[w])
  /\ \E step \in Steps(row[w]) : Put(w, Stopped(row[w], "limited", "limited", 0, step))
  /\ UNCHANGED turns /\ ThreadOnly

Ask(w) ==
  /\ Runs(w) /\ row[w].status = "running" /\ turns[w] < MaxTurns
  /\ turns' = [turns EXCEPT ![w] = @ + 1]
  /\ Put(w, [row[w] EXCEPT !.status = "awaiting_approval", !.stop = "waiting",
                           !.seq = IF row[w].asked THEN @ ELSE @ + 1])
  /\ ThreadOnly

Answer(w) ==
  /\ Runs(w) /\ row[w].status = "awaiting_approval" /\ ~row[w].asked
  /\ Put(w, [row[w] EXCEPT !.status = "running", !.stop = "none"])
  /\ UNCHANGED turns /\ ThreadOnly

\* AgentRunner.ts interrupt. The turn ends later, through Finish or Fail, or is cut by a restart first.
PressStop(w) ==
  /\ Runs(w) /\ Busy(row[w]) /\ ~row[w].asked
  /\ row' = [row EXCEPT ![w].asked = TRUE, ![w].byUser = TRUE]
  /\ UNCHANGED <<turns, poke>> /\ ThreadOnly

\* AgentRunner.ts liftStop. The user writes into the turn, so it counts as wanted again. A thread that waits gets a new
\* number, because Stop can have dropped the claim that held the old one. The turn can be closing, with the row at rest.
LiftStop(w) ==
  /\ Runs(w) /\ (Busy(row[w]) \/ (row[w].status \in {"idle", "limited"} /\ row[w].stop = "stopped")) /\ row[w].asked /\ turns[w] < MaxTurns
  /\ turns' = [turns EXCEPT ![w] = @ + 1]
  /\ Put(w, [row[w] EXCEPT !.asked = FALSE, !.byUser = FALSE,
                           !.seq = IF row[w].stop = "waiting" THEN @ + 1 ELSE @])
  /\ ThreadOnly

\* AgentRunner.ts releaseSend. Stop on a send whose turn never started. What the turn before did is still told when it
\* finished, and stays quiet otherwise, because the report would invite the coordinator to go on.
StopBeforeStart(w) ==
  /\ Runs(w) /\ ~Busy(row[w]) /\ ~row[w].asked
  /\ row' = [row EXCEPT ![w].asked = TRUE, ![w].byUser = row[w].stop # "finished"]
  /\ UNCHANGED <<turns, poke>> /\ ThreadOnly

\* Threads.ts settle.
Settle(w) ==
  /\ Runs(w) /\ ~Busy(row[w]) /\ row[w].stop # "none" /\ ~row[w].settled
  /\ Put(w, [row[w] EXCEPT !.settled = TRUE])
  /\ UNCHANGED turns /\ ThreadOnly

-----------------------------------------------------------------------------
(* Restarts. *)

\* Threads.ts resetInterrupted, and the turn's finish in AgentRunner.ts on a graceful quit, which can keep the number of
\* an old Stop.
Cut(r, id, step) ==
  IF Busy(r)
  THEN Stopped(r, IF r.asked THEN "idle" ELSE "interrupted", "interrupted", id, IF r.asked THEN step ELSE 1)
  ELSE r

CutLocal(id, step) ==
  [w \in Workers |->
    IF w \in Remote THEN row[w]
    ELSE IF Variant = "marksIdle" /\ ~Busy(row[w])
      THEN [row[w] EXCEPT !.status = "interrupted", !.stop = "interrupted", !.seq = @ + 1]
    ELSE Cut(row[w], id, step)]

ForgetsMemory == poke' = FALSE /\ phase' = "rest"

\* kill -9, power loss. The rows stay as they were.
Crash ==
  /\ up /\ restarts < MaxRestarts
  /\ up' = FALSE /\ restarts' = restarts + 1
  /\ row' = IF Variant = "stopInMemory" THEN [w \in Workers |-> IF w \in Remote THEN row[w]
                                                       ELSE [row[w] EXCEPT !.asked = FALSE]] ELSE row
  /\ batch' = IF Variant = "claimInMemory" THEN NoBatch ELSE batch
  /\ ForgetsMemory
  /\ UNCHANGED <<turns, chat, hold, told, msgs, net>>

\* The consumers close before the turns are cut, so nothing is sent on the way out.
Quit ==
  /\ up /\ restarts < MaxRestarts
  /\ up' = FALSE /\ restarts' = restarts + 1
  /\ \E step \in {0, 1} : row' = CutLocal(restarts + 1, step)
  /\ coord' = IF coord = "running" THEN "interrupted" ELSE coord
  /\ batch' = IF Variant = "claimInMemory" THEN NoBatch ELSE batch
  /\ ForgetsMemory
  /\ UNCHANGED <<turns, chats, hold, told, msgs, net>>

Start ==
  /\ ~up
  /\ up' = TRUE
  /\ row' = CutLocal(restarts, 1)
  /\ coord' = IF coord = "running" THEN "interrupted" ELSE coord
  /\ poke' = (Variant # "noSweepAtStart")
  /\ UNCHANGED <<turns, restarts, phase, chats, hold, told, batch, msgs, net>>

\* The other machine restarts, which cuts all its turns and drops the link.
RemoteRestart ==
  /\ restarts < MaxRestarts /\ \E w \in Remote : Busy(row[w])
  /\ restarts' = restarts + 1
  /\ \E step \in {0, 1} :
       row' = [w \in Workers |-> IF w \in Remote THEN Cut(row[w], restarts + 1, step) ELSE row[w]]
  /\ link' = FALSE
  /\ UNCHANGED <<turns, up, poke, phase, chat, hold, told, batch, msgs, drops, kept, older>>

-----------------------------------------------------------------------------
(* The coordinator, the project and the link. *)

Around == UNCHANGED <<thread, app, phase, told, batch, msgs>>

UserWrites ==
  /\ up /\ chats < MaxChats /\ coord \in {"idle", "interrupted", "limited", "stopped"}
  /\ coord' = "running" /\ chats' = chats + 1
  /\ UNCHANGED <<poke, hold, net>> /\ Around

\* Stop on the coordinator itself. It stays quiet until the user writes to it.
UserStopsCoordinator ==
  /\ up /\ chats < MaxChats /\ coord = "running"
  /\ coord' = "stopped" /\ chats' = chats + 1
  /\ UNCHANGED <<poke, hold, net>> /\ Around

CoordinatorLimited ==
  /\ up /\ chats < MaxChats /\ coord = "running"
  /\ coord' = "limited" /\ chats' = chats + 1
  /\ UNCHANGED <<poke, hold, net>> /\ Around

\* A turn ends, a limit resets, or the user continues or writes to it and that turn ends.
CoordinatorRests ==
  /\ up /\ coord # "idle"
  /\ coord' = "idle" /\ poke' = TRUE
  /\ UNCHANGED <<chats, hold, net>> /\ Around

Archive ==
  /\ up /\ ~archived /\ holds < MaxHolds
  /\ archived' = TRUE /\ holds' = holds + 1
  /\ UNCHANGED <<poke, chat, net>> /\ Around

Restore ==
  /\ up /\ archived
  /\ archived' = FALSE /\ poke' = TRUE
  /\ UNCHANGED <<holds, chat, net>> /\ Around

Drop ==
  /\ link /\ drops < MaxDrops
  /\ link' = FALSE /\ drops' = drops + 1
  /\ UNCHANGED <<poke, chat, hold, kept, older>> /\ Around

Reconnect ==
  /\ ~link
  /\ link' = TRUE /\ poke' = up
  /\ UNCHANGED <<drops, kept, older, chat, hold>> /\ Around

-----------------------------------------------------------------------------
(* The sweep, one at a time for each project. *)

\* A connected machine answers with its rows. Environments.ts answers for a sleeping sandbox from what it kept, which is
\* assumed to be any earlier list, and gives no answer for a paired machine that is away.
Views(w) == IF w \in Local \/ link THEN {row[w]} ELSE {kept[w], older[w]}

\* A thread that waits for an answer when the user presses Stop is quiet from the press, not from the end of its turn.
Wakes(r) ==
  /\ ~r.asked \/ (r.status = "idle" /\ r.stop = "finished")
  /\ r.stop \in {"finished", "failed", "limited", "interrupted", "waiting"}
  /\ ~(r.settled /\ r.status \in {"limited", "interrupted"})

IsNew(w, r) == IF Variant = "anyDifferent" THEN r.seq # told[w] /\ r.seq > 0 ELSE r.seq > told[w]

Item(w, r) == [w |-> w, n |-> r.seq, why |-> r.stop, byUser |-> r.byUser, cut |-> r.cut]

IgnoresHold == Variant = "ignoresHold"
Ready == (coord = "idle" /\ ~archived) \/ (IgnoresHold /\ coord # "running")

\* The message enters the transcript. A number seen before is a double, and a lower one is out of order.
Deliver(id, items) ==
  /\ sent' = id
  /\ heard' = [w \in Workers |-> IF \E i \in items : i.w = w THEN (CHOOSE i \in items : i.w = w).n ELSE heard[w]]
  /\ cuts' = cuts \cup {i.cut : i \in {x \in items : x.cut # 0}}
  /\ broken' = broken \cup (IF \E i \in items : i.n = heard[i.w] THEN {"twice"} ELSE {})
                       \cup (IF \E i \in items : i.n < heard[i.w] THEN {"order"} ELSE {})
                       \cup (IF \E i \in items : i.byUser THEN {"user"} ELSE {})
                       \cup (IF \E i \in items : i.cut \in cuts THEN {"split"} ELSE {})

Keep(view) ==
  /\ kept' = [w \in Workers |-> IF w \in Remote /\ link THEN view[w] ELSE kept[w]]
  /\ older' = [w \in Workers |-> IF w \in Remote /\ link THEN kept[w] ELSE older[w]]

\* The sweep reads the rows and saves the claim. The claim and the numbers are one transaction.
Look ==
  /\ up /\ poke /\ phase = "rest"
  /\ IF ~Ready
     THEN poke' = FALSE /\ UNCHANGED <<phase, told, batch, kept, older>>
     ELSE IF batch # NoBatch
     THEN /\ IF sent = batch THEN batch' = NoBatch /\ poke' = TRUE /\ phase' = phase
                            ELSE batch' = batch /\ poke' = FALSE /\ phase' = "claimed"
          /\ UNCHANGED <<told, kept, older>>
     ELSE \E view \in [Workers -> {row[w] : w \in Workers} \cup {kept[w] : w \in Workers}
                                   \cup {older[w] : w \in Workers}] :
          /\ \A w \in Workers : view[w] \in Views(w)
          /\ \E answers \in BOOLEAN :
             LET due == {w \in Workers : (w \in Local \/ link \/ answers) /\ Wakes(view[w]) /\ IsNew(w, view[w])}
             IN \E chosen \in IF Variant = "oneMessageEach" /\ due # {} THEN {{w} : w \in due} ELSE {due} :
                /\ batch' = {Item(w, view[w]) : w \in chosen}
                /\ told' = IF Variant = "claimInMemory" THEN told
                           ELSE [w \in Workers |-> IF w \in chosen THEN view[w].seq ELSE told[w]]
                /\ phase' = IF chosen = {} THEN "rest" ELSE "claimed"
          /\ poke' = FALSE
          /\ Keep(view)
  /\ UNCHANGED <<thread, app, chat, hold, msgs, link, drops>>

\* A stop that no longer holds, because the thread works again or was put away, is left out of the message.
\* When the machine went away after the look, the claim still holds what the look read.
Holds(item) == (item.w \in Remote /\ ~link) \/ \E r \in Views(item.w) : r.seq = item.n /\ Wakes(r)

\* AgentRunner.ts steerWhen. Its guard runs again at the last moment, and the message is stored as the turn starts.
Send ==
  /\ up /\ phase = "claimed"
  /\ LET items == {item \in batch : Holds(item)}
     IN IF ~IgnoresHold /\ (archived \/ coord \notin {"idle", "running"})
        THEN phase' = "rest" /\ UNCHANGED <<poke, coord, batch, msgs>>
        ELSE IF items = {}
        THEN phase' = "rest" /\ batch' = NoBatch /\ poke' = TRUE /\ UNCHANGED <<coord, msgs>>
        ELSE /\ Deliver(batch, items)
             /\ coord' = "running" /\ phase' = "sent"
             /\ UNCHANGED <<poke, batch>>
  /\ UNCHANGED <<thread, app, chats, hold, told, net>>

MarkSent ==
  /\ up /\ phase = "sent"
  /\ phase' = "rest" /\ batch' = NoBatch /\ poke' = TRUE
  /\ told' = IF Variant = "claimInMemory"
             THEN [w \in Workers |-> IF \E i \in batch : i.w = w THEN (CHOOSE i \in batch : i.w = w).n ELSE told[w]]
             ELSE told
  /\ UNCHANGED <<thread, app, chat, hold, msgs, net>>

-----------------------------------------------------------------------------

Next ==
  \/ \E w \in Workers :
       StartTurn(w) \/ StartsItself(w) \/ Finish(w) \/ Fail(w) \/ HitLimit(w) \/ Ask(w) \/ Answer(w) \/ PressStop(w) \/ StopBeforeStart(w) \/ LiftStop(w)
       \/ Settle(w)
  \/ Crash \/ Quit \/ Start \/ RemoteRestart
  \/ UserWrites \/ UserStopsCoordinator \/ CoordinatorLimited \/ CoordinatorRests \/ Archive \/ Restore \/ Drop \/ Reconnect
  \/ Look \/ Send \/ MarkSent

Spec == Init /\ [][Next]_vars

\* The app is started again, the coordinator's turn ends or the user continues it, an archived project is restored and the
\* other machine comes back. Nothing is assumed about the threads: they may stay stopped or busy for ever.
LiveSpec ==
  /\ Spec
  /\ WF_vars(Start) /\ WF_vars(CoordinatorRests) /\ WF_vars(Restore) /\ WF_vars(Reconnect)
  /\ WF_vars(Look) /\ WF_vars(Send) /\ WF_vars(MarkSent)

TypeOK ==
  /\ \A w \in Workers : row[w] \in Rows /\ turns[w] \in 0..MaxTurns
  /\ phase \in {"rest", "claimed", "sent"} /\ coord \in {"idle", "running", "interrupted", "limited", "stopped"}
  /\ {up, poke, archived, link} \subseteq BOOLEAN

\* Every change of a row is a step of ThreadLifecycle.tla.
OnlyLifecycleSteps == [][\A w \in Workers : Lifecycle(w)!Next \/ UNCHANGED Lifecycle(w)!vars]_vars

NeverTwice == "twice" \notin broken
InOrder == "order" \notin broken
UserStopIsQuiet == "user" \notin broken

\* Threads cut by one restart of a machine are listed in one message.
OneMessagePerRestart == "split" \notin broken

\* An archived project is left alone, and so is a coordinator that was interrupted, limited or stopped. It can be
\* running if the user wrote to it between the look and the send; the message then joins that turn.
HoldIsQuiet == [][heard' # heard => ~archived /\ coord \in {"idle", "running"}]_vars

IsReported(w) == heard[w] = row[w].seq
Owed(w) == Wakes(row[w]) /\ ~row[w].byUser /\ ~IsReported(w)

\* A stop reaches the coordinator, unless the thread works again or is put away first.
EveryStopIsTold == \A w \in Workers : Owed(w) ~> ~Owed(w)
InterruptedIsTold == \A w \in Workers : (Owed(w) /\ row[w].stop = "interrupted") ~> ~Owed(w)
FinishedIsTold == \A w \in Workers : (Owed(w) /\ row[w].stop = "finished") ~> ~Owed(w)

=============================================================================
