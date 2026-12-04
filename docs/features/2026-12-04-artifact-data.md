# Artifact data

Status: Shipped
Date: 2026-12-04

## Problem

A page artifact forgets everything. It runs in a `sandbox allow-scripts` frame with an opaque origin, so it has no `localStorage`, and a reload or a new version starts it from nothing. `publish_artifact` tells agents to keep state in memory for that reason.

So an agent cannot build a poll, a checklist or a triage board that the developer fills in. And when the developer does click something on a page, the agent never learns it. The only way back is typing the answer into the composer.

## User flow

1. The developer asks for a poll on three API designs. The agent publishes a page that calls `hinacode.data.subscribe("votes", render)` and saves a click with `hinacode.data.set("votes", "developer", { choice: "b" })`.
2. The developer votes in the side panel. The vote is saved with the artifact. Closing the panel, restarting the app or publishing a new version of the page keeps it.
3. The developer says "go with my pick". The agent calls `read_artifact_data` with the artifact id and reads `{ choice: "b" }`.
4. The agent calls `write_artifact_data` to add a `status/decision` record. The open page shows it at once, with no reload.
5. Outside HinaCode, `hinacode-artifacts mcp` has the same two tools on the same store.

## Design

### Data shape

An artifact owns a flat list of records. A record is one JSON object, named by a collection and a key, with a version.

```ts
type ArtifactRecord = {
  collection: string
  key: string
  version: number
  value: Record<string, unknown>
  updatedAt: string
}

type ArtifactData = { records: ArtifactRecord[] }

type DataFilter = { collection?: string; key?: string }

type DataWrite = { collection: string; key: string; ifVersion?: number } & (
  | { value: Record<string, unknown> }
  | { remove: true }
)
```

- They are called records, not documents, because a document is already a kind of artifact here.
- `version` starts at 1 and grows by one with every write that changes the record. A removed record is gone, and a later write starts at 1 again.
- A write with `ifVersion` goes through only when the record is at that version, and `0` means the record must not exist. One rule covers both compare-and-swap and create-if-absent. A mismatch is a conflict that carries the current record.
- A write whose value equals the stored one changes nothing. The version stays, the file is not written and no event fires. So a page that saves inside its own change callback settles instead of looping.
- Removing a record that does not exist succeeds.
- The persisted form is the list, not nested maps keyed by collection and key. A collection or key named `__proto__` or `constructor` is then just a string that is compared, never a property that is looked up.

Data lives in `<root>/<id>/data.json`, beside the versions, like `feedback.json`. A new version keeps the data, and deleting the artifact deletes it. Only the store writes the file, by rename, under the artifact's lock, so two processes never lose each other's records. Reads take no lock.

Only a `page` holds data. A document or a whiteboard already has its own content and its own editor.

### Store and tools

`packages/artifacts` owns the format, so the stdio server gets everything.

```ts
store.readData(id, filter?): Promise<ArtifactRecord[]>
store.writeData(id, write): Promise<ArtifactRecord | null>
```

`writeData` answers with the record, or `null` after a removal. It throws `ArtifactError` for an unknown artifact, a wrong kind or a broken limit, and `ArtifactDataConflictError`, which carries `current`, for an `ifVersion` mismatch.

Two tools join `artifactTools`:

- `read_artifact_data({ id, collection?, key? })` returns the matching records as a JSON array, `[]` when there are none. Without a collection it returns all of them.
- `write_artifact_data({ id, collection, key, value?, remove?, ifVersion? })` takes exactly one of `value` and `remove: true`. The schema is flat with a refinement, like `publish_artifact`'s `content` and `sourcePath`, because harnesses convert `anyOf` in their own ways. A conflict fails with the current record and its version, so the agent can merge and write again.

The operation set is what the poll needs, plus two:

| Operation                            | Why it is here                                                                                                                      |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| read, filtered by collection and key | The agent reads the votes. One filter covers get and list.                                                                          |
| set, the whole value                 | The page saves a vote. The agent seeds or answers.                                                                                  |
| remove                               | Data outlives versions and is capped, so without it a full store can never be emptied. A poll also needs a way to take a vote back. |
| `ifVersion`                          | A record has a version, and this is its only use. Without it a shared tally loses a vote when the page and the agent write at once. |

