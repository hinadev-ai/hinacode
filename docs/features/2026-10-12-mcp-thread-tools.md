# MCP tools: request a secret, start and follow up on threads

Date: 2026-10-12

## Problem

An agent working in a thread sometimes needs two things only the user can give: a credential (an API token for a service it is integrating, a webhook signing secret) and more hands (a second thread to take a side task while it keeps going). Today it has to stop and ask in prose. The user pastes the token into the chat, where it lands in the transcript, the provider's session log and the model's context. The agent needs the value in its shell, not in its context. Starting a sibling thread means the user leaves the conversation, clicks New thread, and types the brief themselves.

## User flow

Request a secret:

1. The agent calls `request_secret({ name: "STRIPE_API_KEY", description: "Stripe test key for the webhook fixture" })`.
2. A card appears in the thread, below the transcript, with the description, the secret name, a masked input and two buttons: Save and Decline. The sidebar shows the thread as waiting, the same way it does for a tool approval.
3. The user types the value and presses Enter or Save. The card disappears and the tool returns the path of a file that holds the value, `<scratch>/secrets/STRIPE_API_KEY`. The agent reads it inside the command that needs it, such as `STRIPE_API_KEY="$(cat '<path>')" pnpm test`, so the value stays out of its context. Decline returns an error result instead.
4. If the turn ends first (interrupted, failed, finished), the card disappears and the tool returns an error result.

Keyboard: the card does not steal focus from the composer. Tab reaches the input, Enter saves, and the Decline button is one more Tab away.

Start a thread:

1. The agent calls `create_thread({ title, prompt, provider?, model?, worktree?: { branch, baseRef } })`.
2. The new thread appears in the sidebar of the same project right away, running its first turn with `prompt`. With `worktree`, it runs in a new worktree on `branch` forked from `baseRef`, after the project's setup script.
3. The tool returns the new thread's id and title.

## Design

Both tools run on the built-in MCP server, so the calling thread comes from the request's credential and nothing else.

`request_secret` is a user prompt that blocks a tool call, which is exactly what tool approvals already are. It reuses that path end to end:

- `AgentRunner.requestSecret(threadId, name, description)` creates a `SecretRequest` `{ id, threadId, name, description }`, emits a `secret_requested` agent event into the running turn and waits. With no turn running it fails at once: there is nobody to show the card to.
- `secret_requested` and `secret_resolved` join the `AgentEvent` union next to `approval_requested` and `approval_resolved`. They move the thread between `awaiting_approval` and `running`, reach the renderer as `thread.event` pushes with a `seq`, and `threads.transcript` returns the pending ones, so a reopened thread shows its card again. They are the only agent events the provider does not produce; the MCP server does.
- The renderer answers over a new rpc, `secrets.respond({ requestId, value })`, with `value: null` for Decline. The main process writes the value to `secrets/<name>` in the thread's scratch directory, with mode 0600 in a 0700 folder, and only then resolves the request with that path. The value is never put in an event, a tool result, a message or a log. The file goes away with the scratch directory when the thread is archived or deleted.
- The value does not go into `Secrets`. Nothing reads an agent's secret from there, and a name like `remote.token` would overwrite one HinaCode uses itself.
- When the turn finishes, the runner fails every open request of the thread, so the tool returns an error and the MCP call does not hang.
- Agents used to explain where to put a key instead of calling the tool. Claude Code shows MCP tools by name only until it loads one, so the tool description cannot fix that alone. `AGENT_INSTRUCTIONS` has a Secrets section that tells every agent to call `request_secret` when it needs a secret or the user asks how to give one.

`create_thread` is `Threads.create` plus `AgentRunner.send`, the same two calls an automation makes:

- Defaults come from the calling thread: its project, provider and model. `worktree` is passed through unchanged.
- The thread is created with `created_by = thread:<callerId>`. The child is an ordinary thread of the project. It has its own worktree or none, its own turns and its own lifecycle. Archiving or deleting the parent does nothing to the child. `created_by` is provenance, not ownership: it answers "where did this thread come from" in the same way `automation:<id>` does.
- The runner publishes `thread.updated` before starting the turn, so the sidebar shows the thread in the moment it is created.

An agent that started threads needs to follow up on them, so five more tools sit next to `create_thread`:

