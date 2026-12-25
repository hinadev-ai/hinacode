------------------------------- MODULE CiLimit -------------------------------
(* PullRequestWatcher.ts and pullRequestWatch.ts: when failing checks wake a thread, and when they go to the user
   instead. The design is in docs/features/2026-12-25-thread-lifecycle.md.

   A round is one run of the checks on one commit. A push opens a round, and so does a reported check that fails again
   in a new job. The first code failure in
   a round adds one to the count, and a check that fails later in the same round is told without counting again. The
   round that brings the count to Limit goes to the user, and the thread is left alone until the count resets.

   Variant = "design" is the code, and every other value breaks one rule. *)
EXTENDS Naturals, FiniteSets

CONSTANTS
  Checks,
  Limit,
  Variant,
  MaxPushes,
  MaxReruns,
  MaxCrashes,
  MaxMessages   \* messages the user sends the thread

VARIABLES
  head,      \* the commit, as a number
  result,    \* the state of each check on it
  job,       \* which job ran each check; a rerun gets a new one, with a new URL
  pushes, reruns, crashes, messages,
  count,     \* stored: failed rounds in a row
  round,     \* stored: the commit of the open failed round, or 0
  told,      \* stored: the jobs reported in it
  phase,     \* in memory: "rest", or "opened" between storing the round and waking the thread
  woken,     \* for the properties: failed rounds that woke the thread since the last reset
  fresh,     \* for the properties: this round has not woken the thread yet
  heard      \* for the properties: the failures on this commit that did reach the thread

vars == <<head, result, job, pushes, reruns, crashes, messages, count, round, told, phase, woken, fresh, heard>>
world == <<head, result, job, pushes, reruns, crashes, messages>>

Results == {"pending", "failed", "cancelled", "passed"}
FailingChecks ==
  {c \in Checks : result[c] = "failed" \/ (Variant = "countsCancelled" /\ result[c] = "cancelled")}
Failing == {<<c, IF Variant = "byName" THEN 0 ELSE job[c]>> : c \in FailingChecks}
CodeFailed == \E c \in Checks : result[c] = "failed"

\* The write that stores the third failure also carries the notification. The row is under Needs you while checks fail.
NeedsUser == count >= Limit

Init ==
  /\ head = 1 /\ result = [c \in Checks |-> "pending"] /\ job = [c \in Checks |-> 1]
  /\ pushes = 0 /\ reruns = 0 /\ crashes = 0 /\ messages = 0
  /\ count = 0 /\ round = 0 /\ told = {} /\ phase = "rest" /\ woken = 0 /\ fresh = TRUE
  /\ heard = {}

Watch == <<count, round, told, phase, woken, fresh>>

\* By the thread or the user. GitHub cannot tell them apart, because both use the same account.
Push ==
  /\ pushes < MaxPushes
  /\ pushes' = pushes + 1 /\ head' = head + 1 /\ result' = [c \in Checks |-> "pending"]
  /\ job' = [c \in Checks |-> 1]
  /\ heard' = {}
  /\ UNCHANGED <<reruns, crashes, messages>> /\ UNCHANGED Watch

CheckEnds(c, r) ==
  /\ result[c] = "pending" /\ result' = [result EXCEPT ![c] = r]
  /\ UNCHANGED <<head, job, pushes, reruns, crashes, messages, heard>> /\ UNCHANGED Watch

\* Some of the failed and cancelled jobs run again, also while a job of another workflow still runs.
Rerun(again) ==
  /\ reruns < MaxReruns /\ again # {}
  /\ \A c \in again : result[c] \in {"failed", "cancelled"}
  /\ reruns' = reruns + 1
  /\ result' = [c \in Checks |-> IF c \in again THEN "pending" ELSE result[c]]
  /\ job' = [c \in Checks |-> IF c \in again THEN job[c] + 1 ELSE job[c]]
  /\ heard' = {h \in heard : h[1] \notin again}
  /\ UNCHANGED <<head, pushes, crashes, messages>> /\ UNCHANGED Watch