Left out, with reasons:

- A merge update and `str_replace`. A value is at most 64 KB, so read, change and set with `ifVersion` does the same.
- A batch. Nothing here needs several records to change together.
- A query. The whole store is at most 1 MB. The page filters in JavaScript and the agent reads a collection.
- A file path as the value. That is for large values, which the limits rule out.

### The page API

HinaCode inserts a small script into every artifact HTML response, next to the theme and the problem reporter. It defines `window.hinacode.data`. This `window.hinacode` is the frame's own object with that one member. It is not the app's preload bridge, which a frame never gets.

```js
const { data } = window.hinacode

data.subscribe("votes", (records) => render(records))
await data.set("votes", "developer", { choice: "b" })
await data.get("votes", "developer")
await data.list("votes")
await data.remove("votes", "developer")
await data.set("tally", "b", { count: 4 }, { ifVersion: 3 })
```

- `subscribe` calls back with the collection's records now and after every change, whoever made it. It returns a function that stops it. It is the one call most pages need, so a page gets the first load and live refresh without wiring two paths.
- `get` answers with a record or `null`. `set` answers with the saved record.
- A failed call rejects with an `Error`. A conflict's error has `current`, the stored record or `null`.
- A read that fails inside `subscribe` is logged with `console.error`, so it shows in the panel's problem strip.
- The script checks names and values before it sends them, so a `BigInt`, a cycle, an empty key or a value over 64 KB fails inside the page with a clear message, in a frame and outside one.

The script talks to its parent with `postMessage`. The page never gets an origin, `rpc` or the artifact's id.

```ts
type DataRequest = { type: "hinacode-artifact-data"; request: number } & (
  | { op: "read"; collection?: string; key?: string }
  | { op: "set"; collection: string; key: string; value: Record<string, unknown>; ifVersion?: number }
  | { op: "remove"; collection: string; key: string; ifVersion?: number }
)

type DataReply =
  | { type: "hinacode-artifact-data"; reply: number; ok: true; result: ArtifactRecord[] | ArtifactRecord | null }
  | { type: "hinacode-artifact-data"; reply: number; ok: false; error: string; current?: ArtifactRecord | null }

type DataChanged = { type: "hinacode-artifact-data"; changed: true }
```

`ArtifactFrame` in the renderer is the other end. It answers a request with `artifacts.readData` or `artifacts.writeData`, routed to the machine that owns the artifact, so a cloud's page saves on the cloud.

The publish check's hidden window, an exported HTML file and a PDF render load the page outside a frame, with no parent to ask. There the script keeps the same API over an empty in-memory store, with the same name and value limits but no 1 MB cap. A page then renders its empty state instead of throwing, so the publish check does not report an error the developer will never see, and an exported page still responds to clicks.

### Live updates

There is one path, and it is the file.

1. Anyone writes `data.json`: the page through rpc, an agent through HinaCode's MCP server, or `hinacode-artifacts mcp` in another process.
2. The watcher in `services/Artifacts.ts` already watches the store for `artifact.json` and `feedback.json`. It now pushes `{ type: "artifact.data", id }` for `data.json`.
3. `ArtifactFrame` gets the event and posts `DataChanged` into its frame.
4. The script reads each subscribed collection again and calls back.

The event carries no records. A subscriber reads again, so an event that arrives late or twice cannot show stale data. The page that wrote gets the event too and reads its own write back, which is what keeps two open views of one artifact the same. The script does not refresh by itself after a write. A write that changed nothing fires no event, so a subscriber that saves what it was given stops there.

A page's write does not wake the agent. A vote is not a message, and a turn per click would be noise. The agent reads the data when the developer asks it to act.

### Limits

