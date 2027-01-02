# Compact phone composer

Date: 2026-12-28

## Problem

The composer in a thread is two rows tall even when nobody is typing. While a developer reads a reply, which is most of the time on a phone, the second row covers about two lines of the transcript to show a model name.

## User flow

1. A thread opens with the composer closed: one pill with +, the placeholder and Send. While a turn runs, Send is Stop.
2. Tapping the pill anywhere but a button focuses the input. The composer opens with the keyboard: the text moves to its own row and the model chip appears between + and Send.
3. Dismissing the keyboard, by dragging the transcript or with Android's back gesture, closes it again. A text draft stays visible as one truncated line, and Send still sends it.
4. Opening the model sheet or the photo picker from the open composer leaves it open. When the sheet closes, the keyboard comes back.

## Design

`lib/composer-focus.ts` is a reducer that says when the composer is open. `hooks/use-composer-focus.ts` feeds it the events.

- **It moves with the keyboard.** On Android the keyboard reports itself about 60 ms after focus, and blur comes 20 to 30 ms after it hides, so there the composer waits for the keyboard's events. When no keyboard comes, as with a hardware one, it opens after 150 ms. On iOS focus and blur land within two frames of the keyboard's events, so focus alone decides. That also keeps the composer open when a hardware or floating keyboard replaces the docked one, which hides the keyboard but does not blur. The duration (`duration.keyboard`) and curve are the ones `KeyboardPadding` uses, so both stay in step when reversed.
- **`cover` and `uncover` wrap a sheet or picker.** Between them, losing the keyboard or focus does not close the composer. `refocus` does the same for the pasted secrets card, which hands focus back to the input.
- **Focus on a toolbar button counts as focus in the composer**, so Tab on a hardware keyboard reaches the model chip.
- **The editor never unmounts or changes width.** Either would drop an IME composition or re-wrap the text. The closed composer hides the editor and shows a one-line label in the same place, and a clip around both animates its height. Screen readers get a Message button instead of the hidden editor.
- **Full access shows in both states.** It is a warning, so it cannot wait for the composer to open. The icon has its own place beside Send instead of one inside the model chip, so it does not move or fade while the composer opens. Tapping it opens the thread settings, as the chip does.
- **It stays open when something needs a row**: attached images, pasted secrets waiting for a name, and the start options of a thread that has not started.
- **The tab bar below it is as tall as the closed composer.** It was 38 high with 32 high tabs, under the 44 pt and 48 dp that Apple and Google ask for. Its tabs are now 64 by 48 with 24 icons. That takes back 18 of the roughly 50 the closed composer frees, so a thread at rest shows about 30 more of the transcript than before both changes.

The transcript's spacer and the Jump to latest pill read the dock's height from a shared value, so a height that changes on every frame does not render the chat on every frame.

| Control                        | Closed                             |
| ------------------------------ | ---------------------------------- |
| +                              | Same place                         |
| Send, Stop, Steer, Queue       | Same place                         |
| Full access                    | Same place, only when it is on     |
| Model, effort, other access    | One tap away, in the open composer |
| Mention and command list       | Hidden until the composer opens    |
| Images, secrets, start options | The composer stays open            |
| Error text, queue, outbox      | Same place, outside the pill       |

## Out of scope

- The web build. There the composer stays open, because pressing a suggestion or the model chip blurs the input before the click lands.
- The New thread screen. Choosing a model is part of that task.
- Stop while a draft is present. The button is Steer or Queue then, as before.
- Dynamic Type in the iOS editor, which does not scale today.

## Verification

- `composer-focus.test.ts` covers when the composer opens and closes.
- On the iOS simulator and the Android emulator: open and close with an empty draft and a long one, reverse mid-motion, open the model sheet and the photo picker from the open composer, press Stop and Send in the closed one, scroll up and check the transcript stays put, and repeat with large text and Reduce Motion.
