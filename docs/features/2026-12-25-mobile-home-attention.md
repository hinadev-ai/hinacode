# Phone Home shows what needs you first

Date: 2026-12-25

## Problem

Someone who opens HinaCode on the phone wants to know which threads wait for them and what for. Home listed every thread by last update, marked the waiting ones with a small icon and gave no reason. Its cards were so tall that the first screen held one or two.

## User flow

1. The first number on Home counts every thread that needs the user. A tap scrolls to all of them, at the top of the Inbox.
2. Threads that ask something, or that a restart interrupted, also get a compact card with the title, the request and the reason. A short approval or a single question with short options is answered there. A tap expands anything longer in place.
3. The Inbox lists what needs the user, then running threads in a muted colour, then the rest. Each row that needs the user says why.

## Design

- `homeGroups` in `apps/mobile/src/lib/home-groups.ts` decides which threads need the user. The count, the cards and the Inbox all read its result, so they cannot disagree. A pinned thread moves from Pinned to that group while it needs the user, so the count leads to it too.
- A thread needs the user when its row has a reason: an open request, an interrupted turn, a usage limit, an unseen failure, or a pull request with conflicts, failing checks or requested changes. A settled thread does not.
- Approve appears on a compact card only when the whole command and its note fit there. The card measures the text it draws, so the answer follows the font size and the screen width. Until then the button expands the card.
- A card never takes a secret. It says what the thread needs, and its button opens the thread. A question marked secret does the same.
- Every button that sends an answer goes through one gate in `answer-press.ts`. It ignores a swipe that starts on the button. It also ignores any press within a second of the last answer, because the next request may have taken that place.
- Home holds its lists and requests still from the first touch until the scroll settles. A request that the desktop answers cannot be replaced by another one under the finger.
- `HomeStatusColors` holds one muted colour each for waiting, done, failed and merged. Other screens keep their colours.

## Out of scope

- What a running thread is doing. The phone does not receive it for threads it has not opened.
- Cards for usage limits, failures and pull request problems. They are rows with a reason.

## Verification

- `home-groups.test.ts` builds every combination of status, request, outcome, pull request problem, pin and settled mark, and checks that the count is exactly the rows with a reason at the top of the Inbox.
- On the iOS simulator with a mock server: approve from a compact card and from an expanded one, answer a question, tap the count from another tab, and answer a request from the desktop while a finger rests on its card.