- `list_threads` returns the non-archived threads of the caller's project as JSON, `{ projects, threads }`. A thread has its status, provider and model, its `branch` when it has a worktree, `createdBy` when the user did not start it, and `self` on the caller. A thread of another project has a `project` key such as `p1`, and `projects` holds that project's id, name, and folder path or machine once. The name and path repeated on every thread were a third of the output.
- `read_thread({ threadId, limit? })` returns the status, the metadata listed in `2026-10-14-thread-mentions.md`, any pending approval, question or secret request, and the last `limit` messages (20 by default, at most 100) as plain text. Reasoning is left out. Tool calls with no text between them share one line, such as `[tools: Bash x2 (1 error), Edit]`, which marks only the calls that are not done. The files they edited follow on one line, relative to the thread's workspace. The machine that reads builds this text from the transcript, so it looks the same for a thread on another machine.
- `wait_for_thread({ threadId, limit? })` holds the call while `AgentRunner.isBusy` says the thread is working, then returns what `read_thread` returns. A message queued behind the turn keeps the thread busy across the handoff, so the call returns once the queue has run too. A thread that waits on the user for an approval, a question or a secret returns at once, so the caller can tell the user. After four minutes it returns the read with `Still running.` on the first line, because Muse gives an MCP call 300 seconds, and the agent calls it again. It shares `readWhenIdle` with the app server's tool of the same name, and waits only for a thread on this machine. Without it an agent that delegated work slept in its shell and called `read_thread` in a loop, which cost a model request per check.
- `send_to_thread({ threadId, prompt })` steers a busy thread and starts a turn on an idle one, and says which it did.
- `stop_thread({ threadId })` interrupts the thread's turn.

They reach any thread of the caller's project, not only its children, because `created_by` is provenance and not ownership. `send_to_thread` and `stop_thread` refuse a thread of another project and the caller itself.

Reading crosses projects. Work often spans repositories: a fix in one project follows a discussion in another, and the user asks about a thread by id or by what it did. So `read_thread` reads a thread of any project on this machine and adds `project: <name> (<root path>)` to its environment when the project is not the caller's, and `search_threads({ query, limit? })` finds threads of every project, archived ones included. Title matches come first, then threads by their newest matching message, ranked by when the message was written so an imported session does not outrank today's work. `Search.perThread` picks one message per thread before the limit applies, so one long thread that repeats a word cannot crowd out the rest. Each entry has the thread's id, title, status, project, a snippet of its newest matching message when one matches, and `self` on the caller. Message text uses SQLite's `LIKE`, which folds case for ASCII only, the same as the command palette. Writing stays in the project, because steering or stopping another project's agent is something the user should do from that project.

Services: the MCP server now depends on `AgentRunner`, `Threads` and `Events`. The runner used to depend on the server for a thread's credential, which would make a cycle, so the credential store moves into its own service, `McpCredentials` (`src/main/mcp/credentials.ts`). It issues credentials, authenticates requests and learns the server URL once the listener is up. The server's HTTP layer and the runner both depend on it and not on each other.

Codex times MCP tool calls out after 60 seconds by default. The hinacode server is configured with `tool_timeout_sec = 600` in the thread overrides, so a user has ten minutes to find and paste a secret. Claude Code's MCP tool timeout is already long enough.

## Out of scope

- Reusing a secret across threads. Each thread asks again.
- Keeping the agent from printing the file. It can, the same way it can print a `.env`; the tool description tells it not to.
- Cascading lifecycle for child threads. A parent that is archived leaves its children alone.
- Limits on how many threads an agent may start. The user sees every one of them in the sidebar.

## Verification

Tests: `src/main/mcp/server.integration.test.ts` runs both tools over HTTP with the real MCP client against the real runner, with a fake agent provider whose turn stays open until the test ends it. It covers the saved and declined answers, the file's path and mode, the turn ending first, calling with no turn running, the defaults `create_thread` takes from its caller, and that the secret value never appears in a push or a tool result. `src/renderer/stores/messages.test.ts` covers folding the two events into a thread's pending requests.

Real app, with `verify-hinacode`: create a project and a thread, start a cheap Claude turn whose prompt asks it to call `request_secret`, screenshot the card, answer it, and confirm that the agent can use the value from the returned path and that no event or message in `threads.transcript` contains it. Then ask it to call `create_thread` and screenshot the sidebar with the new thread running.