\* The user writes to the thread. Below the limit the open round stays, so a failure the thread knows is not repeated.
\* At the limit, or when the round was not told yet, it is told again as round one. A reset starts a new watch generation, so a poll or wake that
\* was under way is dropped, as PullRequests.ts updateWatch does today. A message from the coordinator does not reset.
UserWrites ==
  /\ messages < MaxMessages /\ messages' = messages + 1
  /\ count' = 0 /\ phase' = "rest" /\ woken' = 0
  /\ IF NeedsUser \/ told = {}
     THEN round' = 0 /\ told' = {} /\ fresh' = TRUE /\ heard' = {}
     ELSE UNCHANGED <<round, told, fresh, heard>>
  /\ UNCHANGED <<head, result, job, pushes, reruns, crashes>>

\* PullRequests.ts watch, on a pull request the thread watches already. A wake that was
\* under way is dropped, which is the same as Crash.
Rewatch ==
  /\ phase = "rest"
  /\ told' = IF Variant = "forgetsOnRewatch" THEN {} ELSE told
  /\ UNCHANGED world /\ UNCHANGED <<count, round, phase, woken, fresh, heard>>

Crash ==
  /\ crashes < MaxCrashes /\ crashes' = crashes + 1
  /\ phase' = "rest"
  /\ UNCHANGED <<head, result, job, pushes, reruns, messages, count, round, told, woken, fresh, heard>>

\* A new commit, or a reported check that failed again in another job, means a new round.
Closed == round # head \/ \E f \in Failing \ told : \E t \in told : t[1] = f[1]
Told == IF Closed THEN {} ELSE told
News == Failing \ Told

\* One poll. The count is stored before the thread is woken, so a crash in between cannot hide a round.
PollFailure ==
  /\ phase = "rest" /\ News # {}
  /\ round' = head /\ told' = IF Variant = "marksToldFirst" THEN Failing ELSE Told
  /\ count' = IF ~Closed \/ count = Limit THEN count
              ELSE IF Variant = "noLimit" THEN count ELSE count + 1
  /\ fresh' = (Closed \/ fresh)
  /\ phase' = "opened"
  /\ UNCHANGED world /\ UNCHANGED <<woken, heard>>

Wake ==
  /\ phase = "opened"
  /\ IF NeedsUser
     THEN UNCHANGED <<woken, fresh, heard>>
     ELSE woken' = (IF fresh THEN woken + 1 ELSE woken) /\ fresh' = FALSE
          /\ heard' = IF round = head THEN Failing ELSE {}
  /\ told' = told \cup (IF round = head THEN Failing ELSE {})
  /\ phase' = "rest"
  /\ UNCHANGED world /\ UNCHANGED <<count, round>>

Green == \A c \in Checks : result[c] = "passed"

PollGreen ==
  /\ Variant # "neverResets"
  /\ phase = "rest" /\ Green /\ count + woken > 0
  /\ count' = 0 /\ round' = 0 /\ told' = {} /\ woken' = 0 /\ fresh' = TRUE /\ heard' = {}
  /\ UNCHANGED world /\ UNCHANGED phase

Next ==
  \/ Push \/ UserWrites \/ Rewatch \/ Crash
  \/ \E c \in Checks, r \in {"failed", "cancelled", "passed"} : CheckEnds(c, r)
  \/ \E again \in SUBSET Checks : Rerun(again)
  \/ PollFailure \/ Wake \/ PollGreen

Spec == Init /\ [][Next]_vars

\* The watcher keeps polling. Pushes, reruns and results may stop at any time.
LiveSpec ==
  /\ Spec /\ WF_vars(PollFailure) /\ WF_vars(PollGreen) /\ WF_vars(Wake)

TypeOK ==
  /\ result \in [Checks -> Results] /\ count \in 0..Limit /\ round \in 0..head /\ told \subseteq Checks \X Nat
  /\ phase \in {"rest", "opened"}

\* The third failure in a row goes to the user, so the thread was woken for at most two.
FewWakesInARow == woken < Limit

\* A poll wakes the thread only for a failure it has not heard, also after it watches the pull request again.
\* A crash between storing a round and the wake can repeat one, because losing it would be worse.
NothingRepeats == [][PollFailure /\ crashes = 0 /\ count' < Limit => Failing \ heard # {}]_vars

\* A job that was cancelled, for a newer push or for lack of a runner, says nothing about the code.
OnlyFailuresCount == [][count' > count => CodeFailed /\ count' = count + 1]_vars

\* A run that passes gives the thread its tries back.
GreenResets == Green ~> (count = 0 \/ ~Green)

\* Every failure that stays reaches the thread or the user.
FailureIsHeard == CodeFailed ~> (NeedsUser \/ ~CodeFailed \/ Failing \subseteq heard)

=============================================================================
