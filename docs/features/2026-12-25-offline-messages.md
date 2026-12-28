# Offline messages

Date: 2026-12-25

## Problem

You write to a thread on another machine from the phone, the desktop app or the browser, and that machine is asleep or the connection drops. The client kept the message in memory for 60 seconds, then put the text back in the composer with an error. Closing the app in that minute lost it. If the machine had accepted the message before the connection dropped, the text still came back as not sent, and sending it again made a second copy.

## User flow

1. Press Send while the machine is unreachable. The composer clears once the message is saved on this device, and the message appears above the composer with `Sends when Build box is back`.
2. Write more messages. They wait behind the first one. Close the app if you like.
3. When the machine is back and the app is open, the messages go out in order. A message that arrives during a running turn follows the thread's usual queue or steer rule.
4. Edit takes a waiting message out and puts it in an empty composer. Remove deletes it. If it may already have arrived, the app says so. Both are away while the message is being sent, because it can still arrive. On the desktop and in the browser, files of an edited message are kept only until the app closes, and the app says that too. The phone app keeps them with the draft.
5. Stop also holds the messages that wait for that thread, until you press Send anyway on the first one. If you pressed Stop on another device, a message written before that Stop asks when it arrives.
6. If the thread was archived, reset or deleted in the meantime, has wider access than when you pressed Send, or the machine refuses the message, the queue of that thread stops. The message shows why, with Send anyway or Try again, and Remove. Other threads continue.

The desktop and the browser do not list the threads of a machine they have not reached since they started. Until it is back, Home and the open thread say that messages wait for it. A browser whose only machine is away shows nothing after a reload until that machine answers or a minute passes. The messages stay saved.

## Design

- **Client.** `src/shared/outbox.ts` holds one queue for every client. It gives each message its id when you press Send, saves it, sends one message per thread at a time, and retries after 1 second, doubling to 60 seconds. A reconnect wakes it at once.
- **Storage.** The desktop and the browser use IndexedDB, with a Web Lock per thread so two windows never send at the same time. The phone writes one JSON file per message in its documents folder. It renames a damaged file to `.damaged`, logs its name, and sends the others. Files are stored inside the message, up to 10 MB in total, and are deleted with it.
- **Server.** `threads.deliver` takes the message id. `Deliveries` records it in `delivered_message` after the thread accepts the message, and ignores the same id afterwards, so a client may send again whenever it is unsure. The table is separate from `message` because a queued message can be removed before it becomes one.
- **Changed threads.** The message carries when the client last saw a finished turn. If the server no longer has a message from that time, the thread was reset with `/reset`, and the server refuses it. The check runs again after a reset in progress ends, so an old message cannot start the new conversation. A message never carries a model or an effort: it runs with what the thread has on arrival. A fork without a turn of its own uses the time it was last changed.
- **Access.** The message carries the access mode shown when you pressed Send. If the thread has a wider one on arrival, the server refuses the message, and Send anyway on that refusal accepts the mode shown at that moment. The same or a narrower mode runs. While a change of the access mode is on its way, a message carries the narrower of the two modes. While the machine is unreachable, the mode cannot be changed, and the app says so.
- **Stop.** The device where you press Stop marks its own waiting messages. The server refuses a message it was still accepting at that moment, for example while it saved the files. The server saves the Stop, and a message carries the last one its author saw. If the thread has stopped again since, the server refuses the message, also while a turn runs that the agent opened by itself after the Stop. Once you start the thread again, that Stop is over, and older messages from another device arrive as usual.
- **The user writing.** An accepted message from the user resets the limits on CI failures and on messages between projects, like a direct send. A repeat does not reset them again, and a message an agent sent, which carries `by`, never does.
- **Other machines.** A message belongs to one machine. Removing the machine or signing out deletes its messages from the device. The browser remembers which account the messages belong to, and deletes them before it opens for another one. An expired sign-in keeps them for the same account.
- **Older servers.** They answer `threads.deliver` with a schema error. The client then uses `threads.send`, `threads.queue` or `threads.steer` once. If the reply is lost, or a newer version of the server may already have accepted the message, it does not send again: it says the message may have arrived and asks you.

Threads on the machine the app runs on send directly, as before.

## Out of scope

- Starting a thread offline.
- Approvals, answers, secrets, Stop, `/reset`, `/sidechat`, scheduled sends and settings. A late one could act on something else, so they still fail after a minute.
- Sending while the app is closed, and sharing the queue between devices.

## Verification

- `src/shared/outbox.test.ts` covers order, retries, restarts and older servers with forced timing. `Deliveries.integration.test.ts` covers the server. `OutboxBar.component.test.tsx` covers the composer, IndexedDB and two tabs in Chromium. `outbox-store.test.ts` covers the phone's files.
- In the app: run `hinacode serve` behind `scripts/flaky-proxy.ts`, pair a desktop, set the proxy to `reset`, send, restart the desktop, set it to `pass`, and count the messages on the server.
