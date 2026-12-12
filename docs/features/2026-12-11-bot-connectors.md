# Bot connectors

Date: 2026-12-11

## Problem

Teammates and the developer ask for work where they already talk: Slack, Telegram, GitHub issues and Linear issues. A bot that only listens inside HinaCode makes them switch apps or relay the request by hand.

## User flow

1. In a bot thread's **Bot** tab, **Connect** offers Telegram, Slack, GitHub and Linear. Each form asks only for what that service needs, and the tokens go to the machine the bot runs on.
2. On GitHub and Linear, the account HinaCode acts as (the `gh` login, or the Linear API key's user) is on **Who can ask** from the start, so the owner never waits for approval. Telegram and Slack tokens belong to the bot itself, so nobody is allowed at first there. Anyone else who writes is not allowed yet. HinaCode stores the request under **Waiting for approval** with who sent it and what they asked, and answers on Telegram and Slack that the owner has to approve them. **Allow** adds that person to **Who can ask** and runs the stored request.
3. An allowed person's message starts a chat in the bot, titled from the message, or continues the chat that already belongs to that conversation: a Telegram chat, a Slack thread, a GitHub issue or pull request, or a Linear issue.
4. When the bot's turn ends, HinaCode posts its final reply back where the request came from. A reply that is only `[silent]` posts nothing.
5. The connector row shows whether it is listening, and the last error in plain words when it is not.

| Service  | Credential                                                              | How requests arrive                                                                                                                                            | Reply                                         |
| -------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Telegram | Bot token from BotFather                                                | Long polling `getUpdates`: private messages, and group messages that mention the bot or reply to it                                                            | `sendMessage` in reply                        |
| Slack    | Bot token `xoxb-` and app token `xapp-`, from a manifest HinaCode shows | Socket Mode: `app_mention` and direct messages                                                                                                                 | `chat.postMessage` in the thread              |
| GitHub   | The machine's `gh` login                                                | Polling every 60 s: new issue and pull request comments in chosen repositories that contain the word `bot:<slug>`, and `labeled` issue events for `bot:<slug>` | A comment, signed `— <bot name> via HinaCode` |
| Linear   | The machine's `linear.apiKey`                                           | Polling every 60 s: new comments that mention `@<slug>`, and issue history entries that add the label `bot:<slug>`, optionally limited to some teams           | A comment, signed the same way                |

`<slug>` is the bot's name in lowercase with spaces turned into dashes, so "Release Helper" answers `bot:release-helper` on GitHub, as a comment word or a label, and `@release-helper` or the label on Linear. GitHub uses a plain word instead of an @-mention so it never pings a real GitHub user with that name; Linear mentions resolve only workspace members. GitHub and Linear replies, including the approval notice, are public comments. A comment by the signed-in account that ends with the signature never triggers the bot, so it does not answer itself.

None of them needs a public URL, so a bot on a laptop, a paired machine or a boat.dev machine works the same way.

## Design

```sql
-- src/main/db/migrations/0060_bot_connector
CREATE TABLE bot_connector (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES project(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('telegram', 'slack', 'github', 'linear')),
  config TEXT NOT NULL,                    -- JSON, per kind, never a secret
  allowed TEXT NOT NULL DEFAULT '[]',      -- JSON [{ id, name }]
  pending TEXT NOT NULL DEFAULT '[]',      -- JSON [{ id, name, text, conversation, at }], newest 20
  cursor TEXT,                             -- JSON polling position
  error TEXT,                              -- last failure, null while healthy
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE bot_conversation (
  connector_id TEXT NOT NULL REFERENCES bot_connector(id) ON DELETE CASCADE,
  key TEXT NOT NULL,                       -- Telegram chat id, Slack channel:thread, owner/repo#n, Linear issue id
  thread_id TEXT NOT NULL REFERENCES thread(id) ON DELETE CASCADE,
  reply_to TEXT NOT NULL,                  -- JSON: where the transport posts the reply
  PRIMARY KEY (connector_id, key)
);
```

```ts
// src/shared/domain.ts
BotConnectorConfig =
  | { kind: "telegram"; username: string }
  | { kind: "slack"; team: string }
  | { kind: "github"; repositories: ReadonlyArray<string> }      // "owner/name"
  | { kind: "linear"; teamKeys: ReadonlyArray<string> }
BotSender = { id: string; name: string }
BotConnector = { id, projectId, config: BotConnectorConfig, allowed: ReadonlyArray<BotSender>,
                 pending: ReadonlyArray<PendingRequest>, listening: boolean, error: string | null }
```

- Secrets live in `Secrets` as `bot.<connector id>.token`, and for Slack also `bot.<connector id>.appToken`. They never reach the renderer. GitHub and Linear store no secret of their own; they use the GitHub and Linear services, so `bots.connect` takes `secrets` only for Telegram and Slack.
- GitHub keeps a cursor per repository: the highest comment id and issue event id it has seen, and the `since` for the comments query. The first poll records the newest ids without answering, so connecting never answers old comments. Comment edits do not trigger. A comment's prompt names the issue or pull request: `On owner/name#7: <title> (<url>)` under the header line.
- Linear keeps one `since` timestamp. The prompt names the issue the same way: `On ENG-7: <title> (<url>)`. The sender's name is the Linear display name.
- `verify` returns `{ config, owner }`, where `owner` is the `BotSender` HinaCode acts as on that service, or null for Telegram and Slack. `connect` seeds `allowed` with it. The rule that skips the signed-in account's own signed comments still applies, so the bot never answers itself.
- A transport registry maps each kind to `{ listen(connector, emit), reply(replyTo, text) }`. `listen` runs for as long as the connector exists and calls `emit({ conversation, sender, text, replyTo })`. The `BotConnectors` service owns the fibers, the allow-list check, the conversation table and the replies.
- Replies: the service subscribes to `thread.updated`. When a thread with a conversation goes from running to idle, it posts the last assistant text through the transport.
- The prompt names the source and the sender, `[HinaCode: <name> asked through Telegram]`, so the bot knows who asked. The `<bot>` rules say a request from someone other than the owner runs on the owner's access, and that `[silent]` posts nothing.
- rpc, routed by the bot's owner through `projectId`: `bots.connectors { projectId }`, `bots.connect { projectId, config: { kind, ... }, secrets }`, `bots.disconnect { projectId, connectorId }`, `bots.allow { projectId, connectorId, senderId }`, `bots.forget { projectId, connectorId, senderId }`. `connect` takes only what the user types; the transport fills in the rest of the config, such as the Telegram username, when it checks the token. `forget` also dismisses a waiting request. Push `bot.connectors.changed { projectId }`.

Trust: every inbound message is untrusted. Only senders on **Who can ask** reach the agent. The text is fenced as quoted content in the prompt. Tokens are checked once on connect: Telegram `getMe`, Slack `auth.test`, `gh auth status`, and a Linear viewer query.

## Out of scope

- Webhook delivery, which needs a public URL. Polling and sockets work on every machine.
- Slack apps distributed to other workspaces. The manifest is for the developer's own workspace.

## Verification

- Each transport's parsing and reply shape is tested against recorded API payloads, with a fake server for Telegram and Slack, a fake `gh api` for GitHub and a fake GraphQL client for Linear.
- In the app: connect a Telegram bot, send it a message from an account not yet allowed, allow it, and see the reply arrive in Telegram. Repeat for a GitHub comment in a sandbox repository.