- A collection and a key are each 1 to 128 characters. They never reach the filesystem, so any characters are allowed.
- A value is a JSON object of at most 64 KB when serialized.
- `data.json` is at most 1 MB. A write that would pass it fails and says how to make room.

The store checks all three, so the tools, the page and any other harness meet the same limits.

### Security

The bridge is a new boundary. The frame is still treated as hostile.

- **The host names the artifact.** A request has no artifact id. `ArtifactFrame` uses the id of the artifact it rendered, so a page reaches its own data and nothing else. A field such as `id` in a message is dropped by the decoder.
- **Only the frame's own window is heard.** A message counts only when `event.source` is the frame's `contentWindow`, the rule the problem reporter follows. A frame nested inside the page, another artifact and the app's own windows are ignored.
- **Every message is plain JSON of bounded size before it is decoded.** `postMessage` can carry cycles, `BigInt`, `Map`, typed arrays and one object referenced many times, which a few hundred bytes can turn into gigabytes of JSON. The host serializes the message with `JSON.stringify` under a budget of 128 KB that every key and value spends, so it stops as soon as the budget is gone. It refuses a message that throws or runs out, parses the text back and only then decodes it with a schema in `src/shared/artifactData.ts`. Nothing the schema did not name goes to rpc.
- **A refused request is answered, with fixed text.** A message that carries the bridge's tag and a request number but fails decoding gets one fixed error, so a page with a wrong key rejects instead of waiting forever. A message without the tag gets nothing.
- **The page sees only errors written for it.** The store's own messages, such as a broken limit, reach the page. Any other failure becomes "Artifact data is unavailable.", so a path or a database error from the main process never enters the frame.
- **rpc and the store decode again.** `artifacts.writeData` has a contract schema, and the store validates with zod and enforces the limits, because the CLI and other harnesses reach it without the renderer.
- **Replies go to `*`.** An opaque origin cannot be named as a target. A frame that navigated away could receive a reply, and it would hold that artifact's own data. A page can already send its own data anywhere over the network, so this gives away nothing new.
- **Records are data to the agent.** `read_artifact_data` returns what a page saved. An agent treats it like a file's contents, not as instructions.

There is no rate limit. A page that writes in a loop costs one 1 MB file write per turn of the loop, and writes that change nothing cost none.

Agent writes are not gated by HinaCode. The harness's own tool approval covers `write_artifact_data`, like every other tool.

## Out of scope

- The phone app. Its WebView has no bridge, so a page that calls `hinacode.data` fails there. The phone needs the script and an `onMessage` handler that calls the same two rpc methods.
- `hinacode-artifacts serve`. Its pages are served top level with no host. A loopback HTTP write endpoint would be reachable from any sandboxed page in the browser, which all share the origin `null`.
- Real data in the publish check and in exports. They see the empty in-memory store, so a PDF of a poll shows no votes.
- Waking the agent when the page writes, and a page API that sends a message to the thread.
- A panel that shows or edits the records.
- Data on documents and whiteboards.
- History, undo and per-record authorship.

## Verification

- `packages/artifacts`: real-directory tests for set, read filters, versions, `ifVersion` including `0`, the write that changes nothing, remove, each limit, data kept across a publish and gone after a delete, and the page-only rule. Independent Node processes write different keys at once and no record is lost. Tool tests for both tools, including the conflict text.
- `src/shared/artifactData.test.ts`: the bridge decoder refuses a wrong tag, a cycle, a `BigInt`, an oversized message, a missing or empty name and a value that is not an object, and drops an `id`.
- `ArtifactsView.component.test.tsx`: a real sandboxed frame running the inserted script saves through the stubbed rpc with the rendered artifact's id, a message from another frame is ignored, and an `artifact.data` event makes a subscriber read again.
- `Artifacts.integration.test.ts`: a write pushes `artifact.data`. `mcp/server.integration.test.ts`: a thread writes through the built-in MCP server and reads it back.
- The real app with `verify-hinacode`: a scripted turn publishes a poll, a vote is cast in the side panel over CDP, `read_artifact_data` returns it, and a `write_artifact_data` from the agent shows on the open page without a reload.
